// Command wcount is a small wc-like text file counter. It counts lines,
// words, and bytes or characters of a file, or of standard input when no
// file is given, and prints the requested counts.
package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// counts holds the measurements reported for one input.
type counts struct {
	lines int
	words int
	bytes int
	chars int
}

// countData measures data: bytes is the number of bytes, chars the number
// of characters, lines the number of newline-terminated lines, and words
// the number of whitespace-separated words.
func countData(data []byte) counts {
	c := counts{
		bytes: len(data),
		chars: utf8.RuneCount(data),
	}
	inWord := false
	for _, r := range string(data) {
		if r == '\n' {
			c.lines++
		}
		if unicode.IsSpace(r) {
			if inWord {
				c.words++
				inWord = false
			}
			continue
		}
		inWord = true
	}
	if inWord {
		c.words++
	}
	return c
}

// run parses args, reads the input, prints the requested counts, and
// returns the process exit code.
func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("wcount", flag.ContinueOnError)
	fs.SetOutput(stderr)
	showLines := fs.Bool("l", false, "print the line count")
	showWords := fs.Bool("w", false, "print the word count")
	showBytes := fs.Bool("c", false, "print the byte count")
	showChars := fs.Bool("m", false, "print the character count")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 1 {
		fmt.Fprintf(stderr, "wcount: too many arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}

	var input io.Reader = stdin
	name := "standard input"
	if fs.NArg() == 1 {
		name = fs.Arg(0)
		f, err := os.Open(name)
		if err != nil {
			fmt.Fprintf(stderr, "wcount: %v\n", err)
			return 1
		}
		defer f.Close()
		input = f
	}
	data, err := io.ReadAll(input)
	if err != nil {
		fmt.Fprintf(stderr, "wcount: read %s: %v\n", name, err)
		return 1
	}

	c := countData(data)

	lines := *showLines
	words := *showWords
	bytes := *showBytes
	chars := *showChars
	if !lines && !words && !bytes && !chars {
		lines, words, bytes = true, true, true
	}

	var out []string
	if lines {
		out = append(out, strconv.Itoa(c.lines))
	}
	if words {
		out = append(out, strconv.Itoa(c.words))
	}
	if bytes {
		out = append(out, strconv.Itoa(c.bytes))
	}
	if chars {
		out = append(out, strconv.Itoa(c.chars))
	}
	if fs.NArg() == 1 {
		out = append(out, fs.Arg(0))
	}
	if _, err := fmt.Fprintln(stdout, strings.Join(out, " ")); err != nil {
		fmt.Fprintf(stderr, "wcount: writing output: %v\n", err)
		return 1
	}
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
