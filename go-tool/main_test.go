package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func mustAnalyze(t *testing.T, input string) Summary {
	t.Helper()
	summary, err := analyze(strings.NewReader(input))
	if err != nil {
		t.Fatalf("analyze returned unexpected error: %v", err)
	}
	return summary
}

func TestValidLinesCountedByLevel(t *testing.T) {
	input := strings.Join([]string{
		`{"timestamp":"2026-01-01T00:00:00Z","level":"INFO","message":"started"}`,
		`{"timestamp":"2026-01-01T00:00:01Z","level":"INFO","message":"started"}`,
		`{"timestamp":"2026-01-01T00:00:02Z","level":"WARN","message":"slow"}`,
		`{"timestamp":"2026-01-01T00:00:03Z","level":"ERROR","message":"failed"}`,
		`{"timestamp":"2026-01-01T00:00:04Z","level":"DEBUG","message":"trace"}`,
		`{"timestamp":"2026-01-01T00:00:05Z","level":"TRACE","message":"span"}`,
		`{"timestamp":"2026-01-01T00:00:06Z","level":"INFO","message":"extra","extra":{"x":1}}`,
		"",
	}, "\n")
	s := mustAnalyze(t, input)
	wantLevels := map[string]int{"INFO": 3, "WARN": 1, "ERROR": 1, "DEBUG": 1, "TRACE": 1}
	if len(s.LevelCounts) != len(wantLevels) {
		t.Fatalf("LevelCounts = %v, want %v", s.LevelCounts, wantLevels)
	}
	for level, want := range wantLevels {
		if got := s.LevelCounts[level]; got != want {
			t.Errorf("level %q = %d, want %d", level, got, want)
		}
	}
	if s.TotalLines != 7 || s.ValidLines != 7 || s.Malformed != 0 {
		t.Errorf("total=%d valid=%d malformed=%d, want 7/7/0", s.TotalLines, s.ValidLines, s.Malformed)
	}
	if s.ErrorCount != 1 {
		t.Errorf("ErrorCount = %d, want 1", s.ErrorCount)
	}
}

