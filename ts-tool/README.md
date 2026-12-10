# ts-tool — slug and string-case converter

A small TypeScript CLI that converts a string to kebab-case, snake_case,
camelCase, or PascalCase, and can optionally build a URL from the
resulting slug.

## Usage

```sh
node dist/cli.js --case <kebab|snake|camel|pascal> [--url BASE] <text>
```

If no text argument is given, the text is read from stdin.

### Flags

- `--case <name>` — output case: `kebab` (default), `snake`, `camel`, or
  `pascal`.
- `--url BASE` — build a URL as `BASE + "/" + slug` and print it instead of
  the bare slug.

### Exit codes

- `0` on success.
- Non-zero with a clear message on stderr for errors (unknown case,
  unknown flag, missing input).

## Examples

```sh
$ node dist/cli.js "Hello World"
hello-world

$ node dist/cli.js --case snake "Hello World"
hello_world

$ node dist/cli.js --case camel "release v2 notes"
releaseV2Notes

$ node dist/cli.js --case pascal "HTTP server"
HttpServer

$ node dist/cli.js --url https://example.com/docs "Getting Started Guide"
https://example.com/docs/getting-started-guide

$ echo "Hello World" | node dist/cli.js --case snake
hello_world
```

## Development

Node.js built-ins only; TypeScript is the single dev dependency.

```sh
npm ci        # install dev dependencies
npm run build # compile src/ to dist/
npm test      # run the node:test suite against dist/
```
