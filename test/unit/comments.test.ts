import { expect, test } from 'vitest';

import { CsvParseError, parse, stringify } from '../../src/index.js';

const comments = { comments: true };

test.each([{}, comments])('reads and writes hash fields with %j', (options) => {
  const csv = '#id,name\n#1,"a\n#b"\n2,#end\n';
  const rows = parse(csv, options);
  expect(rows).toEqual([
    ['#id', 'name'],
    ['#1', 'a\n#b'],
    ['2', '#end'],
  ]);
  expect(stringify(rows, options)).toBe(csv);
  const records = parse(csv, { ...options, columns: true });
  expect(records).toEqual([
    { '#id': '#1', name: 'a\n#b' },
    { '#id': '2', name: '#end' },
  ]);
  expect(stringify(records, options)).toBe(csv);
});

test('validates hash rows after a BOM and reports the offending line', () => {
  expect(() => parse('\uFEFF#id,name\r\n#1', comments)).toThrow(
    new CsvParseError('Expected 2 fields but found 1', 2, 1, 2, 2)
  );
});

test('uses a hash as a delimiter only when explicitly selected', () => {
  const options = { ...comments, delimiter: '#' };
  expect(parse('#value', options)).toEqual([['', 'value']]);
  expect(stringify([['', 'value']], options)).toBe('#value\n');
});

test('infers columns from current records even for a header-only file', () => {
  expect(stringify(parse('id,name\n', { ...comments, columns: true }), comments)).toBe('');
});

test('handles chunk boundaries inside rows without extra line breaks or first-field quoting', () => {
  const row = Array.from({ length: 24_577 }, () => 'a');
  row[8191] = 'x'.repeat(150);
  row[8192] = '#data';
  row[16_383] = '';
  row[24_576] = 'y'.repeat(150);
  expect(stringify([['prev'], row, ['next']], { ...comments, delimiter: ';', recordDelimiter: '\r' })).toBe(
    `prev\r${row.join(';')}\rnext\r`
  );
});