func TestMalformedLinesCountedAsAnomalies(t *testing.T) {
	input := strings.Join([]string{
		`{"level":"INFO","message":"ok"}`,
		`not json`,
		`{"level":"INFO","message":}`,
		`{"level":123,"message":"wrong type"}`,
		`null`,
		`["not","an","object"]`,
		`42`,
		``,
		`   `,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.Malformed != 6 {
		t.Errorf("Malformed = %d, want 6", s.Malformed)
	}
	if s.TotalLines != 7 || s.ValidLines != 1 {
		t.Errorf("total=%d valid=%d, want 7/1", s.TotalLines, s.ValidLines)
	}
	if s.LevelCounts["INFO"] != 1 {
		t.Errorf("INFO = %d, want 1", s.LevelCounts["INFO"])
	}
}

func TestTopNMessages(t *testing.T) {
	var lines []string
	add := func(msg string, n int) {
		for range n {
			lines = append(lines, `{"level":"INFO","message":"`+msg+`"}`)
		}
	}
	add("alpha", 3)
	add("beta", 2)
	add("gamma", 2)
	add("delta", 1)

	s := mustAnalyze(t, strings.Join(lines, "\n"))

	top2 := s.TopMessages(2)
	if len(top2) != 2 {
		t.Fatalf("TopMessages(2) len = %d, want 2: %+v", len(top2), top2)
	}
	if top2[0] != (MessageCount{Message: "alpha", Count: 3}) {
		t.Errorf("top2[0] = %+v, want alpha/3", top2[0])
	}
	// beta and gamma tie at 2; alphabetical order breaks the tie.
	if top2[1] != (MessageCount{Message: "beta", Count: 2}) {
		t.Errorf("top2[1] = %+v, want beta/2", top2[1])
	}

	all := s.TopMessages(10)
	wantAll := []MessageCount{
		{Message: "alpha", Count: 3},
		{Message: "beta", Count: 2},
		{Message: "gamma", Count: 2},
		{Message: "delta", Count: 1},
	}
	if len(all) != len(wantAll) {
		t.Fatalf("TopMessages(10) = %+v, want %+v", all, wantAll)
	}
	for i := range wantAll {
		if all[i] != wantAll[i] {
			t.Errorf("all[%d] = %+v, want %+v", i, all[i], wantAll[i])
		}
	}
	if got := s.TopMessages(0); len(got) != 0 {
		t.Errorf("TopMessages(0) = %+v, want empty", got)
	}
	if got := s.TopMessages(-1); len(got) != 0 {
		t.Errorf("TopMessages(-1) = %+v, want empty", got)
	}
}

func TestPanicFatalFlagging(t *testing.T) {
	input := strings.Join([]string{
		`{"level":"ERROR","message":"panic: nil pointer"}`,
		`{"level":"FATAL","message":"Fatal error occurred"}`,
		`{"level":"INFO","message":"recovered after PANIC"}`,
		`{"level":"INFO","message":"all good"}`,
		`{"level":"INFO","message":"a fatalistic approach"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	// panic (any case) or fatal (any case) substring matches.
	if s.PanicFatalCount != 4 {
		t.Errorf("PanicFatalCount = %d, want 4", s.PanicFatalCount)
	}
	if s.ErrorCount != 1 {
		t.Errorf("ErrorCount = %d, want 1 (only level exactly ERROR case-insensitively)", s.ErrorCount)
	}
	if s.LevelCounts["FATAL"] != 1 {
		t.Errorf("FATAL level count = %d, want 1", s.LevelCounts["FATAL"])
	}
}

func TestMissingLevelAndErrorCase(t *testing.T) {
	input := strings.Join([]string{
		`{"message":"no level here"}`,
		`{"level":" error ","message":"lowercase with spaces"}`,
		`{"level":"ERROR","message":"upper"}`,
		`{"level":"","message":"empty level"}`,
		`{"level":"error","message":"lowercase"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.MissingLevel != 1 {
		t.Errorf("MissingLevel = %d, want 1", s.MissingLevel)
	}
	if _, present := s.LevelCounts["(missing)"]; present {
		t.Errorf("supplied-level counts must not contain a (missing) key: %v", s.LevelCounts)
	}
	// ERROR counting is case-insensitive and trims whitespace.
	if s.LevelCounts[" error "] != 1 {
		t.Errorf("distinct level \" error \" = %d, want 1; counts=%v", s.LevelCounts[" error "], s.LevelCounts)
	}
	if s.LevelCounts[""] != 1 {
		t.Errorf("empty level = %d, want 1; counts=%v", s.LevelCounts[""], s.LevelCounts)
	}
	if s.ErrorCount != 3 {
		t.Errorf("ErrorCount = %d, want 3", s.ErrorCount)
	}
}

func TestEmptyInput(t *testing.T) {
	s := mustAnalyze(t, "")
	if s.TotalLines != 0 || s.ValidLines != 0 || s.Malformed != 0 {
		t.Errorf("empty input: total=%d valid=%d malformed=%d, want 0/0/0", s.TotalLines, s.ValidLines, s.Malformed)
	}
	if len(s.TopMessages(5)) != 0 {
		t.Errorf("TopMessages on empty input = %+v, want empty", s.TopMessages(5))
	}
}

func TestNoTrailingNewline(t *testing.T) {
	s := mustAnalyze(t, `{"level":"WARN","message":"last line"}`)
	if s.TotalLines != 1 || s.LevelCounts["WARN"] != 1 {
		t.Errorf("total=%d WARN=%d, want 1/1", s.TotalLines, s.LevelCounts["WARN"])
	}
}

type failingReader struct{}

func (failingReader) Read([]byte) (int, error) { return 0, errors.New("boom") }

func TestAnalyzeReadError(t *testing.T) {
	_, err := analyze(failingReader{})
	if err == nil {
		t.Fatal("analyze with failing reader returned nil error, want non-nil")
	}
}

func TestRunUnreadableFileExitsNonZero(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"--file", filepath.Join(t.TempDir(), "does-not-exist.log")}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatalf("run with unreadable file returned 0, want non-zero (stdout=%q stderr=%q)", stdout.String(), stderr.String())
	}
	if !strings.Contains(stderr.String(), "cannot read file") {
		t.Errorf("stderr = %q, want it to mention cannot read file", stderr.String())
	}
}

func TestRunStdinAndFileAndOutput(t *testing.T) {
	var stdout, stderr bytes.Buffer
	input := `{"level":"INFO","message":"hello"}` + "\n" + `bad json` + "\n" + `{"level":"ERROR","message":"panic now"}` + "\n"
	code := run(nil, strings.NewReader(input), &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run(stdin) code = %d, want 0 (stderr=%q)", code, stderr.String())
	}
	out := stdout.String()
	for _, want := range []string{
		"Total lines: 3",
		"Levels:",
		"INFO: 1",
		"ERROR: 1",
		"Top 5 messages:",
		"Anomalies:",
		"malformed JSON: 1",
		"ERROR entries: 1",
		"panic/fatal messages: 1",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output missing %q\nfull output:\n%s", want, out)
		}
	}

	// --file path and --top override.
	path := filepath.Join(t.TempDir(), "input.log")
	if err := os.WriteFile(path, []byte(input), 0o644); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	stderr.Reset()
	code = run([]string{"--file", path, "--top", "1"}, strings.NewReader(""), &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run(--file) code = %d, want 0 (stderr=%q)", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "Top 1 messages:") {
		t.Errorf("output missing Top 1 header:\n%s", stdout.String())
	}
}

func TestRunNegativeTopExitsNonZero(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"--top", "-1"}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run with --top -1 returned 0, want non-zero")
	}
}

