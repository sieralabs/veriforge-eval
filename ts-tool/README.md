# fetchfile (ts-tool)

`fetchfile` is a small TypeScript CLI that downloads a file from a URL to a
local path. It uses only the Node standard library (`node:http` / `node:https`),
follows up to 5 redirects, and enforces a total-request timeout and an optional
size limit.

## Build and test

```sh
cd ts-tool
npm ci
npm run build
npm test
```

Tests run against a local `node:http` fixture server; no external network
access is needed.

## Usage

```
fetchfile <url> --output <path> [--timeout <ms>] [--max-bytes <n>]
```

- `--output <path>` — file path to write the downloaded bytes to.
- `--output -` — write the downloaded bytes to stdout (the summary line goes
  to stderr in this mode, so the byte stream stays clean).
- `--timeout <ms>` — total time budget for the whole download, including any
  redirect hops (default: 30000).
- `--max-bytes <n>` — reject the download if the response body exceeds this
  many bytes (default: unlimited).

On success the tool prints one line with the number of bytes written and the
final URL after redirects, e.g.:

```
wrote 4096 bytes to data.bin from http://example.com/file
```

Redirects (301/302/303/307/308) are followed, up to 5 hops; the hop counter
resets per tool invocation, not per URL.

## Examples

```sh
# Simple download
fetchfile http://example.com/big.tar --output big.tar

# Stream to stdout instead of a file
fetchfile http://example.com/api/status --output -

# Give up after 2 seconds and at most 1 MiB
fetchfile http://example.com/blob --output blob.bin --timeout 2000 --max-bytes 1048576
```

## Exit codes

| Code | Meaning                             |
| ---- | ----------------------------------- |
| 0    | Success                            |
| 1    | Download or HTTP error (timeout, too many redirects, HTTP >= 400, `--max-bytes` exceeded, connection failure) |
| 2    | Bad flags or usage error            |
