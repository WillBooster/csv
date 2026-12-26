import { assertDelimiter, assertFlag, assertOptions, copyArray, CR, LF, QUOTE } from './options.js';

const BYTE_ORDER_MARK = '\uFEFF';
const SPACE = 0x20;
const MIN_CHUNK_LENGTH = 64;
const MAX_CHUNK_LENGTH = 8192;
const MAX_LENGTH_IN_CHUNK = 128;
const MAX_NAME_LENGTH_IN_MESSAGE = 100;

export interface ParseOptions {
  /** @deprecated Ignored. A leading `#` is ordinary field data. */
  comments?: boolean;
  /** One UTF-16 code unit other than a double quote, CR, and LF. Defaults to `,`. */
  delimiter?: string;
  /** Only this sequence ends a row outside quotes. Defaults to `any`, which accepts CRLF, LF and CR together. */
  recordDelimiter?: 'any' | '\n' | '\r\n' | '\r';
  /**
   * Accepts rows of different lengths. Records omit missing columns and always reject excess fields.
   * Defaults to `false`, which requires equal lengths.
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

type CsvOptions = ParseOptions & { columns?: boolean | readonly string[] };

/** Thrown when the input is not valid CSV under the given options. */
export class CsvParseError extends Error {
  override readonly name = 'CsvParseError';
  /** 1-based line in the input. Line breaks in quoted fields count, and CRLF is one line break. */
  readonly line: number;
  /** 1-based position in the line, in UTF-16 code units. A byte order mark does not count. */
  readonly column: number;
  /** 1-based record including the header and skipped empty lines. Quoted line breaks stay in the same record. */
  readonly record: number;
  /** 1-based field, or the first missing or excess field for a column count error. */
  readonly field: number;

  constructor(message: string, line: number, column: number, record = line, field = 1) {
    super(`${message} (line ${line}, column ${column})`);
    this.line = line;
    this.column = column;
    this.record = record;
    this.field = field;
  }
}

/**
 * Parses CSV into rows, or into records when `columns` is `true` (the first row names the columns) or a list of names
 * (every row is data). A leading byte order mark is ignored. Column names must be unique.
 *
 * @throws {CsvParseError} if the input is malformed.
 * @throws {TypeError} if the input is not a string or an option is invalid.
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
export function parse(input: string, options: CsvOptions = {}): string[][] | Partial<Record<string, string>>[] {
  return readCsv(input, options);
}

export interface ParsedRow {
  /** 1-based record number including skipped empty lines, as in {@link CsvParseError.record}. */
  record: number;
  fields: string[];
}

/** Parses rows like {@link parse} with the original record number beside each row. */
export function parseRows(input: string, options: ParseOptions & { columns?: false } = {}): ParsedRow[] {
  return readCsv(input, options, true);
}

type CsvRow = ParsedRow | string[] | Partial<Record<string, string>>;

function readCsv(input: string, options: CsvOptions): string[][] | Partial<Record<string, string>>[];
function readCsv(input: string, options: CsvOptions, numbered: true): ParsedRow[];
// code-gauge-allow functionCognitiveComplexity -- Keep header detection and column count validation in one pass.
function readCsv(input: string, options: CsvOptions, numbered = false): CsvRow[] {
  if (typeof input !== 'string') throw new TypeError('The input must be a string.');
  const { columns, delimiter, recordDelimiter, relaxColumnCount, skipEmptyLines, trim } = normalizeOptions(
    options,
    numbered
  );
  let expectedCount = Array.isArray(columns) ? columns.length : undefined;
  let toRecord = Array.isArray(columns) ? createRecordFactory(columns) : undefined;

  const reader = new RowReader(input, delimiter, trim, recordDelimiter);
  const rows: CsvRow[] = [];
  while (reader.position < input.length) {
    const start = reader.position;
    const count = reader.readRow(skipEmptyLines, toRecord ? expectedCount : undefined);
    if (count === 0) continue;

    expectedCount ??= count;
    if (count !== expectedCount && (!relaxColumnCount || (toRecord && count > expectedCount))) {
      throw reader.error(
        start,
        Math.min(count, expectedCount) + 1,
        `Expected ${expectedCount} fields but found ${count}`
      );
    }
    if (toRecord) {
      rows.push(toRecord(reader.fields, count));
    } else {
      // The copy has no spare capacity, unlike an array that grew field by field.
      const fields = reader.fields.slice(0, count);
      if (columns) {
        const checkName = createNameCheck((message, field) => reader.error(start, field, message));
        for (const name of fields) checkName(name);
        toRecord = createRecordFactory(fields);
        continue;
      }
      rows.push(numbered ? { record: reader.record, fields } : fields);
    }
  }
  return rows;
}

