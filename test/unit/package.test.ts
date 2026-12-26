import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';

const rootDirPath = path.resolve(import.meta.dirname, '../..');
const consumerDirPath = path.join(rootDirPath, '.tmp/test-package');

const PROGRAM = `
const csv = stringify([{ id: 1, name: 'a,b' }]);
process.stdout.write(JSON.stringify(parse(csv, { columns: true })));
try {
  parse('"');
} catch (error) {
  process.stdout.write(String(error instanceof CsvParseError));
}
`;
const PROGRAM_OUTPUT = '[{"id":"1","name":"a,b"}]true';

beforeAll(() => {
  const packageDirPath = path.join(consumerDirPath, 'node_modules/@willbooster/csv');
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
  fs.mkdirSync(packageDirPath, { recursive: true });
  // Without its own package scope, this directory would resolve the package name to the repository itself.
  fs.writeFileSync(path.join(consumerDirPath, 'package.json'), '{"type":"module"}');
  run('bun', ['run', 'build'], rootDirPath);
  run('bun', ['pm', 'pack', '--ignore-scripts', '--filename', path.join(consumerDirPath, 'package.tgz')], rootDirPath);
  run('tar', ['-xzf', 'package.tgz', '-C', packageDirPath, '--strip-components=1'], consumerDirPath);
}, 120_000);

afterAll(() => {
  fs.rmSync(consumerDirPath, { force: true, recursive: true });
});

test.each(['node', 'bun'])('the published package runs in %s as ESM and CommonJS', (runtime) => {
  const names = '{ CsvParseError, parse, stringify }';
  fs.writeFileSync(path.join(consumerDirPath, 'main.mjs'), `import ${names} from '@willbooster/csv';${PROGRAM}`);
  for (const target of ['@willbooster/csv', './node_modules/@willbooster/csv/dist/index.cjs']) {
    fs.writeFileSync(path.join(consumerDirPath, 'main.cjs'), `const ${names} = require('${target}');${PROGRAM}`);
    expect(run(runtime, ['main.cjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
  }
  expect(run(runtime, ['main.mjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
});

test.each(['node', 'bun'])('preserves comments across ESM and CommonJS in %s', (runtime) => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'mixed.mjs'),
    `import { createRequire } from 'node:module';
import * as esm from '@willbooster/csv';
const cjs = createRequire(import.meta.url)('@willbooster/csv');
for (const [reader, writer] of [[esm, cjs], [cjs, esm]]) {
  const data = reader.parse('# file\\nid\\n# row\\n1\\n# end', { comments: true, columns: true });
  process.stdout.write(writer.stringify(data, { comments: true }));
}`
  );
  expect(run(runtime, ['mixed.mjs'], consumerDirPath)).toBe('# file\nid\n# row\n1\n# end\n'.repeat(2));
});

test('a browser bundle shares comments between both loaders', () => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'browser.js'),
    `import * as esm from '@willbooster/csv';
const cjs = require('@willbooster/csv');
const options = { comments: true };
for (const [reader, writer] of [[esm, cjs], [cjs, esm]]) {
  console.log(writer.stringify(reader.parse('# file\\n1', options), options));
}`
  );
  run('bun', ['build', 'browser.js', '--target=browser', '--outfile=bundle.mjs'], consumerDirPath);
  expect(run('node', ['bundle.mjs'], consumerDirPath)).toBe('# file\n1\n\n'.repeat(2));
});

