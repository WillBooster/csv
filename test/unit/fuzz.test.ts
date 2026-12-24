import { parse as parseWithOracle } from 'csv-parse/sync';
import { expect, test } from 'vitest';

import type { ParseOptions, StringifyOptions } from '../../src/index.js';
import { CsvParseError, parse, stringify } from '../../src/index.js';
import { createRandom } from '../helpers/random.js';

const CASE_COUNT = 10_000;
const RECORD_DELIMITERS = ['\n', '\r\n', '\r'] as const;
const DELIMITERS = [',', ';', '\t'];
const FIELD_ALPHABET = ['a', '1', ' ', ',', ';', '\t', '"', "'", '=', '\n', '\r', '\uFEFF', '\u3000', 'あ', '😀'];

test('parse reads back the rows that stringify wrote', () => {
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
    expect(parseWithOracle(csv, { bom: true, delimiter, record_delimiter: [...RECORD_DELIMITERS] })).toEqual(rows);
  }
});

test('parse reads back the records that stringify wrote', () => {
  const random = createRandom(2);
  for (let i = 0; i < CASE_COUNT; i++) {
    const names = new Set(Array.from({ length: 1 + random.integer(3) }, () => random.text(FIELD_ALPHABET, 4)));
    const records = Array.from({ length: 1 + random.integer(3) }, () =>
      Object.fromEntries(Array.from(names, (name) => [name, random.text(FIELD_ALPHABET, 4)]))
    );
    expect(parse(stringify(records), { columns: true })).toEqual(records);
  }
});

test('parse accepts, reads, and rejects the same inputs as csv-parse', () => {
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
});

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
