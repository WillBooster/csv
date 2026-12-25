import { assertDelimiter, assertFlag, assertOptions } from './options.js';

const BYTE_ORDER_MARK = '\uFEFF';
const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;
const FORMULA_STARTS = new Set('=+-@\t\r\n＝＋－＠');
const FIELDS_PER_CHUNK = 8192;
const MAX_LENGTH_FOR_LOOP = 16;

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
  assertOptions(options);
  const { bom = false, delimiter = ',', header = true, neutralizeFormulas = false, recordDelimiter = '\n' } = options;
  if (!Array.isArray(data)) throw new TypeError('The data must be an array.');
  assertFlag('bom', bom);
  assertFlag('header', header);
  assertFlag('neutralizeFormulas', neutralizeFormulas);
  if (!['\n', '\r\n', '\r'].includes(recordDelimiter)) {
    throw new TypeError(String.raw`The record delimiter must be \n, \r\n, or \r.`);
  }
  assertDelimiter(delimiter);
  const format = { delimiter, neutralizeFormulas, recordDelimiter };

  const writer = new RowWriter(format);
  if (Array.isArray(data[0])) writeRows(writer, data, options);
  else writeRecords(writer, data, options);
  return (bom ? BYTE_ORDER_MARK : '') + writer.finish();
}

interface FieldFormat {
  delimiter: string;
  neutralizeFormulas: boolean;
  recordDelimiter: string;
}

/** Joining the parts chunk by chunk frees them early and returns a string that does not refer to them. */
class RowWriter {
  private readonly format: FieldFormat;
  private readonly chunks: string[] = [];
  /** Joined with the delimiter. */
  private parts: string[] = [];
  private fieldCount = 0;

  constructor(format: FieldFormat) {
    this.format = format;
  }

  write(row: readonly unknown[]): void {
    const { format, parts } = this;
    let first = row.length > 0 ? formatField(row[0], format) : '';
    // Quotes keep a single empty field from being an empty line, and a leading delimiter from being a byte order mark.
    if (first === '' && (row.length === 1 || (row.length > 1 && format.delimiter === BYTE_ORDER_MARK))) first = '""';
    // No delimiter belongs between rows, so the last field of the previous row and the first one share a part.
    if (parts.length > 0) parts[parts.length - 1] += format.recordDelimiter + first;
    else parts.push(first);
    // An index loop, unlike `map`, does not skip the holes of sparse arrays.
    for (let i = 1; i < row.length; i++) parts.push(formatField(row[i], format));

    this.fieldCount += Math.max(row.length, 1);
    if (this.fieldCount >= FIELDS_PER_CHUNK) this.endChunk();
  }

  finish(): string {
    if (this.parts.length > 0) this.endChunk();
    return this.chunks.join('');
  }

  private endChunk(): void {
    this.chunks.push(this.parts.join(this.format.delimiter), this.format.recordDelimiter);
    this.parts = [];
    this.fieldCount = 0;
  }
}

function writeRows(
  writer: RowWriter,
  rows: readonly unknown[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): void {
  if (options.columns !== undefined || options.header !== undefined) {
    throw new TypeError('`columns` and `header` apply only to records. Pass the header as the first row instead.');
  }
  for (const row of rows) {
    if (!Array.isArray(row)) throw new TypeError('Every row must be an array, since the first one is.');
    writer.write(row);
  }
}

function writeRecords(
  writer: RowWriter,
  records: readonly unknown[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): void {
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

  if (options.header ?? true) writer.write(columns.map(({ header }) => header));
  for (const record of records) {
    // Reads getters of class instances, but not what every object inherits (e.g., `constructor`).
    writer.write(
      columns.map(({ key, isInherited }) => (isInherited && !Object.hasOwn(record, key) ? undefined : record[key]))
    );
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
  if (format.neutralizeFormulas && typeof value === 'string' && FORMULA_STARTS.has(text.charAt(0))) text = `'${text}`;
  return needsQuotes(text, format.delimiter) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Regular expressions would be simpler, but engines keep the last text that matched in memory (`RegExp.input`) and
 * replace the captures of the caller (e.g., `RegExp.$1`).
 */
function needsQuotes(text: string, delimiter: string): boolean {
  if (text.startsWith(BYTE_ORDER_MARK)) return true;
  if (text.length > MAX_LENGTH_FOR_LOOP) {
    return text.includes('"') || text.includes(delimiter) || text.includes('\n') || text.includes('\r');
  }
  // oxlint-disable unicorn/prefer-code-point -- A delimiter may be half of a surrogate pair.
  const delimiterCode = delimiter.charCodeAt(0);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === QUOTE || code === delimiterCode || code === LF || code === CR) return true;
  }
  // oxlint-enable unicorn/prefer-code-point
  return false;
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
