/** Rejects delimiters that would make the output or the input ambiguous. */
export function assertDelimiter(delimiter: string): void {
  if (delimiter.length !== 1 || /["\r\n]/.test(delimiter)) {
    throw new TypeError('The delimiter must be one character other than a double quote, CR, and LF.');
  }
}
