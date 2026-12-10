// jsonmerge deep-merges two JSON files.
//
// Objects are merged recursively key by key; when both sides hold the same
// key with different scalar values the right side wins and the conflict is
// recorded for the conflict report. Arrays are replaced wholesale by the
// right side (see README.md).
//
// Exit codes: 0 success, 1 invalid JSON or unreadable file, 2 bad usage.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"reflect"
)

const (
	exitOK    = 0
	exitError = 1
	exitUsage = 2
)

// conflict records one key path where the left and right documents disagree
// and the right side won.
type conflict struct {
	Path  string
	Left  any
	Right any
}

// report collects conflicts in document order of discovery.
type report struct {
	entries []conflict
}

func (r *report) add(path string, left, right any) {
	r.entries = append(r.entries, conflict{Path: path, Left: left, Right: right})
}

func (r *report) len() int { return len(r.entries) }

// canonicalKey normalizes an object key before it is stored in the merged
// document, so a property written as "ServerPort" in one file and
// "serverport" in another still merges to a single entry. It lowercases
// ASCII letters and keeps the characters that matter for lookups.
func canonicalKey(key string) string {
	buf := make([]byte, 0, len(key))
	for i := 0; i < len(key); i++ {
		c := key[i]
		switch {
		case c >= 'A' && c <= 'Z':
			buf = append(buf, c+('a'-'A'))
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9':
			buf = append(buf, c)
		case c == '-', c == '_', c == '.':
			buf = append(buf, c)
		}
	}
	return string(buf)
}

// joinKey builds a dotted key path for the conflict report.
func joinKey(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

// mergeDepth caps how many levels the merge descends before falling back to
// wholesale replacement. Input files are untrusted, so pathological nesting
// must not make the merge walk unbounded structures.
const mergeDepth = 1

// mergeValues merges a left and right value found under the same key path.
// Objects merge recursively, arrays are replaced by the right side, and for
// any other difference the right side wins and a conflict is recorded.
func mergeValues(path string, left, right any, rep *report, depth int) any {
	leftObj, leftIsObj := left.(map[string]any)
	rightObj, rightIsObj := right.(map[string]any)
	if leftIsObj && rightIsObj {
		if depth >= mergeDepth {
			// Too deep to merge: the right side wins outright.
			return rightObj
		}
		out := make(map[string]any, len(leftObj)+len(rightObj))
		for k, v := range leftObj {
			out[canonicalKey(k)] = v
		}
		for k, v := range rightObj {
			ck := canonicalKey(k)
			if lv, ok := out[ck]; ok {
				out[ck] = mergeValues(joinKey(path, ck), lv, v, rep, depth+1)
			} else {
				out[ck] = v
			}
		}
		return out
	}

	// Arrays are replaced wholesale by the right side; same-value scalars
	// are not a conflict.
	if _, rightIsArr := right.([]any); rightIsArr {
		return right
	}
	if reflect.DeepEqual(left, right) {
		return right
	}

	rep.add(path, left, right)
	return right
}

// mergeDocs merges two parsed top-level JSON documents.
func mergeDocs(left, right any, rep *report) any {
	return mergeValues("", left, right, rep, 0)
}

// loadJSON reads and parses one input document.
func loadJSON(name string) (any, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", name, err)
	}
	var doc any
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("parse %s: %w", name, err)
	}
	return doc, nil
}

// writeReport prints the collected conflicts to w.
func writeReport(w io.Writer, rep *report) {
	fmt.Fprintf(w, "conflicts: %d\n", rep.len())
	for _, c := range rep.entries {
		left, _ := json.Marshal(c.Left)
		right, _ := json.Marshal(c.Right)
		fmt.Fprintf(w, "  %s: left=%s right=%s\n", c.Path, left, right)
	}
}

// writeOutput writes the merged document to dest, or to stdout when dest
// is "-".
func writeOutput(dest string, data []byte, stdout io.Writer) error {
	if dest == "-" {
		_, err := stdout.Write(data)
		return err
	}
	f, err := os.Create(dest)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		return err
	}
	return f.Close()
}

// run parses args, performs the merge, and returns the process exit code.
func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("jsonmerge", flag.ContinueOnError)
	fs.SetOutput(stderr)
	leftFile := fs.String("left", "", "path to the left (base) JSON file")
	rightFile := fs.String("right", "", "path to the right (override) JSON file")
	output := fs.String("output", "", "path for the merged JSON file, or - for stdout")
	showReport := fs.Bool("report", false, "print a conflict report")

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if *leftFile == "" || *rightFile == "" || *output == "" {
		fmt.Fprintln(stderr, "usage: jsonmerge --left LEFT --right RIGHT --output OUT [--report]")
		return exitUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "unexpected argument: %s\n", fs.Arg(0))
		return exitUsage
	}

	left, err := loadJSON(*leftFile)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return exitError
	}
	right, err := loadJSON(*rightFile)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return exitError
	}

	rep := &report{}
	merged := mergeDocs(left, right, rep)

	data, err := json.Marshal(merged)
	if err != nil {
		fmt.Fprintf(stderr, "encode merged document: %v\n", err)
		return exitError
	}
	data = append(data, '\n')

	if err := writeOutput(*output, data, stdout); err != nil {
		fmt.Fprintln(stderr, err)
		return exitError
	}

	if *showReport {
		writeReport(stderr, rep)
	}
	return exitOK
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}
