export const QUOTE = 0x22;
export const LF = 0x0a;
export const CR = 0x0d;

/** Rejects delimiters that would make the output or the input ambiguous. */
export function assertDelimiter(delimiter: string): void {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    throw new TypeError('The delimiter must be one character other than a double quote, CR, and LF.');
  }
}

/** Rejects options such as a delimiter alone, whose properties would all count as omitted. */
export function assertOptions(options: unknown): void {
  if (!isObject(options) || Array.isArray(options)) {
    throw new TypeError('The options must be an object.');
  }
}

/** Classes and other functions with properties can be options, records, and columns too. */
export function isObject(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

/** Rejects flags such as `'false'`, which would count as `true`. */
export function assertFlag(name: string, value: unknown): void {
  if (typeof value !== 'boolean') throw new TypeError(`\`${name}\` must be a boolean.`);
}

/**
 * Reads by index, since subclasses of arrays may override everything else, and other ways may skip holes. `check` throws
 * at the first wrong item, before a huge sparse array fills the memory.
 */
export function copyArray<T, U>(array: readonly T[], check: (item: T | undefined) => U): U[] {
  const copy: U[] = [];
  // Getters may change the length.
  const { length } = array;
  for (let i = 0; i < length; i++) copy.push(check(array[i]));
  return copy;
}
