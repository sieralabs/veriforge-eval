# py-tool: jsonfmt

A small JSON pretty-printer and validator, using only the Python 3 standard
library (no external dependencies).

`jsonfmt` reads JSON from a file or from stdin, validates it by parsing it,
and prints the document back out pretty-printed. The formatted output can go
to stdout (the default) or to a file.

Validation is strict JSON: the non-standard constants `NaN`, `Infinity`,
and `-Infinity` are rejected as invalid input, as are objects with
duplicate member names (which would otherwise silently keep only the
last value). Numbers are kept as their exact source tokens, so
reformatting never changes a number — `9007199254740993.0` comes back
out as `9007199254740993.0`, whatever its size or exponent. Input must
be valid UTF-8, and documents nested too deeply for the interpreter to
process are rejected with a clean error instead of a traceback. When
`--output` is given, the result is written to a temporary file and moved
into place only after it is complete, so a write failure never leaves a
truncated or partial document. An existing destination's owner, group,
permission bits, and extended POSIX access ACL are carried over to the
replacement; if its access rules cannot be preserved, the destination
is left unchanged and the command exits 2. On platforms without Unix
ownership support (such as Windows), `jsonfmt` refuses to overwrite an
existing `--output` destination for the same reason; writing to a new
path works normally.

## Usage

```
python3 -m jsonfmt [--indent N] [--sort-keys] [--output PATH] [file]
```

Run the command from the `py-tool` directory (or put `py-tool` on your
`PYTHONPATH`). When no file argument is given, input is read from stdin.

### Flags

| Flag | Description |
| --- | --- |
| `--indent N` | Number of spaces per indentation level (default: 2). |
| `--sort-keys` | Sort object keys in the output. |
| `--output PATH` | Write the formatted JSON to this file instead of stdout. |

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The input was valid JSON and was formatted. |
| 1 | The input was not valid JSON. |
| 2 | A file error: the input could not be read or the output not written. |

## Examples

Pretty-print a file with the default 2-space indent:

```
$ python3 -m jsonfmt data.json
{
  "name": "ada",
  "age": 36
}
```

Validate and format piped input, with 4-space indentation and sorted keys:

```
$ echo '{"z": 1, "a": 2}' | python3 -m jsonfmt --indent 4 --sort-keys
{
    "a": 2,
    "z": 1
}
```

Write the formatted output to a file instead of stdout:

```
$ echo '[1, 2]' | python3 -m jsonfmt --output pretty.json
```

Invalid JSON exits with code 1 and an error on stderr; an unreadable
input file or an unwritable output file exits with code 2.

## Tests

From the repository root:

```
python3 -m compileall py-tool
python3 -m unittest discover -s py-tool -v
```
