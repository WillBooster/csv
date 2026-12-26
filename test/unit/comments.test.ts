import { expect, test } from 'vitest';

import { CsvParseError, parse, stringify } from '../../src/index.js';

const comments = { comments: true };

test('treats hashes as ordinary data by default and validates the option', () => {
  const rows = parse('#a,#b');
  expect(rows).toEqual([['#a', '#b']]);
  expect(stringify(rows)).toBe('#a,#b\n');
  expect(stringify(rows, comments)).toBe('"#a",#b\n');
  const invalid = { comments: 'false' as unknown as boolean };
  expect(() => parse('', invalid)).toThrow(TypeError);
  expect(() => stringify([], invalid)).toThrow(TypeError);
});

test('only recognizes a hash at the start of a row, before trimming', () => {
  const rows = parse('\uFEFF# "unbalanced,  \r\n #a,#b\r#\n"x\n#y",z #tail\r#end', { ...comments, trim: true });
  expect(rows).toEqual([
    ['#a', '#b'],
    ['x\n#y', 'z #tail'],
  ]);
  expect(stringify(rows, { ...comments, bom: true, recordDelimiter: '\r\n' })).toBe(
    '\uFEFF# "unbalanced,  \r\n"#a",#b\r\n#\r\n"x\n#y",z #tail\r\n#end\r\n'
  );
  expect(stringify(rows)).toBe('#a,#b\n"x\n#y",z #tail\n');
});

test('keeps file comments in place and moves intervening comments with records', () => {
  const records = parse('#file\n"#id",2\n#one\n1,a\n#two\n\n#again\n2,b\n#end', {
    ...comments,
    columns: true,
    skipEmptyLines: true,
  });
  records.reverse();
  Object.assign(records[0]!, { '#id': '#2' });
  expect(stringify(records, comments)).toBe('#file\n"#id",2\n#two\n#again\n"#2",b\n#one\n1,a\n#end\n');
  records.pop();
  expect(stringify(records, { ...comments, header: false })).toBe('#file\n#two\n#again\n"#2",b\n#end\n');
});

test('preserves comments on empty files, header-only files and rows with explicit columns', () => {
  for (const input of ['', '#only\n', '#before\na,b\n#after\n']) {
    expect(stringify(parse(input, { ...comments, columns: true }), comments)).toBe(input);
  }
  const records = parse('#first\na\n#second\nb', { ...comments, columns: ['key'] });
  expect(stringify(records, { ...comments, header: false })).toBe('#first\na\n#second\nb\n');
  const rows = parse('x\n#blank\n\n#end', comments);
  rows.reverse();
  expect(stringify(rows, comments)).toBe('#blank\n""\nx\n#end\n');
});

test('quotes empty first fields when a hash delimiter would start a comment', () => {
  const options = { ...comments, delimiter: '#' };
  const rows = [
    ['', 'b'],
    ['#', '#'],
  ];
  expect(parse(stringify(rows, options), options)).toEqual(rows);
});

test('reports the physical line and column after comments', () => {
  expect(() => parse('#a\r\na,b\n#"\rc', comments)).toThrow(new CsvParseError('Expected 2 fields but found 1', 4, 1));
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
