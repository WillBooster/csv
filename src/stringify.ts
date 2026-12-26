import { type Comments, commentsByData } from './comments.js';
import { assertDelimiter, assertFlag, assertOptions, copyArray, CR, isObject, LF, QUOTE } from './options.js';

const BYTE_ORDER_MARK = '\uFEFF';
const FORMULA_STARTS = new Set('=+-@\t\r\n＝＋－＠');
const FIELDS_PER_CHUNK = 8192;
const MIN_LENGTH_OF_LONG_PART = 128;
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
  /** Emit comments from the original parsed array (copies lose them) and quote first fields starting with `#`. Defaults to `false`. */
  comments?: boolean;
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
 * Writes rows as they are, or records as the `columns` in that order below a header row. Without `columns`, a header
 * preserved by `comments` comes first, followed by remaining record keys in order of first appearance.
 *
 * @throws {TypeError} if an option is invalid, rows and records are mixed, or a value is not a {@link CsvValue}.
 *   An empty `columns` array writes no row and leaves the records unchecked.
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
  const {
    bom = false,
    columns,
    comments = false,
    delimiter = ',',
    header,
    neutralizeFormulas = false,
    recordDelimiter = '\n',
  } = options;
  if (!Array.isArray(data)) throw new TypeError('The data must be an array.');
  assertFlag('bom', bom);
  assertFlag('comments', comments);
  if (header !== undefined) assertFlag('header', header);
  assertFlag('neutralizeFormulas', neutralizeFormulas);
  if (!['\n', '\r\n', '\r'].includes(recordDelimiter)) {
    throw new TypeError(String.raw`The record delimiter must be \n, \r\n, or \r.`);
  }
  assertDelimiter(delimiter);
  const format = { comments, delimiter, neutralizeFormulas, recordDelimiter };
  const notes = comments ? commentsByData.get(data) : undefined;

  const { headerRow, items, toRow } = Array.isArray(data[0])
    ? createRowReader(data, columns, header)
    : createRecordReader(data, columns, header, notes?.header);
  return joinRows(headerRow, items, toRow, format, bom ? [BYTE_ORDER_MARK] : [], notes);
}

interface FieldFormat {
  comments: boolean;
  delimiter: string;
  neutralizeFormulas: boolean;
  recordDelimiter: string;
}

interface RowSource {
  headerRow?: readonly string[];
  items: readonly unknown[];
  toRow: (item: unknown) => readonly unknown[];
}

/**
 * Neither a class nor a generator, although either would be simpler: V8 discards the optimized code of a class when
 * garbage collection removes its last instance, and generators slow down calls with few rows.
 */
function joinRows(
  headerRow: readonly string[] | undefined,
  items: readonly unknown[],
  toRow: (item: unknown) => readonly unknown[],
  format: FieldFormat,
  chunks: string[],
  notes: Comments | undefined
): string {
  if (notes) appendComments(chunks, notes.leading, format.recordDelimiter);
  const parts: string[] = [];
  let fieldCount = 0;
  if (headerRow) {
    pushFields(chunks, parts, headerRow, headerRow.length, format);
    fieldCount = headerRow.length;
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const lines = notes?.before.get(item as object);
    if (lines) {
      if (parts.length > 0) pushChunk(chunks, parts, format);
      parts.length = 0;
      fieldCount = 0;
      appendComments(chunks, lines, format.recordDelimiter);
    }
    const row = toRow(item);
    const width = row.length;
    pushFields(chunks, parts, row, width, format);
    fieldCount += Math.max(width, 1);
    if (fieldCount >= FIELDS_PER_CHUNK) {
      pushChunk(chunks, parts, format);
      parts.length = 0;
      fieldCount = 0;
    }
  }
  if (parts.length > 0) pushChunk(chunks, parts, format);
  if (notes) appendComments(chunks, notes.trailing, format.recordDelimiter);
  return chunks.join('');
}

function appendComments(chunks: string[], lines: readonly string[], recordDelimiter: string): void {
  for (const line of lines) chunks.push(line, recordDelimiter);
}

/**
 * Joining the short parts chunk by chunk frees them early. Long ones are joined only once at the end, where the engine
 * checks the length of the output first: they may be repeated references to one text that is small compared with it.
 */
function pushChunk(
  chunks: string[],
  parts: readonly string[],
  { delimiter, recordDelimiter }: FieldFormat,
  end = recordDelimiter
): void {
  let shortPartsStart = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (part.length < MIN_LENGTH_OF_LONG_PART) continue;
    if (shortPartsStart < i) chunks.push(parts.slice(shortPartsStart, i).join(delimiter), delimiter);
    chunks.push(part, i < parts.length - 1 ? delimiter : end);
    shortPartsStart = i + 1;
  }
  if (shortPartsStart === parts.length) return;
  const shortParts = shortPartsStart === 0 ? parts : parts.slice(shortPartsStart);
  chunks.push(shortParts.join(delimiter), end);
}

