import vm from 'node:vm';

import { describe, expect, test } from 'vitest';

import type { CsvColumn, CsvValue } from '../../src/index.js';
import { parse, stringify } from '../../src/index.js';

test('writes each type of value', () => {
  // oxlint-disable-next-line unicorn/no-null -- `null` is a supported value.
  const row = ['a', '', undefined, null, -1, 1.5, 10n, true, false, new Date(0)];
  expect(stringify([row])).toBe('a,,,,-1,1.5,10,true,false,1970-01-01T00:00:00.000Z\n');
});

test.each([{}, () => 1, Symbol('a'), new Date(Number.NaN)])('rejects the unsupported value %o', (value) => {
  expect(() => stringify([[value as CsvValue]])).toThrow();
});

test.each(['\n', '\r\n', '\r'] as const)('quotes every kind of line break with the record delimiter %j', (end) => {
  expect(stringify([['a\nb', 'a\rb', 'a\r\nb', 'a"b', 'a,b', 'a b']], { recordDelimiter: end })).toBe(
    `"a\nb","a\rb","a\r\nb","a""b","a,b",a b${end}`
  );
});

test('quotes the given delimiter instead of commas', () => {
  expect(stringify([['a,b', 'a\tb']], { delimiter: '\t' })).toBe('a,b\t"a\tb"\n');
});

test('distinguishes a row with one empty field from an empty line', () => {
  expect(stringify([[''], [undefined], []])).toBe('""\n""\n\n');
});

test('writes the width that a row had before its getters ran', () => {
  const growing = ['a', 'b'];
  Object.defineProperty(growing, 0, { get: () => (growing.push('c'), 'a') });
  const shrinking = ['a', 'b'];
  Object.defineProperty(shrinking, 0, { get: () => ((shrinking.length = 1), 'a') });
  expect(stringify([growing, shrinking])).toBe('a,b\na,\n');
});

test('writes only the columns that were given before their getters ran', () => {
  const columns: CsvColumn<'id' | 'note'>[] = [];
  columns.push({
    key: 'id',
    get header() {
      columns.push('note');
      return 'ID';
    },
  });
  expect(stringify([{ id: 1, note: 'secret' }], { columns })).toBe('ID\n1\n');
});

test('writes the holes of sparse arrays as empty fields', () => {
  // oxlint-disable-next-line unicorn/no-new-array -- This makes a hole.
  expect(stringify([new Array<string>(1), Object.assign([], { 0: 'a', 2: 'b' })])).toBe('""\na,,b\n');
});

test('writes dates of other realms and with another tag', () => {
  class TaggedDate extends Date {
    readonly [Symbol.toStringTag] = 'TaggedDate';
  }
  const dates = [vm.runInNewContext('new Date(0)') as Date, new TaggedDate(0)];
  expect(stringify([dates])).toBe('1970-01-01T00:00:00.000Z,1970-01-01T00:00:00.000Z\n');
});

test('does not start with a delimiter that would be read as a byte order mark', () => {
  const options = { delimiter: '\uFEFF' };
  expect(parse(stringify([['', 'a']], options), options)).toEqual([['', 'a']]);
});

test.each<[string, unknown, object?]>([
  ['a record after a row', [['a'], { a: 1 }]],
  ['a row after a record', [{ a: 1 }, ['a']]],
  ['a string as a record', ['ab']],
  ['data that is not an array', new Set([['a']])],
  ['an unknown record delimiter', [['a']], { recordDelimiter: 'windows' }],
  ['a column without a header name', [{ a: 1 }], { columns: [{ key: 'a' }] }],
  ['a hole in the columns', [{ a: 1 }], { columns: Object.assign([], { 1: 'a' }) }],
  ['a flag that is not a boolean', [['a']], { bom: 'false' }],
  ['columns of rows', [['a']], { columns: false }],
  ['a header of rows', [['a']], { header: false }],
  ['an object with the tag of a date', [[{ [Symbol.toStringTag]: 'Date', toISOString: () => 'a' }]]],
])('rejects %s', (_, data, options) => {
  expect(() => stringify(data as string[][], options)).toThrow(TypeError);
});

test('starts with a byte order mark on request', () => {
  expect(stringify([['a']], { bom: true })).toBe('\uFEFFa\n');
});

