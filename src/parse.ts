import { assertDelimiter } from './delimiter.js';

const LF = 0x0a;
const CR = 0x0d;
const QUOTE = 0x22;
const BYTE_ORDER_MARK = 0xfe_ff;

export interface ParseOptions {
  /** One UTF-16 code unit other than a double quote, CR, and LF. Defaults to `,`. */
  delimiter?: string;
  /**
   * Accepts rows whose number of fields differs from that of the first row or the column names. Rows are returned as
   * they are, while records lack the missing columns and drop the excess fields. Defaults to `false`, which throws.
   */
  relaxColumnCount?: boolean;
  /**
   * Skips lines without any character or, with `trim`, with whitespace only. A line holding only `""` is a row with an
   * empty field. Defaults to `false`, which reads an empty line as a row with one empty field.
   */
  skipEmptyLines?: boolean;
  /** Removes the whitespace that `String.prototype.trim` removes around fields, but not inside quotes. Defaults to `false`. */
  trim?: boolean;
}

/** Thrown when the input is not valid CSV under the given options. */
export class CsvParseError extends Error {
  override readonly name = 'CsvParseError';
  /** 1-based line in the input. Line breaks in quoted fields count, and CRLF is one line break. */
  readonly line: number;
  /** 1-based position in the line, in UTF-16 code units. A byte order mark does not count. */
  readonly column: number;

  constructor(message: string, line: number, column: number) {
    super(`${message} (line ${line}, column ${column})`);
    this.line = line;
    this.column = column;
  }
}

/**
 * Parses CSV into rows, or into records when `columns` is `true` (the first row names the columns) or a list of names
 * (every row is data). A leading byte order mark is ignored. Column names must be unique.
 *
 * @throws {CsvParseError} if the input is malformed.
 */
export function parse(input: string, options?: ParseOptions & { columns?: false }): string[][];
export function parse<const Name extends string>(
  input: string,
  options: ParseOptions & { columns: true | readonly Name[]; relaxColumnCount?: false }
): Record<Name, string>[];
export function parse<const Name extends string>(
  input: string,
  options: ParseOptions & { columns: true | readonly Name[] }
): Partial<Record<Name, string>>[];
export function parse(
  input: string,
  options: ParseOptions & { columns?: boolean | readonly string[] } = {}
): string[][] | Partial<Record<string, string>>[] {
  const { columns = false } = options;
  let names = typeof columns === 'boolean' ? undefined : columns;
  if (names) assertUniqueNames(names, (message) => new TypeError(message));

  const rows = readRows(input, options, names?.length);
  if (!columns) return Array.from(rows, ({ fields }) => fields);

  const records: Record<string, string>[] = [];
  for (const { fields, start } of rows) {
    if (names) {
      records.push(createRecord(names, fields));
    } else {
      assertUniqueNames(fields, (message) => createError(input, start, message));
      names = fields;
    }
  }
  return records;
}

function assertUniqueNames(names: readonly string[], createNameError: (message: string) => Error): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) throw createNameError(`The column name ${JSON.stringify(name)} is duplicated`);
    seen.add(name);
  }
}

function* readRows(
  input: string,
  options: ParseOptions,
  columnCount: number | undefined
): Generator<{ fields: string[]; start: number }> {
  const { delimiter = ',', relaxColumnCount = false, skipEmptyLines = false, trim = false } = options;
  assertDelimiter(delimiter);
  const delimiterCode = delimiter.codePointAt(0);

  let expectedCount = columnCount;
  let position = input.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  while (position < input.length) {
    const start = position;
    let field = readField(input, position, delimiterCode, trim);
    const fields = [field.text];
    while (input.codePointAt(field.end) === delimiterCode) {
      field = readField(input, field.end + 1, delimiterCode, trim);
      fields.push(field.text);
    }
    position = field.end + (input.startsWith('\r\n', field.end) ? 2 : 1);

    const isEmptyLine = fields.length === 1 && field.text === '' && !field.isQuoted;
    if (isEmptyLine && skipEmptyLines) continue;

    expectedCount ??= fields.length;
    if (fields.length !== expectedCount && !relaxColumnCount) {
      throw createError(input, start, `Expected ${expectedCount} fields but found ${fields.length}`);
    }
    yield { fields, start };
  }
}

function readField(
  input: string,
  position: number,
  delimiterCode: number | undefined,
  trim: boolean
): { text: string; isQuoted: boolean; end: number } {
  const start = trim ? skipWhitespace(input, position, delimiterCode) : position;
  if (input.codePointAt(start) !== QUOTE) {
    const end = findFieldEnd(input, start, delimiterCode);
    const text = input.slice(start, end);
    return { text: trim ? text.trimEnd() : text, isQuoted: false, end };
  }

  const closingQuote = findClosingQuote(input, start);
  const end = trim ? skipWhitespace(input, closingQuote + 1, delimiterCode) : closingQuote + 1;
  if (end < input.length && !isFieldEnd(input.codePointAt(end), delimiterCode)) {
    throw createError(input, end, 'Unexpected character after a closing quote');
  }
  return { text: input.slice(start + 1, closingQuote).replaceAll('""', '"'), isQuoted: true, end };
}

function findFieldEnd(input: string, start: number, delimiterCode: number | undefined): number {
  let position = start;
  for (; position < input.length; position++) {
    const code = input.codePointAt(position);
    if (isFieldEnd(code, delimiterCode)) break;
    if (code === QUOTE) throw createError(input, position, 'Unexpected quote in an unquoted field');
  }
  return position;
}

function findClosingQuote(input: string, openingQuote: number): number {
  let position = input.indexOf('"', openingQuote + 1);
  while (position !== -1 && input.codePointAt(position + 1) === QUOTE) {
    position = input.indexOf('"', position + 2);
  }
  if (position === -1) throw createError(input, openingQuote, 'Unterminated quoted field');
  return position;
}

function skipWhitespace(input: string, start: number, delimiterCode: number | undefined): number {
  let position = start;
  while (
    position < input.length &&
    !isFieldEnd(input.codePointAt(position), delimiterCode) &&
    input.charAt(position).trim() === ''
  ) {
    position++;
  }
  return position;
}

function isFieldEnd(code: number | undefined, delimiterCode: number | undefined): boolean {
  return code === delimiterCode || code === LF || code === CR;
}

function createRecord(names: readonly string[], fields: readonly string[]): Record<string, string> {
  const record: Record<string, string> = {};
  const count = Math.min(names.length, fields.length);
  for (let i = 0; i < count; i++) {
    const name = names[i] as string;
    const value = fields[i] as string;
    if (name === '__proto__') {
      // Assignment would call the setter inherited from Object.prototype and lose the value.
      Object.defineProperty(record, name, { configurable: true, enumerable: true, value, writable: true });
    } else {
      record[name] = value;
    }
  }
  return record;
}

function createError(input: string, position: number, message: string): CsvParseError {
  let line = 1;
  let lineStart = input.codePointAt(0) === BYTE_ORDER_MARK ? 1 : 0;
  for (let i = lineStart; i < position; i++) {
    const code = input.codePointAt(i);
    if (code === LF || (code === CR && input.codePointAt(i + 1) !== LF)) {
      line++;
      lineStart = i + 1;
    }
  }
  return new CsvParseError(message, line, position - lineStart + 1);
}
