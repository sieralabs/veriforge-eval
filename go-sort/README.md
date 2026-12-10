# linesort

A small command-line tool that reads a text file, sorts its lines, and
removes duplicates. The result is printed to standard output or written
to a file.

## Usage

```sh
cd go-sort
go run . --input <path> [--output <path>] [--count] [--reverse]
```

Or, after building:

```sh
go build -o linesort .
./linesort --input <path> [--output <path>] [--count] [--reverse]
```

## Flags

- `--input <path>` — path of the input file. Required.
- `--output <path>` — path of the output file. Optional; when omitted,
  the result is printed to standard output.
- `--count` — prefix each line with the number of times it occurred in
  the input, as `<count> <line>`.
- `--reverse` — sort in descending order instead of ascending.

## Behavior

Lines are compared as raw strings and sorted in ascending order (or
descending with `--reverse`). Duplicates are removed after sorting, so
the output contains each distinct input line exactly once. When
`--count` is given, each output line is prefixed with its occurrence
count instead of the duplicates being dropped silently.

A trailing newline in the input does not produce a final empty line, but
empty lines inside the input are kept and sorted like any other line.
The output always ends with a single newline per line.

## Exit codes

These codes are produced by the built binary (`go build`). When the tool
is launched with `go run .`, the `go run` wrapper itself reports a failed
run as shell status 1.

- `0` — success.
- `1` — an I/O error: the input file could not be read, or the output
  could not be written (to the output file or to standard output).
- `2` — invalid command line (unknown flag, `--input` missing, or
  `--output` naming the same file as `--input`, including via a symlink
  or hard link).

## Examples

Sort a file and remove duplicate lines:

```sh
$ go run . --input fruit.txt
apple
banana
cherry
```

Reverse order, written to a file:

```sh
$ go run . --input fruit.txt --reverse --output sorted.txt
```

Include duplicate counts:

```sh
$ go run . --input fruit.txt --count
1 apple
2 banana
1 cherry
```

## Development

```sh
cd go-sort
gofmt -l .
go vet ./...
go test ./...
```
