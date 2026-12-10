package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func TestSplitLines(t *testing.T) {
	tests := []struct {
		name    string
		content string
		want    []string
	}{
		{"empty file", "", nil},
		{"trailing newline", "b\na\n", []string{"b", "a"}},
		{"no trailing newline", "b\na", []string{"b", "a"}},
		{"keeps inner empty lines", "a\n\nb\n", []string{"a", "", "b"}},
		{"single line without newline", "only", []string{"only"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := splitLines(tt.content)
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("splitLines(%q) = %q, want %q", tt.content, got, tt.want)
			}
		})
	}
}

func TestSortLines(t *testing.T) {
	got := sortLines([]string{"banana", "apple", "cherry"}, false)
	want := []string{"apple", "banana", "cherry"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("sortLines ascending = %q, want %q", got, want)
	}
}

func TestSortLinesReverse(t *testing.T) {
	got := sortLines([]string{"banana", "apple", "cherry"}, true)
	want := []string{"cherry", "banana", "apple"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("sortLines descending = %q, want %q", got, want)
	}
}

func TestSortLinesDoesNotModifyInput(t *testing.T) {
	in := []string{"b", "a"}
	sortLines(in, false)
	if !reflect.DeepEqual(in, []string{"b", "a"}) {
		t.Errorf("sortLines modified its input: %q", in)
	}
}

func TestDedupe(t *testing.T) {
	got := dedupe([]string{"a", "a", "b", "c", "c", "c"})
	want := []string{"a", "b", "c"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("dedupe = %q, want %q", got, want)
	}
}

func TestRunLengths(t *testing.T) {
	got := runLengths([]string{"a", "a", "b", "c", "c", "c"})
	want := []lineCount{{"a", 2}, {"b", 1}, {"c", 3}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("runLengths = %v, want %v", got, want)
	}
}

func TestFormatCounts(t *testing.T) {
	got := formatCounts([]lineCount{{"a", 2}, {"b", 1}})
	want := []string{"2 a", "1 b"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("formatCounts = %q, want %q", got, want)
	}
}

func TestProcessCount(t *testing.T) {
	got := process([]string{"b", "a", "b"}, options{count: true})
	want := []string{"1 a", "2 b"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("process with count = %q, want %q", got, want)
	}
}

func TestProcessReverse(t *testing.T) {
	got := process([]string{"a", "c", "b"}, options{reverse: true})
	want := []string{"c", "b", "a"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("process reverse = %q, want %q", got, want)
	}
}

func TestProcessEmpty(t *testing.T) {
	if got := process(nil, options{}); len(got) != 0 {
		t.Errorf("process on empty input = %q, want no lines", got)
	}
}

func TestProcessEmptyWithCount(t *testing.T) {
	if got := process(nil, options{count: true}); len(got) != 0 {
		t.Errorf("process on empty input with count = %q, want no lines", got)
	}
}

func writeFileT(t *testing.T, dir, name, content string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("writing %s: %v", name, err)
	}
	return path
}

func TestRunPrintsSortedUniqueLinesToStdout(t *testing.T) {
	input := writeFileT(t, t.TempDir(), "input.txt", "banana\napple\nbanana\n")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", input}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run exited %d, stderr: %s", code, stderr.String())
	}
	if got, want := stdout.String(), "apple\nbanana\n"; got != want {
		t.Errorf("stdout = %q, want %q", got, want)
	}
}

func TestRunCountReverse(t *testing.T) {
	input := writeFileT(t, t.TempDir(), "input.txt", "b\na\nb\nc\n")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", input, "--count", "--reverse"}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run exited %d, stderr: %s", code, stderr.String())
	}
	if got, want := stdout.String(), "1 c\n2 b\n1 a\n"; got != want {
		t.Errorf("stdout = %q, want %q", got, want)
	}
}

