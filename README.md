# @willbooster/csv

[![npm version](https://img.shields.io/npm/v/@willbooster/csv.svg)](https://www.npmjs.com/package/@willbooster/csv)
[![license](https://img.shields.io/npm/l/@willbooster/csv.svg)](LICENSE)
[![Test](https://github.com/WillBooster/csv/actions/workflows/test.yml/badge.svg)](https://github.com/WillBooster/csv/actions/workflows/test.yml)
[![semantic-release](https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg)](https://github.com/semantic-release/semantic-release)
[![wbfy](https://img.shields.io/badge/wbfy-22.14.1-1e90ff.svg)](https://github.com/WillBooster/shared/tree/main/packages/wbfy)

Zero-dependency CSV parser and stringifier written in TypeScript. It is synchronous, turns strings into rows or records
and back, and runs in Node.js, Bun, browsers, and Cloudflare Workers.

[csv-parse and csv-stringify](https://github.com/adaltas/node-csv) and [Papa Parse](https://github.com/mholt/PapaParse)
are the established CSV libraries for JavaScript, and we are grateful to their authors and contributors. They cover far
more than this package does, so choose them when you need more than the scope below. This package is written from
scratch, contains no code from them, and is tested against csv-parse as an oracle.

## Support Scope

This package maintains only what WillBooster uses:

- Parsing follows [RFC 4180](https://www.rfc-editor.org/rfc/rfc4180), accepts CRLF, LF, and CR as row ends (even mixed),
  and takes time linear in the input size.
- Malformed input throws an error with its position. The parser never guesses what a misplaced quote means.
- Parsed fields do not keep the input in memory, so you can keep a few fields of a large file.
- There are no runtime dependencies.

Streaming, asynchronous APIs, type casting, character encodings, delimiter detection, and quote characters other than
`"` are out of scope.

## Usage

```sh
npm install @willbooster/csv
```

```ts
import { CsvParseError, parse, stringify } from '@willbooster/csv';

parse('id,name\n1,Alice\n');
// [['id', 'name'], ['1', 'Alice']]

parse('id,name\n1,Alice\n', { columns: true });
// [{ id: '1', name: 'Alice' }]

parse('1,Alice\n', { columns: ['id', 'name'] });
// [{ id: '1', name: 'Alice' }]

stringify([
  ['id', 'name'],
  [1, 'Alice'],
]);
// 'id,name\n1,Alice\n'

stringify([{ id: 1, name: 'Alice', age: 20 }], { columns: ['name', { key: 'id', header: 'ID' }] });
// 'name,ID\nAlice,1\n'

try {
  parse('id,name\n1,"Alice');
} catch (error) {
  if (error instanceof CsvParseError) console.error(error.line, error.column); // 2 3
}
```

### `parse(input, options?)`

| Option             | Default | Description                                                                                                                                    |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `comments`         | `false` | Preserves [whole-line comments](#whole-line-comments) starting with `#`.                                                                       |
| `columns`          | `false` | `true` returns records named by the first row. A list of names returns records too, and reads every row as data.                               |
| `delimiter`        | `','`   | One character (UTF-16 code unit) other than `"`, CR, and LF.                                                                                   |
| `relaxColumnCount` | `false` | Accepts rows whose number of fields differs from the first row or `columns`. Records then lack the missing columns and drop the excess fields. |
| `skipEmptyLines`   | `false` | Skips lines without any character or, with `trim`, with whitespace only. Otherwise, an empty line is a row with one empty field.               |
| `trim`             | `false` | Removes the whitespace that `String.prototype.trim` removes around fields, but not inside quotes.                                              |

- Every field is a string.
- A leading byte order mark is ignored.
- Duplicate column names throw an error, since a record would silently lose a column. Parse such input into rows, or drop
  the header row and pass unique names as `columns`.
- A column can have any name, including `__proto__`. Records are plain objects that own exactly their columns.
- Invalid input throws `CsvParseError`, whose `line` and `column` start from 1. Invalid options throw `TypeError`.

### `stringify(data, options?)`

`data` is an array of rows, written as they are, or an array of records.

| Option               | Default  | Description                                                                                                                                               |
| -------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `comments`           | `false`  | Writes [preserved comments](#whole-line-comments) and quotes first fields starting with `#`.                                                              |
| `columns`            | all keys | Records only: the columns to write in this order, as keys or `{ key, header }`. Defaults to the preserved header followed by new keys in discovery order. |
| `header`             | `true`   | Records only: whether to write the header row.                                                                                                            |
| `delimiter`          | `','`    | One character (UTF-16 code unit) other than `"`, CR, and LF.                                                                                              |
| `recordDelimiter`    | `'\n'`   | `'\n'`, `'\r\n'`, or `'\r'`, written after every row including the last one.                                                                              |
| `bom`                | `false`  | Starts the output with a byte order mark, which Excel needs to read UTF-8.                                                                                |
| `neutralizeFormulas` | `false`  | Prefixes `'` to strings that spreadsheets may evaluate. See [Formula injection](#formula-injection).                                                      |

| Value                         | Field                                                             |
| ----------------------------- | ----------------------------------------------------------------- |
| `undefined`, `null`           | Empty                                                             |
| `number`, `bigint`, `boolean` | What `String` returns, such as `-1`, `NaN`, and `true`            |
| `Date`                        | What `Date.prototype.toISOString` returns; an invalid date throws |
| Other objects, functions      | Throws `TypeError`                                                |

- Fields containing a quote, the delimiter, CR, or LF are quoted, whatever `recordDelimiter` is.
- A row with a single empty field is written as `""` to tell it from an empty line. A row without fields (`[]`) is an
  empty line. `parse` skips it with `skipEmptyLines` and otherwise reads it as a row with one empty field, which among
  wider rows is an error without `relaxColumnCount`.
- Without `columns`, a header preserved by `comments` comes first. Remaining keys follow in order of first appearance. `Object.keys` lists array indices
  such as `2026` before the other keys of a record. Pass `columns` to choose another order.
- Every record is a row, and a missing value is an empty field. Without any column, no
  row is written.
- Repeated header names are written as they are, but `parse` rejects them with `columns: true`.
- Invalid options, other values, and data mixing rows and records throw `TypeError`. With `columns: []`, data
  whose first item is a row throws too, but nothing else in the data is checked. An output longer than the maximum
  string length of the engine throws `RangeError`.

### Whole-line comments

By default, `#` is data. Enable this extension on both calls to edit a file with comments.

```ts
const records = parse('# team\nid,name\n# lead\n1,Alice\n# end\n', { columns: true, comments: true });
records[0].name = 'Ada';
stringify(records, { comments: true });
// '# team\nid,name\n# lead\n1,Ada\n# end\n'
```

- A comment starts with `#` at the very start of a row, after any initial BOM and before trimming. It ends at CR,
  LF, CRLF or end of input. Quotes and delimiters in it are literal. A hash after whitespace, in a later field or
  inside a multiline quoted field is data. Comment lines count toward error positions.
- Edit the returned array in place, for example with `splice` to remove rows. A new array or a separate instance of the library loses the metadata. Leading and trailing comments stay at the ends.
  Comments between rows follow the next row or record by identity, including after the header. Removing or replacing
  that object omits its comments. Repeating it repeats its comments.
- With `columns: true`, the original header determines the initial column order even with no records. New keys follow it.
  Deleting a key leaves its header in place. Pass `columns` to remove or rename columns. For headerless records, pass the same `columns` list
  and `header: false` when writing to keep positions even for numeric keys such as `2026`.
- Comment text is preserved verbatim. Use `recordDelimiter` and `bom` to choose line endings and BOM as usual.
  Only use this extension with readers that recognize comments. Formula neutralization applies only to CSV fields.

### Formula injection

Spreadsheets evaluate a cell such as `=HYPERLINK(...)` even when it comes from a CSV file. When people open files that
contain untrusted text in a spreadsheet, set `neutralizeFormulas: true`. It prefixes `'` to strings, including header
names, that start with `=`, `+`, `-`, `@`, their full-width forms (`＝`, `＋`, `－`, `＠`), tab, CR, or LF. Values of other
types, such as the number `-1`, stay as they are.

This changes the data: the string `-1` becomes `'-1`, and `parse` does not restore it. Do not use it for files that
programs read back. It lowers the risk but cannot cover every spreadsheet and import setting.

## Migration

### From csv-parse

| csv-parse                          | @willbooster/csv                                                      |
| ---------------------------------- | --------------------------------------------------------------------- |
| `import ... from 'csv-parse/sync'` | `import { parse } from '@willbooster/csv'`                            |
| `Buffer` input                     | Decode it to a string first                                           |
| `bom: true`                        | Always on                                                             |
| `relax_column_count`               | `relaxColumnCount`                                                    |
| `skip_empty_lines`                 | `skipEmptyLines`                                                      |
| `record_delimiter`                 | Not needed: every kind of line break ends a row, even when mixed      |
| `cast`, `from_line`, `on_record`   | Edit in place for comments, otherwise use `map`, `slice`, or `filter` |

- Duplicate column names throw instead of keeping the last column.
- With `trim`, a last line holding only whitespace is an empty line even without a line break after it, so it is a row
  unless `skipEmptyLines` is set.

### From csv-stringify

| csv-stringify                          | @willbooster/csv                               |
| -------------------------------------- | ---------------------------------------------- |
| `import ... from 'csv-stringify/sync'` | `import { stringify } from '@willbooster/csv'` |
| `record_delimiter: 'windows'`          | `recordDelimiter: '\r\n'`                      |
| `escape_formulas`                      | `neutralizeFormulas`                           |
| `columns: { key: 'Header' }`           | `columns: [{ key: 'key', header: 'Header' }]`  |
| `columns` or `header` with arrays      | Pass the header as the first row               |
| `cast`                                 | Convert the values with `map` first            |

- Records are written with a header row by default. Set `header: false` to omit it.
- Without `columns`, keys that only later records have become columns too, instead of being dropped.
- Booleans are `true` and `false` instead of `1` and an empty field, dates are ISO 8601 strings instead of milliseconds,
  and objects throw instead of becoming JSON.
- A lone CR or LF in a field is quoted with every `recordDelimiter`, and a leading LF is neutralized too.

## Development

```sh
mise install
bun install --frozen-lockfile
bun run verify
bun run test
```
