import { parse as parseWithOracle } from 'csv-parse/sync';
import { expect, test } from 'vitest';

import type { ParseOptions, StringifyOptions } from '../../src/index.js';
import { CsvParseError, parse, stringify } from '../../src/index.js';
import { createRandom } from '../helpers/random.js';

const TIMEOUT_MS = 60_000;
const CASE_COUNT = 10_000;
const RECORD_DELIMITERS = ['\n', '\r\n', '\r'] as const;
const DELIMITERS = [',', ';', '\t', ' ', '=', "'", 'a', '\u3000', '\uFEFF', '\uD83D', '\uDE00'];
const FIELD_ALPHABET = ['a', '1', ' ', ',', ';', '\t', '"', "'", '=', '\n', '\r', '\uFEFF', '\u3000', 'あ', '😀'];

test(
  'parse reads back the rows that stringify wrote',
  () => {
    const random = createRandom(1);
    for (let i = 0; i < CASE_COUNT; i++) {
      const columnCount = 1 + random.integer(3);
      const rows = Array.from({ length: random.integer(4) }, () =>
        Array.from({ length: columnCount }, () => random.text(FIELD_ALPHABET, 4))
      );
      const delimiter = random.pick(DELIMITERS);
      const options: StringifyOptions = {
        bom: random.pick([true, false]),
        delimiter,
        recordDelimiter: random.pick(RECORD_DELIMITERS),
      };
      const csv = stringify(rows, options);
      expect(parse(csv, { delimiter, skipEmptyLines: random.pick([true, false]) }), JSON.stringify(csv)).toEqual(rows);
    }
  },
  TIMEOUT_MS
);

test(
  'csv-parse reads back the rows that stringify wrote',
  () => {
    const random = createRandom(4);
    for (let i = 0; i < CASE_COUNT; i++) {
      const rows = [Array.from({ length: 1 + random.integer(3) }, () => random.text(FIELD_ALPHABET, 4))];
      const recordDelimiter = random.pick(RECORD_DELIMITERS);
      const csv = stringify(rows, { recordDelimiter });
      expect(
        parseWithOracle(csv, { bom: true, record_delimiter: [...RECORD_DELIMITERS] }),
        JSON.stringify(csv)
      ).toEqual(rows);
    }
  },
  TIMEOUT_MS
);

test(
  'parse reads back long fields and many rows',
  () => {
    const random = createRandom(5);
    const createField = (): string =>
      random.pick(FIELD_ALPHABET).repeat(random.integer(random.pick([10, 1000, 20_000])));
    for (let i = 0; i < 100; i++) {
      const rows = Array.from({ length: 30 }, () => [createField(), createField(), random.text(FIELD_ALPHABET, 4)]);
      expect(parse(stringify(rows))).toEqual(rows);
    }
    const rows = Array.from({ length: CASE_COUNT }, () => [
      random.text(FIELD_ALPHABET, 4),
      random.text(FIELD_ALPHABET, 4),
    ]);
    expect(parse(stringify(rows))).toEqual(rows);
  },
  TIMEOUT_MS
);

test(
  'parse reads back the records that stringify wrote',
  () => {
    const random = createRandom(2);
    for (let i = 0; i < CASE_COUNT; i++) {
      const names = new Set(Array.from({ length: 1 + random.integer(3) }, () => random.text(FIELD_ALPHABET, 4)));
      const records = Array.from({ length: 1 + random.integer(3) }, () =>
        Object.fromEntries(Array.from(names, (name) => [name, random.text(FIELD_ALPHABET, 4)]))
      );
      expect(parse(stringify(records), { columns: true })).toEqual(records);
    }
  },
  TIMEOUT_MS
);

test(
  'parse accepts, reads, and rejects the same inputs as csv-parse',
  () => {
    const random = createRandom(3);
    const alphabet = ['a', 'b', ' ', ',', ',', '"', '"', '\n', '\r\n', '\r', 'あ'];
    let acceptedCount = 0;
    for (let i = 0; i < CASE_COUNT * 5; i++) {
      const text = random.text(alphabet, 12);
      const options: ParseOptions = {
        relaxColumnCount: random.pick([true, false]),
        skipEmptyLines: random.pick([true, false]),
        trim: random.pick([true, false]),
      };
      // With trimming, csv-parse ignores a last line of whitespace only unless a line break ends it.
      const csv = options.trim ? `${text}\n` : text;
      // With trimming, csv-parse accepts a second quoted text after an empty one, such as `"" "a"`.
      if (options.trim && /"" +"/.test(csv)) continue;
      const expected = getRowsOrUndefined(() =>
        parseWithOracle(csv, {
          record_delimiter: ['\r\n', '\n', '\r'],
          relax_column_count: options.relaxColumnCount,
          skip_empty_lines: options.skipEmptyLines,
          trim: options.trim,
        })
      );
      const actual = getRowsOrUndefined(() => parse(csv, options), CsvParseError);
      expect(actual, JSON.stringify({ csv, options })).toEqual(expected);
      if (expected) acceptedCount++;
    }
    // Guards against a generator whose inputs are nearly all valid or nearly all malformed.
    expect(acceptedCount).toBeGreaterThan(CASE_COUNT);
    expect(acceptedCount).toBeLessThan(CASE_COUNT * 4);
  },
  TIMEOUT_MS
);

function getRowsOrUndefined(
  read: () => string[][],
  errorClass: new (...args: never[]) => Error = Error
): string[][] | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof errorClass) return undefined;
    throw error;
  }
}