function normalizeOptions(
  options: CsvOptions,
  numbered: boolean
): Required<Omit<ParseOptions, 'comments'>> & { columns: boolean | readonly string[] } {
  assertOptions(options);
  const { columns: givenColumns = false } = options;
  if (numbered && givenColumns !== false) throw new TypeError('parseRows does not accept named columns.');
  const {
    delimiter = ',',
    recordDelimiter = 'any',
    relaxColumnCount = false,
    skipEmptyLines = false,
    trim = false,
  } = options;
  assertDelimiter(delimiter);
  if (!['any', '\n', '\r\n', '\r'].includes(recordDelimiter)) {
    throw new TypeError(String.raw`The record delimiter must be any, \n, \r\n, or \r.`);
  }
  assertFlag('relaxColumnCount', relaxColumnCount);
  assertFlag('skipEmptyLines', skipEmptyLines);
  assertFlag('trim', trim);
  assertColumns(givenColumns);
  const columns = Array.isArray(givenColumns)
    ? copyArray(
        givenColumns,
        createNameCheck((message) => new TypeError(message))
      )
    : givenColumns;
  return { columns, delimiter, recordDelimiter, relaxColumnCount, skipEmptyLines, trim };
}

function assertColumns(columns: unknown): void {
  if (typeof columns !== 'boolean' && !Array.isArray(columns)) {
    throw new TypeError('`columns` must be a boolean or an array of names.');
  }
}

function createNameCheck(createNameError: (message: string, field: number) => Error): (name: unknown) => string {
  const seen = new Set<string>();
  return (name) => {
    if (typeof name !== 'string') throw createNameError('A column name must be a string', seen.size + 1);
    if (seen.has(name)) {
      const shownName =
        name.length > MAX_NAME_LENGTH_IN_MESSAGE ? `${name.slice(0, MAX_NAME_LENGTH_IN_MESSAGE)}…` : name;
      throw createNameError(`The column name ${JSON.stringify(shownName)} is duplicated`, seen.size + 1);
    }
    seen.add(name);
    return name;
  };
}

function createRecordFactory(
  names: readonly string[]
): (fields: readonly string[], fieldCount: number) => Record<string, string> {
  if (!names.every(isAssignable)) {
    // Assignment would call the inherited setter of `__proto__`, and throw for names of read-only inherited properties.
    return (fields, fieldCount) =>
      Object.fromEntries(names.slice(0, fieldCount).map((name, i) => [name, fields[i] as string]));
  }
  return (fields, fieldCount) => {
    const record: Record<string, string> = {};
    for (let i = 0; i < fieldCount; i++) {
      record[names[i] as string] = fields[i] as string;
    }
    return record;
  };
}

function isAssignable(name: string): boolean {
  return Object.getOwnPropertyDescriptor(Object.prototype, name)?.writable ?? !(name in Object.prototype);
}

// oxlint-disable unicorn/prefer-code-point -- A delimiter may be half of a surrogate pair.

/**
 * Reads rows by jumping to the next special character. Each `next*` property caches the first occurrence at or after
 * the last position it was requested for, so that every search covers the input only once.
 *
 * Compares code units, since engines are slow to create one-character strings outside Latin-1 (e.g., Japanese).
 */
class RowReader {
  /** Unused, but V8 discards the optimized code when garbage collection removes the last instance and its hidden class. */
  static readonly idleReader = new RowReader('', ',', false, 'any');

  position: number;
  record = 0;
  /** Starts with the fields of the last row. Reused for every row, so it may end with fields of earlier rows. */
  readonly fields: string[] = [];

  private readonly input: string;
  private readonly delimiter: string;
  private readonly delimiterCode: number;
  private readonly trim: boolean;
  private readonly recordDelimiter: string;
  private nextDelimiter = -1;
  private nextQuote = -1;
  private nextRecord = -1;
  private nextCr = -1;
  private chunk = '';
  private chunkStart = 0;
  private chunkEnd = 0;
  /** The number of characters of the chunk that fields refer to, including up to two quotes and a delimiter for each. */
  private usedLength = MAX_CHUNK_LENGTH;

  constructor(input: string, delimiter: string, trim: boolean, recordDelimiter: string) {
    this.recordDelimiter = recordDelimiter;
    if (recordDelimiter !== 'any') this.nextCr = input.length;
    this.input = input;
    this.delimiter = delimiter;
    this.delimiterCode = delimiter.charCodeAt(0);
    this.trim = trim;
    this.position = input.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  }

  error(position: number, field: number, message: string): CsvParseError {
    const { input, record } = this;
    let line = 1;
    let lineStart = input.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
    for (let i = lineStart; i < position; i++) {
      const code = input.charCodeAt(i);
      if (code === LF || (code === CR && input.charCodeAt(i + 1) !== LF)) {
        line++;
        lineStart = i + 1;
      }
    }
    return new CsvParseError(message, line, position - lineStart + 1, record, field);
  }

