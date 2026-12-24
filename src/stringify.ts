import { assertDelimiter } from './delimiter.js';

const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;
/** Covers every line break, whatever the record delimiter is, and a field that would be read as a byte order mark. */
const NEEDS_QUOTES = /["\r\n]|^\uFEFF/;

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
  const { bom = false, delimiter = ',', neutralizeFormulas = false, recordDelimiter = '\n' } = options;
  assertDelimiter(delimiter);

  let output = bom ? '\uFEFF' : '';
  for (const row of isRows(data) ? toRows(data, options) : recordsToRows(data as readonly RecordLike[], options)) {
    const fields = row.map((value) => formatField(value, delimiter, neutralizeFormulas));
    // An unquoted empty field alone would be an empty line, which readers may skip.
    output += (fields.length === 1 && fields[0] === '' ? '""' : fields.join(delimiter)) + recordDelimiter;
  }
  return output;
}

type RecordLike = Readonly<Record<string, CsvValue>>;

function isRows(data: readonly unknown[]): data is readonly (readonly CsvValue[])[] {
  return Array.isArray(data[0]);
}

function toRows(
  rows: readonly (readonly CsvValue[])[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): readonly (readonly CsvValue[])[] {
  if (options.columns || options.header) {
    throw new TypeError('`columns` and `header` apply only to records. Pass the header as the first row instead.');
  }
  return rows;
}

function* recordsToRows(
  records: readonly RecordLike[],
  options: RecordOptions & { columns?: readonly CsvColumn[] }
): Generator<readonly CsvValue[]> {
  const columns = (options.columns ?? collectKeys(records)).map((column) =>
    typeof column === 'string' ? { key: column, header: column } : column
  );
  if (columns.length === 0) return;

  if (options.header ?? true) yield columns.map(({ header }) => header);
  for (const record of records) {
    yield columns.map(({ key }) => readValue(record, key));
  }
}

function collectKeys(records: readonly RecordLike[]): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) keys.add(key);
  }
  return [...keys];
}

function readValue(record: RecordLike, key: string): CsvValue {
  // Reads getters of class instances, but not what every object inherits (e.g., `constructor`).
  return key in Object.prototype && !Object.hasOwn(record, key) ? undefined : record[key];
}

function formatField(value: CsvValue, delimiter: string, neutralizeFormulas: boolean): string {
  let text = toText(value);
  if (neutralizeFormulas && typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return text.includes(delimiter) || NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toText(value: CsvValue): string {
  if (value === undefined || value === null) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' || typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`Cannot write a value of type ${typeof value} as a CSV field.`);
  }
  return String(value);
}
