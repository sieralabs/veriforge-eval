// Command loganalyzer reads JSON log lines and prints a summary of
// levels, frequent messages, and anomalies.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"unicode"
)

// LogEntry is one JSON log line. Extra fields in the input are ignored.
// Field presence is tracked so that an omitted field can be told apart
// from an explicitly supplied empty string, and so that null values
// (which encoding/json silently accepts for strings) are rejected.
// Only the exact lowercase keys are recognized; other keys, including
// case variants such as "Level", are treated as extra fields.
type LogEntry struct {
	Timestamp  string
	Level      string
	Message    string
	HasLevel   bool
	HasMessage bool
}

// trimJSONSpace removes only JSON whitespace (space, tab, CR, LF per
// RFC 8259) from both ends of s. Other Unicode spaces such as
// U+00A0 or a vertical tab are preserved so that JSON validation
// rejects lines surrounded by them instead of silently accepting
// them after strings.TrimSpace.
func trimJSONSpace(s string) string {
	return strings.Trim(s, " \t\r\n")
}

// parseEntry parses one line as a JSON object. It returns ok=false
// when the line is malformed: not a JSON object, invalid JSON, or a
// known field (exact key "timestamp", "level", or "message") present
// with a non-string value including null. Extra fields of any type,
// including case variants such as "Level", are ignored because map
// keys match exactly, unlike struct decoding which is
// case-insensitive for field names.
func parseEntry(line string) (LogEntry, bool) {
	trimmed := trimJSONSpace(line)
	if !strings.HasPrefix(trimmed, "{") {
		return LogEntry{}, false
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &fields); err != nil {
		return LogEntry{}, false
	}
	if fields == nil {
		return LogEntry{}, false
	}
	var entry LogEntry
	for _, key := range []string{"timestamp", "level", "message"} {
		raw, present := fields[key]
		if !present {
			continue
		}
		// A present known field must be a JSON string: reject null
		// explicitly (decoding null into a string is a silent
		// no-op), and let Unmarshal reject numbers, booleans,
		// objects, and arrays.
		if string(bytes.TrimSpace(raw)) == "null" {
			return LogEntry{}, false
		}
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return LogEntry{}, false
		}
		switch key {
		case "timestamp":
			entry.Timestamp = value
		case "level":
			entry.Level = value
			entry.HasLevel = true
		case "message":
			entry.Message = value
			entry.HasMessage = true
		}
	}
	return entry, true
}

