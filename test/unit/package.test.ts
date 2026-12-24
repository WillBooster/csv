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
  fs.writeFileSync(path.join(consumerDirPath, 'main.cjs'), `const ${names} = require('@willbooster/csv');${PROGRAM}`);
  expect(run(runtime, ['main.mjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
  expect(run(runtime, ['main.cjs'], consumerDirPath)).toBe(PROGRAM_OUTPUT);
});

test.each([
  ['node', ['--expose-gc']],
  ['bun', ['--expose-gc']],
])('a field does not keep the parsed input in memory in %s', (runtime, runtimeArguments) => {
  fs.writeFileSync(
    path.join(consumerDirPath, 'memory.mjs'),
    `import { parse } from '@willbooster/csv';

const rowCount = 100_000;
const fields = [];
const getUsedMegabytes = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    globalThis.gc();
  }
  if (!globalThis.Bun) return process.memoryUsage().heapUsed / 1e6;
  const { extraMemorySize, heapSize } = (await import('bun:jsc')).heapStats();
  return (heapSize + extraMemorySize) / 1e6;
};
const keepField = (i) => {
  const input = Array.from({ length: rowCount }, (_, j) => \`\${i},a field longer than a few characters \${j}\`).join('\\n');
  fields.push(parse(input)[rowCount / 2][1]);
};
keepField(0);
const before = await getUsedMegabytes();
for (let i = 1; i <= 5; i++) keepField(i);
const after = await getUsedMegabytes();
process.stdout.write(JSON.stringify({ fieldCount: fields.length, megabytes: after - before }));
`
  );
  const { megabytes } = JSON.parse(run(runtime, [...runtimeArguments, 'memory.mjs'], consumerDirPath)) as {
    megabytes: number;
  };
  // The inputs hold more than 20 MB.
  expect(megabytes).toBeLessThan(2);
});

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
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}
