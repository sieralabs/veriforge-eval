// Command linesort reads a text file, sorts its lines, removes
// duplicates, and prints the result to standard output, or writes it to
// an output file.
package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

// options is the parsed command-line configuration of one run.
type options struct {
	count   bool
	reverse bool
}

// splitLines splits the content of an input file into lines. A trailing
// newline does not produce a final empty line, but empty lines inside the
// input are kept.
func splitLines(content string) []string {
	if content == "" {
		return nil
	}
	lines := strings.Split(content, "\n")
	if last := len(lines) - 1; lines[last] == "" {
		lines = lines[:last]
	}
	return lines
}

// sortLines returns a copy of lines in ascending order, or in descending
// order when reverse is set.
func sortLines(lines []string, reverse bool) []string {
	sorted := make([]string, len(lines))
	copy(sorted, lines)
	sort.Strings(sorted)
	if reverse {
		for i, j := 0, len(sorted)-1; i < j; i, j = i+1, j-1 {
			sorted[i], sorted[j] = sorted[j], sorted[i]
		}
	}
	return sorted
}

// dedupe removes adjacent duplicate lines from a sorted slice, keeping
// the first occurrence of each line.
func dedupe(sorted []string) []string {
	unique := make([]string, 0, len(sorted))
	for i, line := range sorted {
		if i == 0 || line != sorted[i-1] {
			unique = append(unique, line)
		}
	}
	return unique
}

// lineCount pairs a line with the number of times it occurred in the
// input.
type lineCount struct {
	line  string
	count int
}

// runLengths collapses a sorted slice into one entry per distinct line,
// together with its occurrence count.
func runLengths(sorted []string) []lineCount {
	counts := make([]lineCount, 0, len(sorted))
	for i, line := range sorted {
		if i > 0 && line == sorted[i-1] {
			counts[len(counts)-1].count++
			continue
		}
		counts = append(counts, lineCount{line: line, count: 1})
	}
	return counts
}

// formatCounts renders counted lines as "<count> <line>".
func formatCounts(counts []lineCount) []string {
	out := make([]string, len(counts))
	for i, lc := range counts {
		out[i] = fmt.Sprintf("%d %s", lc.count, lc.line)
	}
	return out
}

// process turns the input lines into the final output lines according to
// the options.
func process(lines []string, opts options) []string {
	sorted := sortLines(lines, opts.reverse)
	if opts.count {
		return formatCounts(runLengths(sorted))
	}
	return dedupe(sorted)
}

// readLines loads the input file and splits it into lines.
func readLines(path string) ([]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return splitLines(string(data)), nil
}

// sameFile reports whether a and b identify the same existing file,
// following symlinks and detecting hard links.
func sameFile(a, b string) bool {
	ia, erra := os.Stat(a)
	ib, errb := os.Stat(b)
	if erra != nil || errb != nil {
		return false
	}
	return os.SameFile(ia, ib)
}

// writeLines writes each line followed by a newline to the output file.
func writeLines(path string, lines []string) error {
	var b strings.Builder
	for _, line := range lines {
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return os.WriteFile(path, []byte(b.String()), 0o600)
}

// run parses the arguments, processes the input file, and writes the
// result to the output file or to standard output. It returns the process
// exit code.
func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("linesort", flag.ContinueOnError)
	fs.SetOutput(stderr)
	input := fs.String("input", "", "path of the input file (required)")
	output := fs.String("output", "", "path of the output file (default: standard output)")
	count := fs.Bool("count", false, "prefix each line with its duplicate count")
	reverse := fs.Bool("reverse", false, "reverse the sort order")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *input == "" {
		fmt.Fprintln(stderr, "linesort: the --input flag is required")
		return 2
	}
	lines, err := readLines(*input)
	if err != nil {
		fmt.Fprintf(stderr, "linesort: %v\n", err)
		return 1
	}
	out := process(lines, options{count: *count, reverse: *reverse})
	if *output != "" {
		if sameFile(*input, *output) {
			fmt.Fprintln(stderr, "linesort: --output names the same file as --input")
			return 2
		}
		if err := writeLines(*output, out); err != nil {
			fmt.Fprintf(stderr, "linesort: %v\n", err)
			return 1
		}
		return 0
	}
	for _, line := range out {
		if _, err := fmt.Fprintln(stdout, line); err != nil {
			fmt.Fprintf(stderr, "linesort: %v\n", err)
			return 1
		}
	}
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}
