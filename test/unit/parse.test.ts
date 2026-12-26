import { describe, expect, test } from 'vitest';

import type { ParseOptions } from '../../src/index.js';
import { CsvParseError, parse, parseRows } from '../../src/index.js';

describe('rows', () => {
  test.each<[string, string, string[][], ParseOptions?]>([
    ['no input', '', []],
    ['only a byte order mark', '\uFEFF', []],
    ['a byte order mark before a quote', '\uFEFF"a",b', [['a', 'b']]],
    [
      'no line break at the end',
      'a,b\n1,',
      [
        ['a', 'b'],
        ['1', ''],
      ],
    ],
    ['mixed row ends', 'a\r\nb\rc\nd\r', [['a'], ['b'], ['c'], ['d']]],
    [
      'quoted delimiters, quotes, and line breaks',
      '"a,""b""","\r\n\r\n"\r\n"""",""',
      [
        ['a,"b"', '\r\n\r\n'],
        ['"', ''],
      ],
    ],
    ['empty lines', 'a\n\n""\n', [['a'], [''], ['']]],
    [
      'skipped empty lines',
      '\n\r\na,b\n\r\n,\n\n',
      [
        ['a', 'b'],
        ['', ''],
      ],
      { skipEmptyLines: true },
    ],
    ['a quoted empty field, which is not an empty line', '""\n', [['']], { skipEmptyLines: true }],
    ['whitespace, which is not an empty line', ' \n', [[' ']], { skipEmptyLines: true }],
    ['trimmed whitespace-only lines', 'a\n \t\nb', [['a'], ['b']], { skipEmptyLines: true, trim: true }],
    ['whitespace kept by default', ' a , b', [[' a ', ' b']]],
    ['trimmed whitespace', ' a b\t, " c " ,\u3000d\u3000', [['a b', ' c ', 'd']], { trim: true }],
    ['a trimmed tab delimiter', ' a\t\t "b" \t', [['a', '', 'b', '']], { delimiter: '\t', trim: true }],
    ['another delimiter', 'a,b;"c;d"', [['a,b', 'c;d']], { delimiter: ';' }],
    ['a delimiter that is half of a surrogate pair', 'a\uD83D\uDE00', [['a', '\uDE00']], { delimiter: '\uD83D' }],
    ['inconsistent column counts', 'a,b\n1\n1,2,3', [['a', 'b'], ['1'], ['1', '2', '3']], { relaxColumnCount: true }],
  ])('reads %s', (_, input, expected, options) => {
    expect(parse(input, options)).toEqual(expected);
  });
});

test('numbered rows keep original record numbers through skipped lines and multiline fields', () => {
  const csv = '\nname\r\n"one\ntwo"\n \t\r""\nthree,four';
  const options = { relaxColumnCount: true, skipEmptyLines: true, trim: true };
  const rows = parseRows(csv, options);
  expect(rows.map(({ record }) => record)).toEqual([2, 3, 5, 6]);
  expect(rows.map(({ fields }) => fields)).toEqual(parse(csv, options));
});

describe('records', () => {
  test('are named by the header row', () => {
    expect(parse('id,name\n1,Alice\n2,Bob\n', { columns: true })).toEqual([
      { id: '1', name: 'Alice' },
      { id: '2', name: 'Bob' },
    ]);
  });

  test('are named by the given columns, with every row being data', () => {
    expect(parse('1,Alice\n2,Bob\n', { columns: ['id', 'name'] })).toEqual([
      { id: '1', name: 'Alice' },
      { id: '2', name: 'Bob' },
    ]);
  });

  test('omit missing columns when column counts are relaxed', () => {
    const records = parse('a,b\n1\n1,2', { columns: true, relaxColumnCount: true });
    expect(records.map((record) => Object.entries(record))).toEqual([
      [['a', '1']],
      [
        ['a', '1'],
        ['b', '2'],
      ],
    ]);
  });

  test('hold columns named after members of Object.prototype', () => {
    const [record] = parse('__proto__,constructor\n1,2', { columns: true });
    expect(Object.entries(record ?? {})).toEqual([
      ['__proto__', '1'],
      ['constructor', '2'],
    ]);
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
  });

  test('hold such columns even when Object.prototype is read-only', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Object.prototype, 'toString') as PropertyDescriptor;
    Object.defineProperty(Object.prototype, 'toString', { ...descriptor, writable: false });
    try {
      expect(parse('toString\n1', { columns: true }).map((record) => Object.entries(record))).toEqual([
        [['toString', '1']],
      ]);
    } finally {
      Object.defineProperty(Object.prototype, 'toString', descriptor);
    }
  });
});