func TestRunWritesOutputFile(t *testing.T) {
	dir := t.TempDir()
	input := writeFileT(t, dir, "input.txt", "b\na\na\n")
	output := filepath.Join(dir, "out.txt")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", input, "--output", output}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run exited %d, stderr: %s", code, stderr.String())
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatalf("reading output file: %v", err)
	}
	if got, want := string(data), "a\nb\n"; got != want {
		t.Errorf("output file = %q, want %q", got, want)
	}
	info, err := os.Stat(output)
	if err != nil {
		t.Fatalf("statting output file: %v", err)
	}
	// Windows has no Unix permission bits; Go reports a writable file as
	// 0666 there, so the owner-only mode is only asserted elsewhere.
	if runtime.GOOS != "windows" {
		if got := info.Mode().Perm(); got != 0o600 {
			t.Errorf("output file mode = %o, want 600", got)
		}
	}
	if stdout.Len() != 0 {
		t.Errorf("expected no stdout output when --output is set, got %q", stdout.String())
	}
}

func TestRunEmptyInputFile(t *testing.T) {
	input := writeFileT(t, t.TempDir(), "input.txt", "")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", input}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run exited %d, stderr: %s", code, stderr.String())
	}
	if stdout.Len() != 0 {
		t.Errorf("expected no output for an empty input file, got %q", stdout.String())
	}
}

func TestRunMissingInputFileFails(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", filepath.Join(t.TempDir(), "missing.txt")}, &stdout, &stderr)
	if code != 1 {
		t.Errorf("run with a missing input file exited %d, want 1", code)
	}
	if stdout.Len() != 0 {
		t.Errorf("expected no stdout for a missing input file, got %q", stdout.String())
	}
	if stderr.Len() == 0 {
		t.Errorf("expected an error message on stderr for a missing input file")
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) {
	return 0, errors.New("write rejected")
}

func TestRunStdoutWriteErrorFails(t *testing.T) {
	input := writeFileT(t, t.TempDir(), "input.txt", "a\nb\n")
	var stderr bytes.Buffer
	code := run([]string{"--input", input}, failingWriter{}, &stderr)
	if code != 1 {
		t.Errorf("run with a failing stdout exited %d, want 1", code)
	}
	if stderr.Len() == 0 {
		t.Errorf("expected an error message on stderr for a failed stdout write")
	}
}

func TestRunRejectsSameInputAndOutputFile(t *testing.T) {
	content := "b\na\nb\n"
	input := writeFileT(t, t.TempDir(), "input.txt", content)
	var stdout, stderr bytes.Buffer
	code := run([]string{"--input", input, "--output", input}, &stdout, &stderr)
	if code != 2 {
		t.Errorf("run with --output == --input exited %d, want 2", code)
	}
	data, err := os.ReadFile(input)
	if err != nil {
		t.Fatalf("re-reading input file: %v", err)
	}
	if string(data) != content {
		t.Errorf("input file was modified: %q, want %q", string(data), content)
	}
}

func TestRunRejectsAliasedInputAndOutput(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("hard links and symlinks need extra privileges on Windows")
	}
	content := "b\na\nb\n"
	dir := t.TempDir()
	input := writeFileT(t, dir, "input.txt", content)
	hard := filepath.Join(dir, "hard.txt")
	if err := os.Link(input, hard); err != nil {
		t.Fatalf("creating hard link: %v", err)
	}
	link := filepath.Join(dir, "link.txt")
	if err := os.Symlink(input, link); err != nil {
		t.Fatalf("creating symlink: %v", err)
	}
	for _, output := range []string{hard, link} {
		var stdout, stderr bytes.Buffer
		code := run([]string{"--input", input, "--output", output}, &stdout, &stderr)
		if code != 2 {
			t.Errorf("run with alias %s exited %d, want 2", output, code)
		}
	}
	data, err := os.ReadFile(input)
	if err != nil {
		t.Fatalf("re-reading input file: %v", err)
	}
	if string(data) != content {
		t.Errorf("input file was modified via an alias: %q, want %q", string(data), content)
	}
}

func TestRunRequiresInputFlag(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run(nil, &stdout, &stderr); code != 2 {
		t.Errorf("run without --input exited %d, want 2", code)
	}
}

func TestRunUnknownFlag(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"--bogus"}, &stdout, &stderr); code != 2 {
		t.Errorf("run with an unknown flag exited %d, want 2", code)
	}
}
