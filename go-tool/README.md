# wcount

A small `wc`-like command-line counter. It reads a text file (or standard
input when no file is given) and prints the number of lines, words, and
bytes or characters.

## Usage

```sh
cd go-tool
go run . [-l] [-w] [-c] [-m] [<file>]
```

Flags:

- `-l` — print the line count.
- `-w` — print the word count.
- `-c` — print the byte count.
- `-m` — print the character count (Unicode characters).

With no flags, the tool prints lines, words, and bytes, like `wc`. When
several flags are given, the counts are printed in the order lines, words,
bytes, characters. When a file argument is given, its name is appended to
the output, also like `wc`. With no file argument, input is read from
standard input.

Words are separated by Unicode whitespace. Lines are counted by newline
bytes, so a final line without a trailing newline does not add to the
line count.

The exit code is 0 on success. It is non-zero when the command line is
invalid (unknown flag, too many file arguments).

## Examples

Count everything for a file:

```sh
$ go run . poem.txt
3 9 47 poem.txt
```

Only words, reading standard input:

```sh
$ echo "hello world" | go run . -w
2
```

Characters instead of bytes:

```sh
$ printf 'héllo\n' | go run . -m
6
```

Lines and bytes together:

```sh
$ printf 'a\nb\n' | go run . -l -c
2 4
```