  readRow(skipEmptyLines: boolean, limit = Number.POSITIVE_INFINITY): number {
    this.record++;
    const { fields, input, trim } = this;
    let count = 0;
    let fieldStart: number;
    let position = this.position - 1;
    do {
      position++;
      if (trim) position = this.skipWhitespace(position);
      fieldStart = position;
      // Validate the entire row without copying potentially large values that cannot fit the named record.
      const keep = count < limit;
      const value =
        input.charCodeAt(position) === QUOTE
          ? this.readQuotedField(position, count + 1, keep)
          : this.readUnquotedField(position, count + 1, keep);
      if (keep) fields[count] = value;
      count++;
      position = this.position;
    } while (input.charCodeAt(position) === this.delimiterCode);

    this.position +=
      this.recordDelimiter === 'any' ? (input.startsWith('\r\n', position) ? 2 : 1) : this.recordDelimiter.length;
    return skipEmptyLines && count === 1 && position === fieldStart ? 0 : count;
  }

  private readUnquotedField(start: number, field: number, keep: boolean): string {
    // Rows often have many fields without any or with one character, for which the searches below would be slow.
    if (this.isFieldEnd(start)) {
      this.position = start;
      return '';
    }
    if (this.isFieldEnd(start + 1)) {
      this.position = start + 1;
      return keep ? this.input.charAt(start) : '';
    }
    const end = this.findFieldEnd(start);
    if (this.nextQuote < start) this.nextQuote = this.findFrom('"', start);
    if (this.nextQuote < end) {
      throw this.error(this.nextQuote, field, 'Unexpected quote in an unquoted field');
    }
    this.position = end;
    if (!keep) return '';
    if (!this.trim) return this.copy(start, end);
    // The result refers to the whitespace too, which is no more than even the shortest chunk may hold for nothing.
    if (end - start <= MIN_CHUNK_LENGTH) return this.copy(start, end).trimEnd();
    return this.copy(start, start + this.input.slice(start, end).trimEnd().length);
  }

  private readQuotedField(openingQuote: number, field: number, keep: boolean): string {
    const { input } = this;
    let escapeCount = 0;
    let closingQuote = input.indexOf('"', openingQuote + 1);
    while (closingQuote !== -1 && input.charCodeAt(closingQuote + 1) === QUOTE) {
      escapeCount++;
      closingQuote = input.indexOf('"', closingQuote + 2);
    }
    if (closingQuote === -1) throw this.error(openingQuote, field, 'Unterminated quoted field');

    const end = this.trim ? this.skipWhitespace(closingQuote + 1) : closingQuote + 1;
    if (end < input.length && !this.isFieldEnd(end)) {
      throw this.error(end, field, 'Unexpected character after a closing quote');
    }
    this.position = end;
    if (!keep) return '';
    if (escapeCount === 0) return this.copy(openingQuote + 1, closingQuote);
    // Engines may return the only part that is not empty as it is.
    if (escapeCount === 1 && input.charCodeAt(closingQuote - 1) === QUOTE)
      return this.copy(openingQuote + 1, closingQuote - 1);
    return this.unescape(openingQuote + 1, closingQuote, escapeCount);
  }

  /** Runs only for valid fields, since the parts of a long unterminated one would need much memory for nothing. */
  private unescape(start: number, end: number, escapeCount: number): string {
    if (end > this.chunkEnd) {
      if (end - start > MAX_LENGTH_IN_CHUNK) this.endChunk();
    } else if (escapeCount * MIN_CHUNK_LENGTH <= end - start) {
      // Other fields keep the chunk anyway, and V8 returns a string that refers to its parts instead of a second copy.
      // With more escaped quotes, the references would need more memory than a copy. This part does not count as used,
      // since other engines do copy it, so the next chunks should rather end before such fields.
      return this.chunk.slice(start - this.chunkStart, end - this.chunkStart).replaceAll('""', '"');
    }
    const parts: string[] = [];
    let textStart = start;
    for (let quote = this.input.indexOf('"', start); quote < end; quote = this.input.indexOf('"', textStart)) {
      parts.push(this.input.slice(textStart, quote + 1));
      textStart = quote + 2;
    }
    // Joining copies the parts, unlike `replaceAll`, which returns a string that refers to the input in V8.
    parts.push(this.input.slice(textStart, end));
    return parts.join('');
  }

  /** Returns the position of the next delimiter, line break, or end of the input. */
  private findFieldEnd(start: number): number {
    if (this.nextDelimiter < start) this.nextDelimiter = this.findFrom(this.delimiter, start);
    if (this.nextRecord < start) {
      this.nextRecord = this.findFrom(this.recordDelimiter === 'any' ? '\n' : this.recordDelimiter, start);
    }
    if (this.nextCr < start) this.nextCr = this.findFrom('\r', start);
    return Math.min(this.nextDelimiter, this.nextRecord, this.nextCr);
  }

