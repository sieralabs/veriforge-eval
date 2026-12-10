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

## Invocation

After `npm run build`, run the CLI through the compiled entry point:

```sh
node dist/fetchfile.js <url> --output <path>
```

`npm link` (or `npm install -g .`) puts a `fetchfile` shim on `PATH` so the
short form below works; the examples use the short form for readability.

## Usage

```
fetchfile <url> --output <path> [--timeout <ms>] [--max-bytes <n>]
```

- `--output <path>` — file path to write the downloaded bytes to. The path is
  canonicalized to an absolute path; an existing destination must be a
  regular file — directories, symlinks, FIFOs, and other non-regular
  entries are refused, so validation, permission selection, and publication
  all operate on the same regular file. File output is
  staged in a private sibling directory and renamed into place only after the
  download succeeds, so a failed download never truncates an existing
  destination. At commit time — after all bytes have been written and
  flushed — the destination's current permission bits and owner/group are
  re-applied to the published file through the open file descriptor
  (chmod is not umask-adjusted; ownership is preserved where the platform
  supports chown). Note that replacement preserves ordinary permission
  bits and owner/group only — POSIX ACLs and other extended access
  controls are not carried over. On Windows, the private staging
  directory inherits the parent's access policy instead of a POSIX mode
  (the Node standard library cannot set Windows ACLs); ensure the
  output parent directory provides an appropriately restricted policy
  there.
- `--output -` — write the downloaded bytes to stdout (the summary line goes
  to stderr in this mode, so the byte stream stays clean).
- `--timeout <ms>` — total time budget for the whole download, including any
  redirect hops (default: 30000, max: 2147483647, Node's timer limit). The
  budget covers the request up to the point the response body has been fully
  written to the staging file; the final local rename that publishes the
  destination is not counted against it.
- `--max-bytes <n>` — reject the download if the response body exceeds this
  many bytes (default: unlimited).

Only `http:` and `https:` URLs are accepted, and URLs carrying credentials
(`user:pass@host`) are only accepted over `https:`. Redirects
(301/302/303/307/308) are followed up to 5 hops, and every redirect target is
re-validated with the same rules as the original URL; additionally, a redirect
may not leave the origin (scheme, host, and port) of the original URL, so an
HTTPS origin can never be downgraded or handed off to another host.

On success the tool prints one line with the number of bytes written and the
final URL after redirects, e.g.:

```
wrote 4096 bytes to /tmp/data.bin from http://example.com/file
```

The printed destination is the canonicalized absolute path, and the final URL
is shown with any userinfo credentials redacted.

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
| 1    | Download or local-write error (timeout, too many redirects, disallowed or invalid redirect target, HTTP >= 400, `--max-bytes` exceeded, connection failure, failure to open or rename the staging file, e.g. when the output parent directory is missing) |
| 2    | Usage error (unknown flags, non-numeric limits, invalid URL, non-http(s) scheme, credentials over http, `--output` that is empty, contains null bytes, or is a directory) |
