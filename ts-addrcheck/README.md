# addrcheck

A small TypeScript CLI that validates and normalizes addresses. It reads
addresses one per line from a file or stdin and reports for each line
whether it is a valid email address, a valid URL, or neither.

## Usage

```sh
npm run build

# from a file
node dist/index.js --input addresses.txt

# from stdin
printf 'user@example.com\nhttps://example.com\n' | node dist/index.js
```

Output is one line per input line:

```
user@example.com -> valid email
https://example.com -> valid url
not an address -> invalid
```

Blank lines get an `invalid (empty)` verdict instead of an error; the exit
code stays 0.

## What counts as a valid URL

Only a small allowlist of schemes is accepted: `http`, `https`, `ftp`,
`ftps`, and `mailto`, plus protocol-relative URLs (`//example.com/x`).
Anything else — `javascript:`, `data:`, `file:`, … — is reported as
`invalid`. This guarantee holds for a consumer that renders verdicts
from an `http`/`https` page: protocol-relative URLs resolve against the
consumer's base URL, so a consumer on another base (for example a
locally opened `file:` report) must resolve the URL against its own
base and enforce its scheme policy there. URLs are parsed with the
WHATWG URL parser, so internationalized hosts (`https://münchen.de/`),
IPv6 hosts (`https://[::1]/`), and ports are handled correctly. Email
validation accepts Unicode letters in local parts and domains
(`café@example.com`). Length limits (RFC 5321) are measured in UTF-8
octets for the address and local part; domain labels are validated in
their IDNA ASCII form, because the DNS limits apply to the encoded
A-labels (RFC 5890). Punycode domains (`user@xn--e1afmkfd.xn--p1ai`)
validate like their decoded forms.

## Flags

| Flag | Description |
| --- | --- |
| `--input <path>` | Read addresses from a file. Default: stdin. |
| `--format <email\|url\|auto>` | Check every line as an email (`email`), a URL (`url`), or let the tool guess (`auto`, the default). |
| `--normalize` | Also print the normalized form of each address. |

With `--format email`, a URL such as `https://example.com` is reported as
`invalid` because it is not an email address, and vice versa with
`--format url`.

With `--normalize`, each line gains the normalized form:

```
User.Name@Example.COM -> valid email | normalized: user.name@example.com
HTTPS://Example.COM/Case?Key=AbC#Section -> valid url | normalized: https://example.com/Case?Key=AbC#Section
```

Email addresses are lowercased. For URLs, only the scheme and host are
lowercased; the case of the userinfo (`user:password@`), path, query, and
fragment is preserved because it can identify a different resource or
credential. A trailing slash on a bare origin is dropped
(`https://example.com/` -> `https://example.com`). If Unicode lowercasing
would push an address past the validator's length limits (for example a
local part of many `İ` characters, each lowercased to two code points),
or would map a URL to a different parsed host (for example a Greek
capital sigma at the end of a host, which raw lowercasing turns into
final sigma), the normalized form is omitted and only the verdict is
printed.

## Exit codes

- `0` — every line was processed (even if some lines were invalid)
- `1` — the input could not be read (including a single record larger
  than 64 KiB, which is rejected with a controlled error instead of
  being buffered)
- `2` — usage error (unknown flag, bad `--format` value, no input on a terminal)

Input streams through a fixed-size buffer, so memory use does not grow
with the batch size.

## Examples

```sh
# Classify a mixed batch with normalization
printf 'user@example.com\nhttps://example.com\nnope\n' | node dist/index.js --normalize

# Only accept URLs
printf 'https://example.com\nuser@example.com\n' | node dist/index.js --format url

# Validate a file of email addresses
node dist/index.js --input emails.txt --format email
```

## Development

```sh
npm install      # install devDependencies
npm run build    # compile src/ to dist/
npm test         # run the test suite (node --test on dist/)
```

Layout: `src/address.ts` (validation and normalization), `src/cli.ts`
(argument parsing and I/O), `src/index.ts` (entry point), and tests next to
the code in `src/*.test.ts`.
