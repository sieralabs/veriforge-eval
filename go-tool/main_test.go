package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// errReader always fails, to exercise read-error handling.
type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("read failure") }

func TestCountLines(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  int64
	}{
		{"empty", "", 0},
		{"single line", "hello\n", 1},
		{"two lines", "a\nb\n", 2},
		{"no trailing newline", "a\nb", 1},
		{"blank lines", "\n\n\n", 3},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := countData([]byte(tt.input)).lines; got != tt.want {
				t.Errorf("countData(%q).lines = %d, want %d", tt.input, got, tt.want)
			}
		})
	}
}

func TestCountWords(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  int64
	}{
		{"empty", "", 0},
		{"only whitespace", "\n\n", 0},
		{"one word", "hello\n", 1},
		{"two words", "hello world\n", 2},
		{"repeated separators", "one  two\tthree\n", 3},
		{"across lines", "a b\nc d\n", 4},
		{"no trailing newline", "hello world", 2},
		{"single word no newline", "hello", 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := countData([]byte(tt.input)).words; got != tt.want {
				t.Errorf("countData(%q).words = %d, want %d", tt.input, got, tt.want)
			}
		})
	}
}

func TestCountBytes(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  int64
	}{
		{"empty", "", 0},
		{"ascii", "hello", 5},
		{"with newline", "hello\n", 6},
		{"utf-8 bytes", "héllo\n", 7},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := countData([]byte(tt.input)).bytes; got != tt.want {
				t.Errorf("countData(%q).bytes = %d, want %d", tt.input, got, tt.want)
			}
		})
	}
}

func TestCountCharsASCII(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  int64
	}{
		{"empty", "", 0},
		{"word", "hello", 5},
		{"spaces count", "a b\nc\n", 6},
		{"utf-8 multibyte", "héllo", 5},
		{"utf-8 with newline", "héllo\n", 6},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := countData([]byte(tt.input)).chars; got != tt.want {
				t.Errorf("countData(%q).chars = %d, want %d", tt.input, got, tt.want)
			}
		})
	}
}

func TestRunDefaults(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(nil, strings.NewReader("hello world\n"), &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run() code = %d, want 0 (stderr: %q)", code, stderr.String())
	}
	if got, want := stdout.String(), "1 2 12\n"; got != want {
		t.Errorf("stdout = %q, want %q", got, want)
	}
}

func TestRunFlagSelection(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want string
	}{
		{"lines only", []string{"-l"}, "1\n"},
		{"words only", []string{"-w"}, "2\n"},
		{"bytes only", []string{"-c"}, "12\n"},
		{"chars only", []string{"-m"}, "12\n"},
		{"lines and words", []string{"-l", "-w"}, "1 2\n"},
		{"lines bytes chars", []string{"-l", "-c", "-m"}, "1 12 12\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tt.args, strings.NewReader("hello world\n"), &stdout, &stderr)
			if code != 0 {
				t.Fatalf("run(%v) code = %d, want 0 (stderr: %q)", tt.args, code, stderr.String())
			}
			if got := stdout.String(); got != tt.want {
				t.Errorf("run(%v) stdout = %q, want %q", tt.args, got, tt.want)
			}
		})
	}
}

func TestRunFileArg(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "input.txt")
	if err := os.WriteFile(path, []byte("a b\nc\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	code := run([]string{path}, strings.NewReader(""), &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run() code = %d, want 0 (stderr: %q)", code, stderr.String())
	}
	if got, want := stdout.String(), "2 3 6 "+path+"\n"; got != want {
		t.Errorf("stdout = %q, want %q", got, want)
	}
}

func TestRunInvalidFlag(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"-x"}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run([\"-x\"]) code = 0, want non-zero")
	}
	if stdout.Len() != 0 {
		t.Errorf("stdout = %q, want empty", stdout.String())
	}
	if stderr.Len() == 0 {
		t.Error("stderr is empty, want an error message")
	}
}

func TestRunTooManyArgs(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"a.txt", "b.txt"}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run with two file arguments code = 0, want non-zero")
	}
	if stderr.Len() == 0 {
		t.Error("stderr is empty, want an error message")
	}
}

func TestRunFileNotFound(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{filepath.Join(t.TempDir(), "does-not-exist.txt")}, strings.NewReader(""), &stdout, &stderr)
	if code == 0 {
		t.Fatal("run on a missing file code = 0, want non-zero")
	}
	if stdout.Len() != 0 {
		t.Errorf("stdout = %q, want empty", stdout.String())
	}
	if !strings.Contains(stderr.String(), "does-not-exist.txt") {
		t.Errorf("stderr = %q, want it to name the missing file", stderr.String())
	}
}

func TestRunEmptyFileSucceeds(t *testing.T) {
	path := filepath.Join(t.TempDir(), "empty.txt")
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	code := run([]string{path}, strings.NewReader(""), &stdout, &stderr)
	if code != 0 {
		t.Fatalf("run on an empty file code = %d, want 0 (stderr: %q)", code, stderr.String())
	}
	if got, want := stdout.String(), "0 0 0 "+path+"\n"; got != want {
		t.Errorf("stdout = %q, want %q", got, want)
	}
}

func TestRunReadError(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run(nil, errReader{}, &stdout, &stderr)
	if code == 0 {
		t.Fatal("run with a failing reader code = 0, want non-zero")
	}
	if stdout.Len() != 0 {
		t.Errorf("stdout = %q, want empty", stdout.String())
	}
	if stderr.Len() == 0 {
		t.Error("stderr is empty, want an error message")
	}
}

func TestRunWriteError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "input.txt")
	if err := os.WriteFile(path, []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var stderr bytes.Buffer
	code := run([]string{path}, strings.NewReader(""), errWriter{}, &stderr)
	if code == 0 {
		t.Fatal("run with a failing writer code = 0, want non-zero")
	}
	if stderr.Len() == 0 {
		t.Error("stderr is empty, want an error message")
	}
}

// errWriter always fails, to exercise output-error handling.
type errWriter struct{}

func (errWriter) Write([]byte) (int, error) { return 0, errors.New("write failure") }