test.each(['node', 'bun'])(
  'results hold little more than their own text in memory in %s',
  (runtime) => {
    fs.writeFileSync(
      path.join(consumerDirPath, 'memory.mjs'),
      `import { parse, stringify } from '@willbooster/csv';

const getUsedMegabytes = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    globalThis.gc();
  }
  if (!globalThis.Bun) return process.memoryUsage().heapUsed / 1e6;
  const { extraMemorySize, heapSize } = (await import('bun:jsc')).heapStats();
  return (heapSize + extraMemorySize) / 1e6;
};
const createCsv = (rowCount, createRow) => Array.from({ length: rowCount }, (_, i) => createRow(i)).join('\\n');
const cases = {
  oneOfManyFields: (i) => parse(createCsv(100_000, (j) => i + ',a field longer than a few characters ' + j))[50_000][1],
  oneRowOfFile: (i) => parse(createCsv(100_000, (j) => i + ',a field longer than a few characters ' + j).slice(0, 40)),
  paddedField: (i) => parse(String(i).padEnd(30, 'a') + ' '.repeat(4_000_000), { trim: true }),
  longAndShortFields: (i) => 
    parse(createCsv(400, (j) => String(i).padEnd(36, '0') + ',' + String(j).padEnd(8200, 'a'))).map(([id]) => id),
  quoteAtEnd: (i) => parse('a'.repeat(4_000_000) + i + ',"a field that ends with a quote ' + i + '"""')[0][1],
  escapedQuotes: (i) => parse(createCsv(1000, (j) => '"' + '""a"",'.repeat(100) + i + j + '"')),
  escapedQuotesAmongShortFields: (i) =>
    parse(createCsv(1700, (j) => {
      const shortFields = [i, j, i + j].map((n) => String(n).padEnd(100, 'a'));
      return (j % 11 === 10 ? '"' + 'a'.repeat(590) + '""' + j + '",' : i + j + ',') + shortFields.join(',');
    })),
  preservedComment: (i) => parse(('# comment with a few words ' + i + '\\n' + ' '.repeat(4_000_000)).slice(0, 30),
    { comments: true }),
  writtenPartOfLongText: (i) => stringify([[(i + 'a'.repeat(4_000_000)).slice(0, 80)]]),
};
const megabytes = {};
for (const [name, run] of Object.entries(cases)) {
  const results = [run(0)];
  const before = await getUsedMegabytes();
  for (let i = 1; i <= 5; i++) results.push(run(i));
  megabytes[name] = (await getUsedMegabytes()) - before;
  if (results.length !== 6) throw new Error('The results must stay alive.');
}
process.stdout.write(JSON.stringify(megabytes));
`
    );
    const megabytes = JSON.parse(run(runtime, ['--expose-gc', 'memory.mjs'], consumerDirPath)) as Record<
      string,
      number
    >;
    // Bun holds strings joined from the input in two bytes per character. The inputs or intermediate strings hold more.
    expect(Object.entries(megabytes).filter(([, megabyte]) => megabyte > 10)).toEqual([]);
    expect(megabytes.oneOfManyFields).toBeLessThan(2);
  },
  60_000
);

test('the published types infer the results and reject unsupported values', () => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'types.ts'),
    `import { parse, stringify } from '@willbooster/csv';

interface User {
  id: number;
  name?: string;
  tags: string[];
}
declare const users: User[];
declare const relaxed: boolean;

export const rows: string[][] = parse('a');
export const records: Record<string, string>[] = parse('a', { columns: true });
export const named: Record<'id' | 'name', string>[] = parse('1,a', { columns: ['id', 'name'] });
export const partial: { id?: string }[] = parse('1', { columns: ['id'], relaxColumnCount: relaxed });
// @ts-expect-error -- Columns may be missing.
export const complete: { id: string }[] = parse('1', { columns: ['id'], relaxColumnCount: relaxed });
stringify(users, { columns: ['name', { key: 'id', header: 'ID' }] });
// @ts-expect-error -- An array is not a field.
stringify(users, { columns: ['tags'] });
// @ts-expect-error -- Every key becomes a column.
stringify(users);
`
  );
  typeCheck('types.ts');
});

test('the source uses only standard ECMAScript APIs', () => {
  typeCheck(path.join(rootDirPath, 'src/index.ts'));
});

function typeCheck(filePath: string): void {
  // `types` and `lib` leave out the declarations of Node.js, Bun, and the DOM.
  const options = ['--ignoreConfig', '--noEmit', '--strict', '--types', '', '--lib', 'es2022', '--target', 'es2022'];
  const tscPath = path.join(rootDirPath, 'node_modules/.bin/tsc');
  run(tscPath, [...options, '--module', 'nodenext', filePath], consumerDirPath);
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}
