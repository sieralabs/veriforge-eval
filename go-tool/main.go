// Command loganalyzer reads JSON log lines and prints a summary of
// levels, frequent messages, and anomalies.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
)

// LogEntry is one JSON log line. Extra fields in the input are ignored.
type LogEntry struct {
	Timestamp string `json:"timestamp"`
	Level     string `json:"level"`
	Message   string `json:"message"`
}

// Summary holds the aggregated counts produced by analyze.
type Summary struct {
	LevelCounts     map[string]int
	MessageCounts   map[string]int
	TotalLines      int
	ValidLines      int
	Malformed       int
	ErrorCount      int
	PanicFatalCount int
}

// MessageCount is a message string and how often it occurred.
type MessageCount struct {
	Message string
	Count   int
}

// analyze reads non-empty lines from r, parses each as a JSON log
// object, and aggregates the summary. Malformed lines (invalid JSON,
// JSON values that are not objects, or fields with the wrong type) are
// counted rather than returned as errors. An error is returned only
// when reading from r itself fails.
func analyze(r io.Reader) (Summary, error) {
	summary := Summary{
		LevelCounts:   make(map[string]int),
		MessageCounts: make(map[string]int),
	}
	// bufio.Reader is used instead of bufio.Scanner so that
	// arbitrarily long log lines are handled without a fixed
	// buffer-size limit.
	reader := bufio.NewReader(r)
	for {
		line, err := reader.ReadString('\n')
		trimmed := strings.TrimSpace(line)
		if trimmed != "" {
			summary.TotalLines++
			processLine(trimmed, &summary)
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return summary, fmt.Errorf("reading input: %w", err)
		}
	}
	return summary, nil
}

func processLine(line string, summary *Summary) {
	// Each line must be a JSON object; other JSON values such as
	// "null", arrays, strings, or numbers are treated as malformed
	// (json.Unmarshal into a struct would silently accept null).
	if !strings.HasPrefix(line, "{") {
		summary.Malformed++
		return
	}
	var entry LogEntry
	if err := json.Unmarshal([]byte(line), &entry); err != nil {
		summary.Malformed++
		return
	}
	summary.ValidLines++

	level := strings.TrimSpace(entry.Level)
	levelKey := level
	if levelKey == "" {
		levelKey = "(missing)"
	}
	summary.LevelCounts[levelKey]++
	if strings.EqualFold(level, "ERROR") {
		summary.ErrorCount++
	}

	if entry.Message != "" {
		summary.MessageCounts[entry.Message]++
	}
	lower := strings.ToLower(entry.Message)
	if strings.Contains(lower, "panic") || strings.Contains(lower, "fatal") {
		summary.PanicFatalCount++
	}
}

// TopMessages returns the n most frequent messages, sorted by count
// descending and then by message ascending so ties are deterministic.
// A non-positive n returns no messages.
func (s Summary) TopMessages(n int) []MessageCount {
	if n <= 0 {
		return nil
	}
	counts := make([]MessageCount, 0, len(s.MessageCounts))
	for msg, count := range s.MessageCounts {
		counts = append(counts, MessageCount{Message: msg, Count: count})
	}
	sort.Slice(counts, func(i, j int) bool {
		if counts[i].Count != counts[j].Count {
			return counts[i].Count > counts[j].Count
		}
		return counts[i].Message < counts[j].Message
	})
	if n < len(counts) {
		counts = counts[:n]
	}
	return counts
}

func printSummary(w io.Writer, s Summary, top int) {
	fmt.Fprintf(w, "Total lines: %d\n", s.TotalLines)
	fmt.Fprintf(w, "Valid lines: %d\n", s.ValidLines)
	fmt.Fprintf(w, "Malformed lines: %d\n", s.Malformed)
	fmt.Fprintln(w, "")
	fmt.Fprintln(w, "Levels:")
	levels := make([]string, 0, len(s.LevelCounts))
	for level := range s.LevelCounts {
		levels = append(levels, level)
	}
	sort.Strings(levels)
	for _, level := range levels {
		fmt.Fprintf(w, "  %s: %d\n", level, s.LevelCounts[level])
	}
	fmt.Fprintln(w, "")
	fmt.Fprintf(w, "Top %d messages:\n", top)
	for _, mc := range s.TopMessages(top) {
		fmt.Fprintf(w, "  %d x %q\n", mc.Count, mc.Message)
	}
	fmt.Fprintln(w, "")
	fmt.Fprintln(w, "Anomalies:")
	fmt.Fprintf(w, "  malformed JSON: %d\n", s.Malformed)
	fmt.Fprintf(w, "  ERROR entries: %d\n", s.ErrorCount)
	fmt.Fprintf(w, "  panic/fatal messages: %d\n", s.PanicFatalCount)
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("loganalyzer", flag.ContinueOnError)
	fs.SetOutput(stderr)
	file := fs.String("file", "", "path to JSON log file (reads stdin when omitted)")
	top := fs.Int("top", 5, "number of most frequent messages to show")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *top < 0 {
		fmt.Fprintln(stderr, "error: --top must not be negative")
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "error: unexpected arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}

	var input io.Reader
	if *file != "" {
		f, err := os.Open(*file)
		if err != nil {
			fmt.Fprintf(stderr, "error: cannot read file %q: %v\n", *file, err)
			return 1
		}
		defer func() { _ = f.Close() }()
		input = f
	} else {
		input = stdin
	}

	summary, err := analyze(input)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 1
	}
	printSummary(stdout, summary, *top)
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