  private findFrom(character: string, start: number): number {
    const position = this.input.indexOf(character, start);
    return position === -1 ? this.input.length : position;
  }

  private skipWhitespace(start: number): number {
    const { delimiterCode, input } = this;
    let position = start;
    for (; position < input.length; position++) {
      const code = input.charCodeAt(position);
      // Calling `trim` for each space would be slow.
      if (code === SPACE && delimiterCode !== SPACE) continue;
      if (this.isFieldEnd(position) || input.charAt(position).trim() !== '') break;
    }
    return position;
  }

  private isFieldEnd(position: number): boolean {
    const code = this.input.charCodeAt(position);
    if (code === this.delimiterCode) return true;
    return (
      (code === LF || code === CR) &&
      (this.recordDelimiter === 'any' || this.input.startsWith(this.recordDelimiter, position))
    );
  }

  /**
   * Returns a part of the input. Engines represent a substring as a reference to the original string, so a substring
   * of the input would keep all of it in memory. This one refers to a copied chunk instead, or is a copy if it is long.
   */
  private copy(start: number, end: number): string {
    const length = end - start;
    if (end > this.chunkEnd) {
      if (length > MAX_LENGTH_IN_CHUNK) {
        this.endChunk();
        return copyText(this.input, start, end);
      }
      // Fields may use as little of this chunk as of the last one, whose rest was copied for nothing.
      const chunkLength = Math.min(Math.max(length, this.usedLength * 2, MIN_CHUNK_LENGTH), MAX_CHUNK_LENGTH);
      this.chunkStart = start;
      this.chunkEnd = this.findChunkEnd(start, end, start + chunkLength);
      this.chunk = copyText(this.input, start, this.chunkEnd);
      this.usedLength = 0;
    }
    this.usedLength += length + 3;
    return this.chunk.slice(start - this.chunkStart, end - this.chunkStart);
  }

  /** Avoids that the chunk has only a part of its last field, which would be copied again. */
  private findChunkEnd(start: number, minEnd: number, maxEnd: number): number {
    if (maxEnd >= this.input.length) return maxEnd;
    const text = this.input.slice(start, maxEnd);
    const end = start + this.findLastFieldEnd(text, this.input.charCodeAt(start - 1) === QUOTE);
    return end < minEnd ? maxEnd : end;
  }

  private findLastFieldEnd(text: string, startsInQuotes: boolean): number {
    const end = this.chunkStart + text.length;
    let lastQuote = -1;
    if (startsInQuotes || this.nextQuote < end) {
      lastQuote = text.lastIndexOf('"');
      const openingQuote = this.findLastOpenQuote(text, lastQuote, startsInQuotes);
      if (openingQuote !== undefined) return openingQuote;
    }
    const lastCr = this.nextCr < end ? text.lastIndexOf('\r') : -1;
    // A delimiter or line break before the last closing quote belongs to that field.
    return Math.max(text.lastIndexOf(this.delimiter), text.lastIndexOf('\n'), lastCr, lastQuote + 1);
  }

  /** Returns the position of the opening quote of the field that `text` ends in, or -1 if it is before `text`. */
  private findLastOpenQuote(text: string, lastQuote: number, startsInQuotes: boolean): number | undefined {
    // Following all quotes is slow, and one between a field end and other text can only be the opening or closing one.
    if (!this.trim && lastQuote > 0 && lastQuote < text.length - 1 && text.charCodeAt(lastQuote - 1) !== QUOTE) {
      const isAfterFieldEnd = this.isFieldEnd(this.chunkStart + lastQuote - 1);
      if (isAfterFieldEnd !== this.isFieldEnd(this.chunkStart + lastQuote + 1)) {
        return isAfterFieldEnd ? lastQuote : undefined;
      }
    }
    let openingQuote = startsInQuotes ? -1 : undefined;
    for (let quote = text.indexOf('"'); quote !== -1; quote = text.indexOf('"', quote + 1)) {
      if (openingQuote === undefined) openingQuote = quote;
      else if (this.input.charCodeAt(this.chunkStart + quote + 1) === QUOTE) quote++;
      else openingQuote = undefined;
    }
    return openingQuote;
  }

  /** Ends the chunk before a field that is copied alone, and the next one before such a field too if rows are alike. */
  private endChunk(): void {
    if (this.chunkEnd === 0) return;
    this.chunkEnd = 0;
    // V8 would discard optimized code if this integer became a fraction.
    this.usedLength = Math.floor(this.usedLength / 2);
  }
}

function copyText(text: string, start: number, end: number): string {
  // Joining two strings copies them, whereas `+` may only refer to them.
  return [text.slice(start, start + 1), text.slice(start + 1, end)].join('');
}
