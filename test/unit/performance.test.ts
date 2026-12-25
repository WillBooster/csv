import { expect, test } from 'vitest';

import { parse, stringify } from '../../src/index.js';

const SCALE = 10;

test.each<[string, (size: number) => string]>([
  ['many rows', (size) => 'a,"b",c\r\n'.repeat(size)],
  ['many columns', (size) => 'a,"b",'.repeat(size)],
  ['a long unquoted field', (size) => 'a'.repeat(size * 10)],
  ['a quoted field with many escaped quotes and line breaks', (size) => `"${'""\n'.repeat(size * 3)}"`],
  ['much whitespace', (size) => `a${' '.repeat(size * 5)}b,${' '.repeat(size * 5)}`],
  ['many empty lines', (size) => '\r'.repeat(size * 3)],
  ['an unterminated quote after many rows', (size) => `${'a,"b"\n'.repeat(size)}"`],
])('parses %s in linear time', (_, createInput) => {
  expectLinearTime(createInput, parseIgnoringErrors);
});

test('stringifies in linear time', () => {
  expectLinearTime((size) => Array.from({ length: size }, () => ['a', 'b"c', 'd\ne']), stringify);
});

function parseIgnoringErrors(input: string): void {
  try {
    parse(input, { relaxColumnCount: true, trim: true });
  } catch {
    // Finding the position of an error must take linear time too.
  }
}

function expectLinearTime<T>(createInput: (size: number) => T, run: (input: T) => void): void {
  const size = 20_000;
  const [small, large] = [createInput(size), createInput(size * SCALE)];
  run(small);
  const smallTime = measure(() => run(small));
  const largeTime = measure(() => run(large));
  // Quadratic time would multiply the time by SCALE ** 2. The added milliseconds absorb timer and GC noise.
  expect(largeTime).toBeLessThan((smallTime + 2) * SCALE * 4);
}

/** The CPU time in milliseconds of the fastest of several runs, which other threads and processes disturb the least. */
function measure(run: () => void): number {
  return Math.min(
    ...Array.from({ length: 5 }, () => {
      const start = process.threadCpuUsage();
      run();
      const { system, user } = process.threadCpuUsage(start);
      return (system + user) / 1000;
    })
  );
}
