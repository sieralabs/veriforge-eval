// Command wcount is a small wc-like text file counter. It counts lines,
// words, and bytes or characters of a file, or of standard input when no
// file is given, and prints the requested counts.
package main

import (
	"bufio"
	"bytes"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode"
)

// counts holds the measurements reported for one input. The fields are
// int64 so streamed input larger than 2 GiB cannot overflow the counters
// on 32-bit builds.
type counts struct {
	lines int64
	words int64
	bytes int64
	chars int64
}

// count measures r incrementally, so memory use stays constant for any
// input size: bytes is the number of bytes, chars the number of
// characters, lines the number of newline bytes, and words the number of
// whitespace-separated words.
func count(r io.Reader) (counts, error) {
	c := counts{}
	inWord := false
	br := bufio.NewReader(r)
	for {
		ru, size, err := br.ReadRune()
		if err != nil {
			if err == io.EOF {
				break
			}
			return c, err
		}
		c.bytes += int64(size)
		c.chars++
		if ru == '\n' {
			c.lines++
		}
		if unicode.IsSpace(ru) {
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
	return c, nil
}

// countData measures an in-memory buffer with the same streaming counter
// used for real input.
func countData(data []byte) counts {
	c, err := count(bytes.NewReader(data))
	if err != nil {
		// bytes.Reader ReadRune only returns io.EOF, so this is unreachable.
		panic("counting an in-memory buffer cannot fail: " + err.Error())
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
	c, err := count(input)
	if err != nil {
		fmt.Fprintf(stderr, "wcount: reading %s: %v\n", name, err)
		return 1
	}

	lines := *showLines
	words := *showWords
	bytes := *showBytes
	chars := *showChars
	if !lines && !words && !bytes && !chars {
		lines, words, bytes = true, true, true
	}

	var out []string
	if lines {
		out = append(out, strconv.FormatInt(c.lines, 10))
	}
	if words {
		out = append(out, strconv.FormatInt(c.words, 10))
	}
	if bytes {
		out = append(out, strconv.FormatInt(c.bytes, 10))
	}
	if chars {
		out = append(out, strconv.FormatInt(c.chars, 10))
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