// Summary holds the aggregated counts produced by analyze. Levels
// are keyed by their exact supplied value; an omitted level is
// counted separately in MissingLevel so that it cannot be confused
// with a supplied level value such as "(missing)".
type Summary struct {
	MissingLevel    int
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
// JSON values that are not objects, or known fields with the wrong
// type including null) are counted rather than returned as errors.
// An error is returned only when reading from r itself fails.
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
		trimmed := trimJSONSpace(line)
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
	entry, ok := parseEntry(line)
	if !ok {
		summary.Malformed++
		return
	}
	summary.ValidLines++

	// Count each distinct level value under its own name exactly
	// as supplied (including an explicit empty string); an omitted
	// level increments MissingLevel instead. The ERROR anomaly
	// check trims whitespace and ignores case.
	if entry.HasLevel {
		summary.LevelCounts[entry.Level]++
	} else {
		summary.MissingLevel++
	}
	if strings.EqualFold(strings.TrimSpace(entry.Level), "ERROR") {
		summary.ErrorCount++
	}

	if entry.HasMessage {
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

// sanitize escapes control characters and literal backslashes in s
// reversibly (a newline becomes the six characters \\u000a, U+0001
// becomes \\u0001, and a literal backslash becomes \\u005c), so a level
// value from untrusted input cannot forge additional lines in the
// terminal report and distinct level values remain distinguishable
// when printed: a level holding an actual newline can never render
// the same as a level holding the literal text of its escape.
func sanitize(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r == '\\' || unicode.IsControl(r) {
			fmt.Fprintf(&b, "\\u%04x", r)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func printSummary(w io.Writer, s Summary, top int) error {
	write := func(format string, args ...any) error {
		_, err := fmt.Fprintf(w, format, args...)
		return err
	}
	steps := []func() error{
		func() error { return write("Total lines: %d\n", s.TotalLines) },
		func() error { return write("Valid lines: %d\n", s.ValidLines) },
		func() error { return write("Malformed lines: %d\n", s.Malformed) },
		func() error { return write("\n") },
		func() error { return write("Levels:\n") },
	}
	for _, step := range steps {
		if err := step(); err != nil {
			return err
		}
	}
	levels := make([]string, 0, len(s.LevelCounts))
	for level := range s.LevelCounts {
		levels = append(levels, level)
	}
	sort.Strings(levels)
	for _, level := range levels {
		if err := write("  %s: %d\n", sanitize(level), s.LevelCounts[level]); err != nil {
			return err
		}
	}
	// The omitted-level count is reported outside the indented
	// supplied-level list, so it cannot be confused with any
	// supplied level value, whatever label that value may have.
	if s.MissingLevel > 0 {
		if err := write("Missing level: %d\n", s.MissingLevel); err != nil {
			return err
		}
	}
	if err := write("\nTop %d messages:\n", top); err != nil {
		return err
	}
	for _, mc := range s.TopMessages(top) {
		// %q already escapes control characters in messages.
		if err := write("  %d x %q\n", mc.Count, mc.Message); err != nil {
			return err
		}
	}
	if err := write("\nAnomalies:\n"); err != nil {
		return err
	}
	if err := write("  malformed JSON: %d\n", s.Malformed); err != nil {
		return err
	}
	if err := write("  ERROR entries: %d\n", s.ErrorCount); err != nil {
		return err
	}
	if err := write("  panic/fatal messages: %d\n", s.PanicFatalCount); err != nil {
		return err
	}
	return nil
}

// unwrapCause returns the innermost cause of err (for example the
// errno behind an *os.PathError) without any path or operation text,
// so diagnostics never re-print a raw, untrusted path embedded in a
// wrapped error.
func unwrapCause(err error) error {
	for {
		unwrapped := errors.Unwrap(err)
		if unwrapped == nil {
			return err
		}
		err = unwrapped
	}
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("loganalyzer", flag.ContinueOnError)
	// Capture parser output instead of writing it straight to
	// stderr: on a parse error the raw flag token may contain
	// newlines or escape sequences, which are escaped below before
	// anything reaches the terminal. Help output is fixed text and
	// is forwarded unchanged.
	var parseOutput bytes.Buffer
	fs.SetOutput(&parseOutput)
	file := fs.String("file", "", "path to JSON log file (reads stdin when omitted)")
	top := fs.Int("top", 5, "number of most frequent messages to show")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = parseOutput.WriteTo(stderr)
			return 0
		}
		fmt.Fprintf(stderr, "error: %s\n", sanitize(strings.TrimRight(parseOutput.String(), "\r\n")))
		return 2
	}
	if *top < 0 {
		fmt.Fprintln(stderr, "error: --top must not be negative")
		return 2
	}
	if fs.NArg() > 0 {
		quoted := make([]string, len(fs.Args()))
		for i, arg := range fs.Args() {
			quoted[i] = fmt.Sprintf("%q", arg)
		}
		fmt.Fprintf(stderr, "error: unexpected arguments: %s\n", strings.Join(quoted, " "))
		return 2
	}

	var input io.Reader
	if *file != "" {
		f, err := os.Open(*file)
		if err != nil {
			// The path is printed once, in quoted (escaped) form;
			// the cause is unwrapped so the *os.PathError does not
			// re-print the raw path with any control characters.
			fmt.Fprintf(stderr, "error: cannot read file %q: %v\n", *file, unwrapCause(err))
			return 1
		}
		defer func() { _ = f.Close() }()
		input = f
	} else {
		input = stdin
	}

	summary, err := analyze(input)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", unwrapCause(err))
		return 1
	}
	if err := printSummary(stdout, summary, *top); err != nil {
		fmt.Fprintf(stderr, "error: writing summary: %v\n", err)
		return 1
	}
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