describe('records', () => {
  const records = [
    { id: 1, name: 'Alice' },
    { id: 2, name: 'Bob' },
  ];

  test('are written below a header row by default', () => {
    expect(stringify(records)).toBe('id,name\n1,Alice\n2,Bob\n');
    expect(stringify(records, { header: false })).toBe('1,Alice\n2,Bob\n');
  });

  test('are written with the selected columns, order, and header names', () => {
    expect(stringify(records, { columns: [{ key: 'name', header: 'Full, name' }, 'id'] })).toBe(
      '"Full, name",id\nAlice,1\nBob,2\n'
    );
  });

  test('keep keys that only later records have', () => {
    expect(stringify<Record<string, CsvValue>>([{ a: 1 }, { b: 2, constructor: 3 }])).toBe(
      'a,b,constructor\n1,,\n,2,3\n'
    );
  });

  test('are written as a header row alone when there is no record', () => {
    expect(stringify([] as typeof records, { columns: ['id', 'name'] })).toBe('id,name\n');
    expect(stringify([])).toBe('');
  });
});

test('rejects columns for rows', () => {
  // @ts-expect-error -- The types reject this too.
  expect(() => stringify([['a']], { columns: ['a'] })).toThrow(TypeError);
  expect(() => stringify([['a']], ';' as unknown as object)).toThrow(TypeError);
  expect(() => stringify([['a']], [';'] as object)).toThrow(TypeError);
});

describe('formula neutralization', () => {
  test.each(['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'])(
    'prefixes strings starting with %j',
    (start) => {
      const [, field] = stringify([['x', `${start}1`]], { neutralizeFormulas: true }).split(/x,"?/);
      expect(field?.startsWith(`'${start}1`)).toBe(true);
    }
  );

  test('covers header names', () => {
    expect(stringify([{ '=1+1': '=2' }], { neutralizeFormulas: true })).toBe("'=1+1\n'=2\n");
  });

  test('changes neither other types nor other strings', () => {
    expect(stringify([[-1, -1n, 'a=1', '1-2', '']], { neutralizeFormulas: true })).toBe('-1,-1,a=1,1-2,\n');
  });

  test('is off by default', () => {
    expect(stringify([['=1', '-1']])).toBe('=1,-1\n');
  });
});

test('classes can be records, columns, and options', () => {
  class Job {
    static readonly id = 1;
  }
  class IdColumn {
    static readonly key = 'id';
    static readonly header = 'ID';
  }
  class Options {
    static readonly columns = [IdColumn];
    static readonly recordDelimiter = '\r\n';
  }
  expect(stringify([Job], Options)).toBe('ID\r\n1\r\n');
});

test('getters of a column do not change which columns are written', () => {
  const columns: { key: 'id' | 'name' | 'note'; header: string }[] = [
    {
      key: 'id',
      get header() {
        columns[1] = { key: 'note', header: 'note' };
        return 'ID';
      },
    },
    { key: 'name', header: 'name' },
  ];
  expect(stringify([{ id: 1, name: 'a', note: 'b' }], { columns })).toBe('ID,name\n1,a\n');
});

test.each([
  [{ id: 1 }, ['id'], 1, 'id\n1\n1\n'],
  [{ id: 1 }, undefined, 2, 'id\n1\n2\n'],
  [{ id: 1 }, [], 1, ''],
  [{}, undefined, 1, ''],
])('records like %j are not read more often than needed with the columns %j', (record, columns, expectedCount, csv) => {
  let readCount = 0;
  const records = Object.defineProperty([record], 1, {
    get: () => {
      readCount++;
      return 'id' in record ? { id: readCount } : {};
    },
  });
  expect(stringify(records, { columns } as object)).toBe(csv);
  expect(readCount).toBe(expectedCount);
});

test('records that getters append are written', () => {
  const records: { id: number }[] = [
    {
      get id() {
        if (records.length === 1) records.push({ id: 2 });
        return 1;
      },
    },
  ];
  expect(stringify(records)).toBe('id\n1\n2\n');
});

test('options are read once', () => {
  let readCount = 0;
  const options = {
    get header() {
      return readCount++ === 0;
    },
  };
  expect(stringify([{ id: 1 }], options)).toBe('id\n1\n');
  expect(readCount).toBe(1);
});

test('subclasses of arrays and dates do not change what is written', () => {
  class ActiveRecords extends Array<object> {
    override *[Symbol.iterator](): ArrayIterator<object> {
      yield this[0] as object;
    }
  }
  class DisplayDate extends Date {
    override toISOString(): string {
      return '01/01/1970';
    }
  }
  const records = new ActiveRecords({ id: 1 }, { id: 2, note: new DisplayDate(0) });
  expect(stringify(records as { id: number }[])).toBe('id,note\n1,\n2,1970-01-01T00:00:00.000Z\n');
  expect(() => stringify(new ActiveRecords({ id: 1 }, [2]) as { id: number }[])).toThrow(TypeError);
});
