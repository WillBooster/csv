## Maintenance Scope

This package parses and stringifies CSV synchronously, from string to string arrays or records and back. Keep these properties:

- No runtime dependencies, and only a few devDependencies: the package exists to reduce npm supply-chain risk.
- Only standard ECMAScript APIs, so that it runs in Node.js, Bun, browsers, and Cloudflare Workers.
- Parsing takes time linear in the input size.
- Neither parsed fields nor the stringified output keep the input or an unbounded amount of other text in memory; a parsed field may keep the chunk that it was copied with, whose length is limited. V8 and JavaScriptCore represent substrings and concatenations as references, so check a change to string handling in both Node.js and Bun.
- Malformed input throws an error with its position instead of being guessed at.

Do not add streaming, asynchronous APIs, type casting, character encodings, or delimiter detection. Do not copy or translate code from other CSV libraries.