describe('malformed input', () => {
  test.each<[string, number, number, number, number, (ParseOptions & { columns?: true })?]>([
    ['a,b\n1,b"c"', 2, 4, 2, 2],
    ['a, "b"', 1, 4, 1, 2],
    ['\uFEFFa,"b\nc""\n', 1, 3, 1, 2],
    ['a\n1,2', 2, 1, 2, 2],
    ['a,b\n\n1,2', 2, 1, 2, 2],
    ['\uFEFFa,b\n\n"c\nd",e\nf,"g', 5, 3, 4, 2, { skipEmptyLines: true }],
    ['a,\rb,q"u', 2, 4, 1, 3, { recordDelimiter: '\n' }],
    ['"a\r\nb",c\r"d"e', 3, 4, 2, 1],
    ['a,b\n"1\n",2\n3\n', 4, 1, 3, 2],
    ['a\n1,2,"x', 2, 5, 2, 3, { columns: true, relaxColumnCount: true }],
    ['a\n1,2,3', 2, 1, 2, 2, { columns: true, relaxColumnCount: true }],
    ['\na,b,a\n1,2,3', 2, 1, 2, 3, { columns: true, skipEmptyLines: true }],
  ])('reports physical and logical positions in %j', (input, line, column, record, field, options) => {
    let error: unknown;
    try {
      parse(input, options as ParseOptions);
    } catch (error_) {
      error = error_;
    }
    expect(error).toBeInstanceOf(CsvParseError);
    expect(error).toMatchObject({ column, line, record, field, name: 'CsvParseError' });
  });

  test.each(['', '::', '"', '\n', '\r'])('rejects the delimiter %j', (delimiter) => {
    expect(() => parse('a', { delimiter })).toThrow(TypeError);
  });

  test('rejects a flag that is not a boolean', () => {
    expect(() => parse('a', { skipEmptyLines: 'false' as unknown as boolean })).toThrow(TypeError);
    expect(() => parse('a', ';' as unknown as object)).toThrow(TypeError);
    expect(() => parse('a', [';'] as object)).toThrow(TypeError);
  });

  test.each([[['a', 'a']], [['a', undefined]], ['ab'], [new Set(['a', 'b'])]])('rejects the columns %o', (columns) => {
    expect(() => parse('1,2', { columns: columns as string[] })).toThrow(TypeError);
  });

  test('quotes only the beginning of a long duplicate column name', () => {
    const name = 'a'.repeat(100_000);
    let message = '';
    try {
      parse(`${name},${name}`, { columns: true });
    } catch (error) {
      ({ message } = error as CsvParseError);
    }
    expect(message).toMatch(/"a+…" is duplicated/);
    expect(message.length).toBeLessThan(200);
  });
});

test('excess fields cannot be silently dropped even when column counts are relaxed', () => {
  expect(() => parse('a\n1,', { columns: true, relaxColumnCount: true })).toThrow(CsvParseError);
  expect(() => parse('1,"a ""b"" c"', { columns: ['id'], relaxColumnCount: true })).toThrow(CsvParseError);
  expect(() => parse('a\n\n', { columns: [], relaxColumnCount: true, skipEmptyLines: true })).toThrow(CsvParseError);
});

describe('record delimiters', () => {
  test('keeps bare CR in LF-delimited exports', () => {
    expect(parse('id,note\n1,a\rb\n2,\r\n', { columns: true, recordDelimiter: '\n' })).toEqual([
      { id: '1', note: 'a\rb' },
      { id: '2', note: '\r' },
    ]);
  });

  test('keeps LF after CR in CR-delimited exports', () => {
    expect(parse('a\r\nb\r', { recordDelimiter: '\r' })).toEqual([['a'], ['\nb']]);
  });

  test('matches the entire CRLF sequence outside quotes', () => {
    expect(parse('a\rb\nc\r\n"x\r\ny"\r\n\r\n\r', { recordDelimiter: '\r\n', skipEmptyLines: true })).toEqual([
      ['a\rb\nc'],
      ['x\r\ny'],
      ['\r'],
    ]);
    expect(parse(' "a" \r\n\n b ', { recordDelimiter: '\r\n', trim: true })).toEqual([['a'], ['b']]);
    expect(() => parse('"a"\rb', { recordDelimiter: '\r\n' })).toThrow(CsvParseError);
  });

  test('rejects unsupported record delimiters', () => {
    expect(() => parse('', { recordDelimiter: 'auto' as 'any' })).toThrow(TypeError);
  });
});

test('options are read once', () => {
  let readCount = 0;
  const options = {
    get trim() {
      return readCount++ === 0;
    },
  };
  expect(parse(' a ', options)).toEqual([['a']]);
  expect(readCount).toBe(1);
});

test('subclasses of arrays name columns by their elements', () => {
  class FrozenColumns extends Array<string> {
    constructor(...names: string[]) {
      super(...names);
      Object.freeze(this);
    }
    override *[Symbol.iterator](): ArrayIterator<string> {
      yield 'x';
    }
  }
  const [record] = parse('1,2', { columns: new FrozenColumns('__proto__', 'id') });
  expect(Object.entries(record ?? {})).toEqual([
    ['__proto__', '1'],
    ['id', '2'],
  ]);
  expect(() => parse('1,2', { columns: new FrozenColumns('a', 'a') })).toThrow(TypeError);
});

test('long fields with an escaped quote among other fields have their own text', () => {
  const rows = Array.from({ length: 300 }, (_, i) => [
    ...['a', 'b', 'c'].map((name) => `${i}${name}`.padEnd(100, name)),
    `${i}: ${'left '.repeat(20)}"${' right'.repeat(20)} ${i}`,
  ]);
  const csv = rows.map((row) => `${row.slice(0, 3).join(',')},"${row[3]?.replace('"', '""')}"`).join('\n');
  expect(parse(csv)).toEqual(rows);
});
