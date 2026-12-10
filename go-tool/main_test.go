package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCountLines(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  int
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
		want  int
	}{
		{"empty", "", 0},
		{"only whitespace", "\n\n", 0},
		{"one word", "hello\n", 1},
		{"two words", "hello world\n", 2},
		{"repeated separators", "one  two\tthree\n", 3},
		{"across lines", "a b\nc d\n", 4},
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
		want  int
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
		want  int
	}{
		{"empty", "", 0},
		{"word", "hello", 5},
		{"spaces count", "a b\nc\n", 6},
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