func TestRunUnexpectedArgumentExitsNonZero(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"bogus-positional"}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run with unexpected positional arg returned 0, want non-zero")
	}
}

var _ io.Reader = failingReader{}

func TestNullKnownFieldsAreMalformed(t *testing.T) {
	input := strings.Join([]string{
		`{"level":null,"message":"ok"}`,
		`{"level":"ERROR","message":null}`,
		`{"timestamp":null,"level":"INFO","message":"ok"}`,
		`{"level":"INFO","message":"ok"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.Malformed != 3 || s.ValidLines != 1 {
		t.Errorf("malformed=%d valid=%d, want 3/1", s.Malformed, s.ValidLines)
	}
	if s.ErrorCount != 0 {
		t.Errorf("ErrorCount = %d, want 0 (null-message ERROR line is malformed)", s.ErrorCount)
	}
}

func TestCaseVariantKeysAreExtraFields(t *testing.T) {
	input := strings.Join([]string{
		`{"level":"INFO","Level":"ERROR","message":"a"}`,
		`{"level":"INFO","Level":1,"message":"b"}`,
		`{"Level":"ERROR","message":"c"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.Malformed != 0 || s.ValidLines != 3 {
		t.Fatalf("malformed=%d valid=%d, want 0/3", s.Malformed, s.ValidLines)
	}
	if s.LevelCounts["INFO"] != 2 || s.MissingLevel != 1 {
		t.Errorf("levels=%v missing=%d, want INFO=2 missing=1", s.LevelCounts, s.MissingLevel)
	}
	if s.ErrorCount != 0 {
		t.Errorf("ErrorCount = %d, want 0", s.ErrorCount)
	}
}

func TestEmptyMessageCountedWhenPresent(t *testing.T) {
	input := strings.Join([]string{
		`{"level":"INFO","message":""}`,
		`{"level":"INFO","message":""}`,
		`{"level":"INFO","message":"started"}`,
		`{"level":"INFO"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	top := s.TopMessages(1)
	if len(top) != 1 || top[0] != (MessageCount{Message: "", Count: 2}) {
		t.Fatalf("TopMessages(1) = %+v, want empty string with count 2", top)
	}
	if got := s.MessageCounts["started"]; got != 1 {
		t.Errorf("started count = %d, want 1", got)
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("disk full") }

func TestRunWriteErrorExitsNonZero(t *testing.T) {
	var stderr bytes.Buffer
	code := run(nil, strings.NewReader(`{"level":"INFO","message":"hi"}`+"\n"), failingWriter{}, &stderr)
	if code == 0 {
		t.Fatalf("run with failing stdout returned 0, want non-zero (stderr=%q)", stderr.String())
	}
	if !strings.Contains(stderr.String(), "writing summary") {
		t.Errorf("stderr = %q, want writing summary error", stderr.String())
	}
}

func TestRunHelpExitsZero(t *testing.T) {
	var stdout, stderr bytes.Buffer
	for _, arg := range []string{"--help", "-h"} {
		stdout.Reset()
		stderr.Reset()
		if code := run([]string{arg}, strings.NewReader(""), &stdout, &stderr); code != 0 {
			t.Errorf("run(%s) code = %d, want 0 (stderr=%q)", arg, code, stderr.String())
		}
	}
}

func TestLevelControlCharactersSanitized(t *testing.T) {
	var out bytes.Buffer
	s := Summary{
		LevelCounts:   map[string]int{"INFO\nFAKE: 999": 1},
		MessageCounts: map[string]int{},
		TotalLines:    1,
		ValidLines:    1,
	}
	if err := printSummary(&out, s, 5); err != nil {
		t.Fatalf("printSummary error: %v", err)
	}
	text := out.String()
	if strings.Contains(text, "\nFAKE: 999") {
		t.Errorf("output contains forged line:\n%q", text)
	}
	// The newline must be replaced, so the fake line is not on its own line.
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "FAKE:") {
			t.Errorf("output has a standalone forged line %q in:\n%q", line, text)
		}
	}
	if !strings.Contains(text, "INFO") || !strings.Contains(text, "FAKE") {
		t.Errorf("output should still show the sanitized level:\n%q", text)
	}
}

func TestMissingLevelSeparateFromLiteral(t *testing.T) {
	input := strings.Join([]string{
		`{"message":"no level"}`,
		`{"level":"(missing)","message":"literal"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.MissingLevel != 1 {
		t.Errorf("MissingLevel = %d, want 1", s.MissingLevel)
	}
	if got := s.LevelCounts["(missing)"]; got != 1 {
		t.Errorf("supplied (missing) level = %d, want 1; counts=%v", got, s.LevelCounts)
	}
	var out bytes.Buffer
	if err := printSummary(&out, s, 5); err != nil {
		t.Fatalf("printSummary error: %v", err)
	}
	// The two lines must be distinguishable: a supplied "(missing)"
	// level appears in the supplied-level list, while the omitted
	// level appears after it with an explicit label.
	text := out.String()
	if !strings.Contains(text, "(missing): 1") {
		t.Errorf("output missing supplied (missing) level line:\n%s", text)
	}
	if !strings.Contains(text, "Missing level: 1") {
		t.Errorf("output missing omitted-level line outside the supplied-level list:\n%s", text)
	}
	if strings.Count(text, "(missing): 1") != 1 {
		t.Errorf("supplied (missing) label should appear exactly once:\n%s", text)
	}
}

func TestSanitizeEscapesControlCharactersReversibly(t *testing.T) {
	if got, want := sanitize("INFO\n"), "INFO\\u000a"; got != want {
		t.Errorf("sanitize(INFO-newline) = %q, want %q", got, want)
	}
	if got, want := sanitize("INFO\x01"), "INFO\\u0001"; got != want {
		t.Errorf("sanitize(INFO-SOH) = %q, want %q", got, want)
	}
	if sanitize("INFO\n") == sanitize("INFO\x01") {
		t.Error("distinct control characters must sanitize to distinct strings")
	}
	if got := sanitize("INFO\tA"); got != "INFO\\u0009A" {
		t.Errorf("sanitize(tab) = %q, want escaped form, got %q", got, got)
	}
	// A literal backslash is escaped too, so a level containing an
	// actual newline renders differently from a level containing
	// the literal escape text for a newline.
	if got, want := sanitize("INFO\\u000a"), "INFO\\u005cu000a"; got != want {
		t.Errorf("sanitize(literal backslash-u000a) = %q, want %q", got, want)
	}
	if sanitize("INFO\n") == sanitize("INFO\\u000a") {
		t.Error("newline level and literal-escape level must sanitize differently")
	}
	if got := sanitize("A\\B"); got != "A\\u005cB" {
		t.Errorf("sanitize(literal backslash) = %q, want A\\u005cB form", got)
	}
}

func TestMissingLevelSeparateFromNoLevelSuppliedLiteral(t *testing.T) {
	input := strings.Join([]string{
		`{"message":"no level"}`,
		`{"level":"(no level supplied)","message":"literal"}`,
	}, "\n")
	s := mustAnalyze(t, input)
	if s.MissingLevel != 1 {
		t.Errorf("MissingLevel = %d, want 1", s.MissingLevel)
	}
	if got := s.LevelCounts["(no level supplied)"]; got != 1 {
		t.Errorf("supplied (no level supplied) level = %d, want 1", got)
	}
	var out bytes.Buffer
	if err := printSummary(&out, s, 5); err != nil {
		t.Fatalf("printSummary error: %v", err)
	}
	text := out.String()
	if !strings.Contains(text, "  (no level supplied): 1") {
		t.Errorf("output missing indented supplied-level line:\n%s", text)
	}
	if !strings.Contains(text, "Missing level: 1") {
		t.Errorf("output missing unindented omitted-level line:\n%s", text)
	}
	if strings.Contains(text, "  Missing level:") {
		t.Errorf("omitted-level line must be unindented, outside the supplied-level list:\n%s", text)
	}
}

func TestRunUnreadableFileWithControlPathEscapesDiagnostic(t *testing.T) {
	// A path containing a newline and an escape character: the
	// diagnostic must keep them escaped (single quoted rendering)
	// and must not contain a forged standalone line.
	evilName := filepath.Join(t.TempDir(), "evil\nFAKE: 999\x1b[31m.log")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--file", evilName}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatalf("run with unreadable evil path returned 0, want non-zero")
	}
	text := stderr.String()
	if strings.Contains(text, "\nFAKE: 999") {
		t.Errorf("stderr contains an unescaped newline creating a forged line: %q", text)
	}
	if !strings.Contains(text, "cannot read file") {
		t.Errorf("stderr missing cannot-read diagnostic: %q", text)
	}
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "FAKE:") {
			t.Errorf("stderr has a standalone forged line %q in %q", line, text)
		}
	}
	if strings.Contains(text, "\x1b[") {
		t.Errorf("stderr contains a raw escape sequence from the path: %q", text)
	}
}

func TestRunUnexpectedArgumentWithControlTextEscapesDiagnostic(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"bogus\nFAKE: 999\x1b[31m"}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run with unexpected control-text argument returned 0, want non-zero")
	}
	text := stderr.String()
	if strings.Contains(text, "\nFAKE: 999") {
		t.Errorf("stderr contains an unescaped newline from the argument: %q", text)
	}
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "FAKE:") {
			t.Errorf("stderr has a standalone forged line %q in %q", line, text)
		}
	}
	if strings.Contains(text, "\x1b[") {
		t.Errorf("stderr contains a raw escape sequence from the argument: %q", text)
	}
	if !strings.Contains(text, "unexpected arguments") {
		t.Errorf("stderr missing unexpected-arguments diagnostic: %q", text)
	}
}

