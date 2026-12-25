import { assertDelimiter, assertFlags } from './options.js';

const BYTE_ORDER_MARK = '\uFEFF';
const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;
const FIELDS_PER_CHUNK = 8192;
const needsQuotesPatterns = new Map<string, RegExp>();

/**
 * A value that can be written as a field. `undefined` and `null` become empty fields, numbers, bigints, and booleans
 * become what `String` returns, and dates become what `Date.prototype.toISOString` returns.
 */
export type CsvValue = string | number | bigint | boolean | Date | null | undefined;

/** The keys of `T` that hold a {@link CsvValue}. */
export type CsvColumnKey<T> = { [K in keyof T]-?: T[K] extends CsvValue ? K : never }[keyof T] & string;

/** A key of the records, or a key with the name to write in the header row. */
export type CsvColumn<Key extends string = string> = Key | { key: Key; header: string };

export interface StringifyOptions {
  /** One UTF-16 code unit other than a double quote, CR, and LF. Defaults to `,`. */
  delimiter?: string;
  /** Written after every row, including the last one. Defaults to `\n`. */
  recordDelimiter?: '\n' | '\r\n' | '\r';
  /** Starts the output with a byte order mark, which Excel needs to read UTF-8. Defaults to `false`. */
  bom?: boolean;
  /**
   * Prefixes `'` to strings, including header names, that spreadsheets may evaluate as formulas: those starting with
   * `=`, `+`, `-`, `@`, their full-width forms, tab, CR, or LF. Other types, such as the number `-1`, are unchanged.
   * This changes the data, so use it only for files opened in spreadsheets. Defaults to `false`.
   */
  neutralizeFormulas?: boolean;
}

interface RecordOptions {
  /** Whether to write the header row. Defaults to `true`. */
  header?: boolean;
}

/**
 * Writes rows as they are, or records as the `columns` in that order below a header row. Without `columns`, every key
 * found in the records becomes a column, in order of first appearance.
 *
 * @throws {TypeError} if an option is invalid, rows and records are mixed, or a value is not a {@link CsvValue}.
 * @throws {RangeError} if a date is invalid or the output exceeds the maximum string length of the engine.
 */
export function stringify(rows: readonly (readonly CsvValue[])[], options?: StringifyOptions): string;
export function stringify<T extends Readonly<Record<keyof T, CsvValue>>>(
  records: readonly T[],
  options?: StringifyOptions & RecordOptions & { columns?: undefined }
): string;
export function stringify<T extends object>(
  records: readonly T[],
  options: StringifyOptions & RecordOptions & { columns: readonly CsvColumn<CsvColumnKey<T>>[] }
): string;
export function stringify(
  data: readonly (readonly CsvValue[])[] | readonly object[],
  options: StringifyOptions & RecordOptions & { columns?: readonly CsvColumn[] } = {}
): string {
  const { bom = false, delimiter = ',', header = true, neutralizeFormulas = false, recordDelimiter = '\n' } = options;
  if (!Array.isArray(data)) throw new TypeError('The data must be an array.');
  assertFlags({ bom, header, neutralizeFormulas });
  if (!['\n', '\r\n', '\r'].includes(recordDelimiter)) {
    throw new TypeError(String.raw`The record delimiter must be \n, \r\n, or \r.`);
  }
  assertDelimiter(delimiter);
  const format = { delimiter, needsQuotes: getNeedsQuotesPattern(delimiter), neutralizeFormulas, recordDelimiter };

  try {
    const rows = Array.isArray(data[0]) ? readRows(data, options) : readRecords(data, options);
    return joinRows(rows, format, bom ? [BYTE_ORDER_MARK] : []);
  } finally {
    // Engines keep the last text that matched a pattern in memory (`RegExp.input`), so replace the field with a quote.
    format.needsQuotes.test('"');
  }
}

interface FieldFormat {
  delimiter: string;
  needsQuotes: RegExp;
  neutralizeFormulas: boolean;
  recordDelimiter: string;
}

function joinRows(rows: Iterable<readonly unknown[]>, format: FieldFormat, chunks: string[]): string {
  const { delimiter, recordDelimiter } = format;
  // Joining the parts chunk by chunk frees them early and returns a string that does not refer to them.
  let parts: string[] = [];
  let fieldCount = 0;
  for (const row of rows) {
    pushFields(parts, row, format);
    fieldCount += Math.max(row.length, 1);
    if (fieldCount >= FIELDS_PER_CHUNK) {
      chunks.push(parts.join(delimiter), recordDelimiter);
      parts = [];
      fieldCount = 0;
    }
  }
  if (parts.length > 0) chunks.push(parts.join(delimiter), recordDelimiter);
  return chunks.join('');
}