/** Appends the row to `parts`, whose elements are joined with the delimiter. */
function pushFields(
  chunks: string[],
  parts: string[],
  row: readonly unknown[],
  width: number,
  format: FieldFormat
): void {
  const { delimiter, recordDelimiter } = format;
  const first = formatFirstField(row, width, format);
  // No delimiter belongs between rows, so the last field of the previous row and the first one share a part.
  if (parts.length > 0) parts[parts.length - 1] += recordDelimiter + first;
  else parts.push(first);
  for (let start = 0; start < width; start += FIELDS_PER_CHUNK) {
    const end = Math.min(start + FIELDS_PER_CHUNK, width);
    for (let i = Math.max(start, 1); i < end; i++) parts.push(formatField(row[i], format));
    if (end === width) break;
    pushChunk(chunks, parts, format, delimiter);
    parts.length = 0;
  }
}

function formatFirstField(row: readonly unknown[], width: number, format: FieldFormat): string {
  const { delimiter } = format;
  const first = width > 0 ? formatField(row[0], format) : '';
  if (format.comments && first.startsWith('#')) return `"${first}"`;
  // Quotes keep a single empty field from being an empty line, and a leading delimiter from being a byte order mark.
  if (
    first === '' &&
    (width === 1 || (width > 1 && (delimiter === BYTE_ORDER_MARK || (format.comments && delimiter === '#'))))
  )
    return '""';
  return first;
}

function createRowReader(
  rows: readonly unknown[],
  columns: readonly CsvColumn[] | undefined,
  header: boolean | undefined
): RowSource {
  if (columns !== undefined || header !== undefined) {
    throw new TypeError('`columns` and `header` apply only to records. Pass the header as the first row instead.');
  }
  return { items: rows, toRow: assertRow };
}

function assertRow(row: unknown): readonly unknown[] {
  if (!Array.isArray(row)) throw new TypeError('Every row must be an array, since the first one is.');
  return row;
}

function createRecordReader(
  records: readonly unknown[],
  givenColumns: readonly CsvColumn[] | undefined,
  header = true,
  originalHeader?: readonly string[]
): RowSource {
  if (givenColumns !== undefined && !Array.isArray(givenColumns)) {
    throw new TypeError('`columns` must be an array.');
  }
  const columnsOrKeys = givenColumns ? copyArray(givenColumns, assertColumn) : collectKeys(records, originalHeader);
  const columns = columnsOrKeys.map((column) => normalizeColumn(column));
  if (columns.length === 0) return { items: [], toRow: assertRow };

  const values: unknown[] = [];
  return {
    headerRow: header ? columns.map((column) => column.header) : undefined,
    items: records,
    // Reads getters of class instances, but not what every object inherits (e.g., `constructor`).
    toRow: (item) => {
      const record = assertRecord(item);
      for (let i = 0; i < columns.length; i++) {
        const { key, isInherited } = columns[i] as NormalizedColumn;
        values[i] = isInherited && !Object.hasOwn(record, key) ? undefined : record[key];
      }
      return values;
    },
  };
}

interface NormalizedColumn {
  key: string;
  header: string;
  isInherited: boolean;
}

function normalizeColumn(column: CsvColumn): NormalizedColumn {
  const { key, header } = typeof column === 'string' ? { key: column, header: column } : column;
  if (typeof key !== 'string' || typeof header !== 'string') throw createColumnError();
  return { key, header, isInherited: key in Object.prototype };
}

function assertColumn(column: CsvColumn | undefined): CsvColumn {
  if (typeof column !== 'string' && !isObject(column)) throw createColumnError();
  return column;
}

function createColumnError(): TypeError {
  return new TypeError('A column must be a key or have a string `key` and a string `header`.');
}

function assertRecord(record: unknown): Record<string, unknown> {
  if (!isObject(record) || Array.isArray(record)) {
    throw new TypeError('Every record must be an object other than an array, since the first element is not an array.');
  }
  return record as Record<string, unknown>;
}

function collectKeys(records: readonly unknown[], originalHeader?: readonly string[]): string[] {
  const keys = new Set(originalHeader);
  for (let i = 0; i < records.length; i++) {
    for (const key of Object.keys(assertRecord(records[i]))) keys.add(key);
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
  if (isDate(value)) return Date.prototype.toISOString.call(value);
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
