/** Rejects delimiters that would make the output or the input ambiguous. */
export function assertDelimiter(delimiter: string): void {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    throw new TypeError('The delimiter must be one character other than a double quote, CR, and LF.');
  }
}

/** Rejects flags such as `'false'`, which would count as `true`. */
export function assertFlags(flags: Readonly<Record<string, unknown>>): void {
  for (const [name, value] of Object.entries(flags)) {
    if (typeof value !== 'boolean') throw new TypeError(`\`${name}\` must be a boolean.`);
  }
}