/** Appends the row to `parts`, whose elements are joined with the delimiter. */
function pushFields(parts: string[], row: readonly unknown[], format: FieldFormat): void {
  const { delimiter, recordDelimiter } = format;
  let first = row.length > 0 ? formatField(row[0], format) : '';
  // Quotes keep a single empty field from being an empty line, and a leading delimiter from being a byte order mark.
  if (first === '' && (row.length === 1 || (row.length > 1 && delimiter === BYTE_ORDER_MARK))) first = '""';
  // No delimiter belongs between rows, so the last field of the previous row and the first one share a part.
  if (parts.length > 0) parts[parts.length - 1] += recordDelimiter + first;
  else parts.push(first);
  // An index loop, unlike `map`, does not skip the holes of sparse arrays.
  for (let i = 1; i < row.length; i++) parts.push(formatField(row[i], format));
}

function* readRows(
  rows: readonly unknown[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): Generator<readonly unknown[]> {
  if (options.columns !== undefined || options.header !== undefined) {
    throw new TypeError('`columns` and `header` apply only to records. Pass the header as the first row instead.');
  }
  for (const row of rows) {
    if (!Array.isArray(row)) throw new TypeError('Every row must be an array, since the first one is.');
    yield row;
  }
}

function* readRecords(
  records: readonly unknown[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): Generator<readonly unknown[]> {
  assertRecords(records);
  if (options.columns !== undefined && !Array.isArray(options.columns)) {
    throw new TypeError('`columns` must be an array.');
  }
  const source: readonly unknown[] = options.columns ?? collectKeys(records);
  // Reading by index finds the holes of sparse arrays, unlike `map`.
  const columns = Array.from({ length: source.length }, (_, i) => {
    const column = source[i] as CsvColumn | undefined;
    const { key, header } = typeof column === 'string' ? { key: column, header: column } : (column ?? {});
    if (typeof key !== 'string' || typeof header !== 'string') {
      throw new TypeError('A column must be a key or have a string `key` and a string `header`.');
    }
    return { key, header, isInherited: key in Object.prototype };
  });
  if (columns.length === 0) return;

  if (options.header ?? true) yield columns.map(({ header }) => header);
  for (const record of records) {
    // Reads getters of class instances, but not what every object inherits (e.g., `constructor`).
    yield columns.map(({ key, isInherited }) => (isInherited && !Object.hasOwn(record, key) ? undefined : record[key]));
  }
}

function assertRecords(records: readonly unknown[]): asserts records is readonly Readonly<Record<string, unknown>>[] {
  for (const record of records) {
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      throw new TypeError(
        'Every record must be an object other than an array, since the first element is not an array.'
      );
    }
  }
}

function collectKeys(records: readonly object[]): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) keys.add(key);
  }
  return [...keys];
}

function formatField(value: unknown, format: FieldFormat): string {
  let text = typeof value === 'string' ? value : toText(value);
  if (format.neutralizeFormulas && typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return format.needsQuotes.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Matches the delimiter, quotes, every line break, and a first character that would be read as a byte order mark. */
function getNeedsQuotesPattern(delimiter: string): RegExp {
  let pattern = needsQuotesPatterns.get(delimiter);
  if (!pattern) {
    const escapedDelimiter = `\\u${(delimiter.codePointAt(0) as number).toString(16).padStart(4, '0')}`;
    pattern = new RegExp(String.raw`["\r\n${escapedDelimiter}]|^\uFEFF`);
    needsQuotesPatterns.set(delimiter, pattern);
  }
  return pattern;
}

function toText(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return String(value);
  if (value === undefined || value === null) return '';
  if (isDate(value)) return value.toISOString();
  throw new TypeError(`Cannot write a value of type ${typeof value} as a CSV field.`);
}

function isDate(value: unknown): value is Date {
  // `instanceof` rejects dates of other realms, such as frames and `node:vm` contexts, and any object can have the tag
  // `Date`, but this method throws unless it is called on a date.
  try {
    Date.prototype.getTime.call(value);
    return true;
  } catch {
    return false;
  }
}