func TestInvalidSurroundingWhitespaceIsMalformed(t *testing.T) {
	// Vertical tab and U+00A0 are not JSON whitespace, so lines
	// surrounded by them must be malformed rather than trimmed
	// into valid entries. Ordinary spaces, tabs, and CRLF still work.
	input := "\v{\"level\":\"ERROR\",\"message\":\"x\"}\n" +
		"\u00a0{\"level\":\"ERROR\",\"message\":\"y\"}\n" +
		"  {\"level\":\"INFO\",\"message\":\"ok\"}  \r\n" +
		"\t{\"level\":\"WARN\",\"message\":\"ok2\"}\n"
	s := mustAnalyze(t, input)
	if s.Malformed != 2 || s.ValidLines != 2 {
		t.Errorf("malformed=%d valid=%d, want 2/2", s.Malformed, s.ValidLines)
	}
	if s.ErrorCount != 0 {
		t.Errorf("ErrorCount = %d, want 0 (VT/NBSP lines are malformed)", s.ErrorCount)
	}
	if s.LevelCounts["INFO"] != 1 || s.LevelCounts["WARN"] != 1 {
		t.Errorf("levels=%v, want INFO=1 WARN=1", s.LevelCounts)
	}
}

func TestRunBadFlagWithControlTextEscapesDiagnostic(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"--bogus\nFAKE: 999\x1b[31m"}, strings.NewReader(""), &stdout, &stderr)
	if code != 2 {
		t.Fatalf("run with bad control flag code = %d, want 2 (stderr=%q)", code, stderr.String())
	}
	text := stderr.String()
	if strings.Contains(text, "\nFAKE: 999") {
		t.Errorf("stderr contains unescaped newline from flag token: %q", text)
	}
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "FAKE:") {
			t.Errorf("stderr has standalone forged line %q in %q", line, text)
		}
	}
	if strings.Contains(text, "\x1b[") {
		t.Errorf("stderr contains raw escape sequence from flag token: %q", text)
	}
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"--help"}, strings.NewReader(""), &stdout, &stderr); code != 0 {
		t.Fatalf("run(--help) code = %d, want 0", code)
	}
	if !strings.Contains(stderr.String(), "Usage of loganalyzer:") {
		t.Errorf("help output missing usage on stderr: %q", stderr.String())
	}
	if strings.Contains(stderr.String(), "\\u000aUsage") {
		t.Errorf("help output must not be escaped onto one line: %q", stderr.String())
	}
}
