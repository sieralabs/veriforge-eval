package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// runCLI runs the tool in-process against two JSON documents and returns the
// exit code, merged output (from --output -), and stderr.
func runCLI(t *testing.T, left, right string, extra ...string) (int, string, string) {
	t.Helper()
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(leftPath, []byte(left), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(right), 0o644); err != nil {
		t.Fatal(err)
	}
	args := append([]string{"--left", leftPath, "--right", rightPath, "--output", "-"}, extra...)
	var out, errOut strings.Builder
	code := run(args, &out, &errOut)
	return code, out.String(), errOut.String()
}

func TestDisjointKeysMerge(t *testing.T) {
	code, out, _ := runCLI(t, `{"a": 1, "b": 2}`, `{"c": 3}`)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	want := `{"a":1,"b":2,"c":3}`
	if strings.TrimSpace(out) != want {
		t.Errorf("merged = %s, want %s", strings.TrimSpace(out), want)
	}
}

func TestRightSideWinsOnScalarConflict(t *testing.T) {
	code, out, stderr := runCLI(t, `{"a": 1, "b": 2}`, `{"a": 9}`, "--report")
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	if !strings.Contains(strings.TrimSpace(out), `"a":9`) {
		t.Errorf("merged = %s, want right value 9 for key a", out)
	}
	if !strings.Contains(stderr, `"a": left=1 right=9`) {
		t.Errorf("report missing conflict entry, got: %s", stderr)
	}
}

func TestEqualScalarsNoConflict(t *testing.T) {
	_, _, stderr := runCLI(t, `{"a": 1}`, `{"a": 1}`, "--report")
	if !strings.Contains(stderr, "conflicts: 0") {
		t.Errorf("expected 0 conflicts, got: %s", stderr)
	}
}

func TestArraysReplacedWholesale(t *testing.T) {
	code, out, stderr := runCLI(t, `{"items": [1, 2, 3], "keep": true}`, `{"items": [9]}`, "--report")
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	merged := strings.TrimSpace(out)
	if !strings.Contains(merged, `"items":[9]`) {
		t.Errorf("merged = %s, want right array [9]", merged)
	}
	if !strings.Contains(merged, `"keep":true`) {
		t.Errorf("merged = %s, want unrelated key keep preserved", merged)
	}
	if !strings.Contains(stderr, "conflicts: 0") {
		t.Errorf("array replacement must not be a conflict, got: %s", stderr)
	}
}

func TestNestedObjectMergesBothSides(t *testing.T) {
	code, out, _ := runCLI(t, `{"srv": {"port": 80}}`, `{"srv": {"tls": true}}`)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	merged := strings.TrimSpace(out)
	if !strings.Contains(merged, `"srv":{"port":80,"tls":true}`) {
		t.Errorf("merged = %s, want both keys under srv", merged)
	}
}

func TestDeepMergeKeepsLeftOnlyNestedKeys(t *testing.T) {
	code, out, stderr := runCLI(t, `{"a": {"x": 1, "y": 2}}`, `{"a": {"y": 3}}`, "--report")
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	if want := `{"a":{"x":1,"y":3}}`; strings.TrimSpace(out) != want {
		t.Errorf("merged = %s, want %s", strings.TrimSpace(out), want)
	}
	if !strings.Contains(stderr, `"a"."y": left=2 right=3`) {
		t.Errorf("report missing nested conflict entry, got: %s", stderr)
	}
}

func TestNonASCIIKeysPreserved(t *testing.T) {
	code, out, stderr := runCLI(t, `{"caf\u00e9": 1, "r\u00e9sum\u00e9": true}`, `{"caf\u00e9": 2}`, "--report")
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	merged := strings.TrimSpace(out)
	if !strings.Contains(merged, `"café":2`) {
		t.Errorf("merged = %s, want key café preserved", merged)
	}
	if !strings.Contains(merged, `"résumé":true`) {
		t.Errorf("merged = %s, want key résumé preserved", merged)
	}
	if !strings.Contains(stderr, `"café": left=1 right=2`) {
		t.Errorf("report missing conflict on key café, got: %s", stderr)
	}
}

func TestLargeIntegerPrecisionPreserved(t *testing.T) {
	code, out, _ := runCLI(t, `{"id": 9007199254740993}`, `{"other": 1}`)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	if !strings.Contains(strings.TrimSpace(out), `"id":9007199254740993`) {
		t.Errorf("merged = %s, want id 9007199254740993 preserved exactly", out)
	}
}

func TestNumericFormsCompareEqual(t *testing.T) {
	_, _, stderr := runCLI(t, `{"n": 1}`, `{"n": 1.0}`, "--report")
	if !strings.Contains(stderr, "conflicts: 0") {
		t.Errorf("1 and 1.0 must not conflict, got: %s", stderr)
	}
}

func TestTrailingDataRejected(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	badPath := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(badPath, []byte(`{"a": 1} trailing`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", badPath, "--output", "-"}, &out, &errOut)
	if code != exitError {
		t.Errorf("exit code = %d, want %d", code, exitError)
	}
	if !strings.Contains(errOut.String(), "trailing data") {
		t.Errorf("stderr missing trailing data error, got: %s", errOut.String())
	}
}

func TestOutputSameAsInputRefused(t *testing.T) {
	dir := t.TempDir()
	docPath := filepath.Join(dir, "doc.json")
	otherPath := filepath.Join(dir, "other.json")
	if err := os.WriteFile(docPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(docPath)
	if err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", docPath, "--right", otherPath, "--output", docPath}, &out, &errOut)
	if code != exitUsage {
		t.Errorf("exit code = %d, want %d", code, exitUsage)
	}
	after, err := os.ReadFile(docPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Errorf("input file was modified: before=%s after=%s", before, after)
	}
}

func TestDeepConflictPathRecorded(t *testing.T) {
	// Left and right objects nested 20 levels deep; only the leaf differs.
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(leftPath, []byte(`{"a":`+strings.Repeat(`{"lvl":`, 20)+`1`+strings.Repeat(`}`, 20)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"a":`+strings.Repeat(`{"lvl":`, 20)+`2`+strings.Repeat(`}`, 20)+`}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", "-", "--report"}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	wantPath := `"a"` + strings.Repeat(`."lvl"`, 20)
	if !strings.Contains(errOut.String(), wantPath+`: left=1 right=2`) {
		t.Errorf("report missing deep conflict path %s, got: %s", wantPath, errOut.String())
	}
}

func TestSymlinkedOutputRefused(t *testing.T) {
	dir := t.TempDir()
	realDir := filepath.Join(dir, "real")
	if err := os.Mkdir(realDir, 0o755); err != nil {
		t.Fatal(err)
	}
	docPath := filepath.Join(realDir, "doc.json")
	otherPath := filepath.Join(dir, "other.json")
	if err := os.WriteFile(docPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	linkDir := filepath.Join(dir, "link")
	if err := os.Symlink(realDir, linkDir); err != nil {
		t.Fatal(err)
	}

	// The output path is an alias of the input path through a symlinked
	// directory and must be refused.
	var out, errOut strings.Builder
	code := run([]string{"--left", docPath, "--right", otherPath, "--output", filepath.Join(linkDir, "doc.json")}, &out, &errOut)
	if code != exitUsage {
		t.Errorf("exit code = %d, want %d (symlinked alias of input)", code, exitUsage)
	}

	// The output path is a new file inside a symlinked directory; this is
	// allowed and must not be confused with the input.
	outPath := filepath.Join(linkDir, "merged.json")
	code = run([]string{"--left", docPath, "--right", otherPath, "--output", outPath}, &out, &errOut)
	if code != exitOK {
		t.Errorf("exit code = %d, want %d (new file in symlinked dir)", code, exitOK)
	}
	if data, err := os.ReadFile(outPath); err != nil {
		t.Fatal(err)
	} else if !strings.Contains(string(data), `"b":2`) {
		t.Errorf("merged file = %s, want right-side keys", string(data))
	}
}

func TestStdoutOutputWithDashNamedInput(t *testing.T) {
	dir := t.TempDir()
	dashPath := filepath.Join(dir, "-")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(dashPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", dashPath, "--right", rightPath, "--output", "-"}, &out, &errOut)
	if code != exitOK {
		t.Errorf("exit code = %d, want %d (stdout output must skip the input check)", code, exitOK)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(out.String()) != want {
		t.Errorf("merged = %s, want %s", strings.TrimSpace(out.String()), want)
	}
}

// errWriter fails every write.
type errWriter struct{}

func (errWriter) Write([]byte) (int, error) { return 0, errors.New("write failed") }

func TestReportWriteErrorExitsOne(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"a": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", "-", "--report"}, &strings.Builder{}, errWriter{})
	if code != exitError {
		t.Errorf("exit code = %d, want %d when the report cannot be written", code, exitError)
	}
}

func TestOutputToDirectoryFails(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}

	// A directory with a trailing slash would previously be split so that
	// the base name matched a file inside it; both forms must be refused.
	for _, dest := range []string{dir, dir + string(os.PathSeparator)} {
		var out, errOut strings.Builder
		code := run([]string{"--left", leftPath, "--right", rightPath, "--output", dest}, &out, &errOut)
		if code != exitError {
			t.Errorf("output %s: exit code = %d, want %d", dest, code, exitError)
		}
	}
}

func TestDirectoryDestinationSpareSiblingNamedLikeBase(t *testing.T) {
	// Input file named like its parent directory; the directory used to be
	// split into (dir, base) so the rename overwrote the input.
	base := t.TempDir()
	outDir := filepath.Join(base, "out")
	if err := os.Mkdir(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	inPath := filepath.Join(outDir, "out")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(inPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(inPath)
	if err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", inPath, "--right", otherPath, "--output", outDir + string(os.PathSeparator)}, &out, &errOut)
	if code != exitError {
		t.Errorf("exit code = %d, want %d (directory destination)", code, exitError)
	}
	after, err := os.ReadFile(inPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Errorf("input file was overwritten: before=%s after=%s", before, after)
	}
}

func TestCheckDestinationRefusesInputEntry(t *testing.T) {
	dir := t.TempDir()
	inPath := filepath.Join(dir, "doc.json")
	if err := os.WriteFile(inPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	if err := checkDestination(root, "doc.json", []string{inPath}); err == nil {
		t.Error("expected refusal when the destination entry is an input file")
	}
	if err := checkDestination(root, "other.json", []string{inPath}); err != nil {
		t.Errorf("unexpected error for a distinct destination: %v", err)
	}
}

func TestLongOutputNameSucceeds(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	// A 250-byte base name is valid on common filesystems (NAME_MAX 255);
	// staging must not lengthen the name past the limit.
	long := strings.Repeat("m", 250) + ".json"
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", filepath.Join(dir, long)}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	if _, err := os.Stat(filepath.Join(dir, long)); err != nil {
		t.Errorf("output file missing: %v", err)
	}
}

func TestOutputSymlinkEntryReplaced(t *testing.T) {
	base := t.TempDir()
	workDir := filepath.Join(base, "work")
	if err := os.Mkdir(workDir, 0o755); err != nil {
		t.Fatal(err)
	}
	oldPath := filepath.Join(base, "old.json")
	leftPath := filepath.Join(base, "left.json")
	rightPath := filepath.Join(base, "right.json")
	for p, content := range map[string]string{
		oldPath:   `{"old": true}`,
		leftPath:  `{"a": 1}`,
		rightPath: `{"b": 2}`,
	} {
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	dest := filepath.Join(workDir, "result.json")
	if err := os.Symlink(oldPath, dest); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", dest}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d (distinct output symlink must be replaceable)", code, exitOK)
	}
	info, err := os.Lstat(dest)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode()&os.ModeSymlink != 0 {
		t.Error("destination symlink entry was not replaced by the merged document")
	}
	data, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(string(data)) != want {
		t.Errorf("merged file = %s, want %s", strings.TrimSpace(string(data)), want)
	}
	// The symlink target must be untouched.
	oldData, err := os.ReadFile(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(oldData)) != `{"old": true}` {
		t.Errorf("symlink target was modified: %s", oldData)
	}
}

func TestParentRefThroughSymlinkFollowsTarget(t *testing.T) {
	// dest = a/b/../out.json where b is a symlink to elsewhere: the ".."
	// refers to elsewhere's parent, not the lexical parent a.
	base := t.TempDir()
	dirA := filepath.Join(base, "a")
	elsewhere := filepath.Join(base, "elsewhere")
	if err := os.Mkdir(dirA, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(elsewhere, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(elsewhere, filepath.Join(dirA, "b")); err != nil {
		t.Fatal(err)
	}
	leftPath := filepath.Join(base, "left.json")
	rightPath := filepath.Join(base, "right.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}

	dest := dirA + "/b/../out.json"
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", dest}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	// The resolved destination is base/out.json (parent of elsewhere), not
	// a/out.json.
	if _, err := os.Stat(filepath.Join(base, "out.json")); err != nil {
		t.Errorf("merged output missing at the resolved destination: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(dirA, "out.json")); err == nil {
		t.Error("merged output was published at the lexically cleaned path a/out.json")
	}
}

func TestSplitPath(t *testing.T) {
	cases := map[string][2]string{
		"/out.json":   {"/", "out.json"},
		"/a/b.json":   {"/a", "b.json"},
		"/a/b/c.json": {"/a/b", "c.json"},
		"a/b.json":    {"a", "b.json"},
		"out.json":    {".", "out.json"},
	}
	for in, want := range cases {
		dir, base := splitPath(in)
		if dir != want[0] || base != want[1] {
			t.Errorf("splitPath(%q) = (%q, %q), want (%q, %q)", in, dir, base, want[0], want[1])
		}
	}
}

func TestRootLevelPathResolvesToRoot(t *testing.T) {
	if got := kernelPath("/out.json"); got != "/out.json" {
		t.Errorf("kernelPath(\"/out.json\") = %s, want /out.json (single-component absolute path must keep the filesystem root)", got)
	}
}

func TestResolveDirPathUsesPhysicalWorkingDirectory(t *testing.T) {
	base := t.TempDir()
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	physical := filepath.Join(base, "physical")
	if err := os.Mkdir(physical, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "alink")
	if err := os.Symlink(physical, link); err != nil {
		t.Fatal(err)
	}

	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	defer os.Chdir(wd)
	if err := os.Chdir(physical); err != nil {
		t.Fatal(err)
	}
	// Simulate a shell exporting the logical directory through PWD.
	t.Setenv("PWD", link)

	resolved, err := resolveDirPath("..")
	if err != nil {
		t.Fatal(err)
	}
	if resolved != realBase {
		t.Errorf("resolveDirPath(\"..\") = %s, want %s (parent of the physical working directory)", resolved, realBase)
	}
}

func TestParentRefThroughFileComponentRejected(t *testing.T) {
	// A regular file in the path before ".." must fail like the filesystem
	// does, not publish past the file.
	base := t.TempDir()
	blocker := filepath.Join(base, "blocker")
	leftPath := filepath.Join(base, "left.json")
	rightPath := filepath.Join(base, "right.json")
	for p, content := range map[string]string{
		blocker:   `{"block": true}`,
		leftPath:  `{"a": 1}`,
		rightPath: `{"b": 2}`,
	} {
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", blocker + "/../out.json"}, &out, &errOut)
	if code != exitError {
		t.Errorf("exit code = %d, want %d (parent reference through a file)", code, exitError)
	}
	if _, err := os.Lstat(filepath.Join(base, "out.json")); err == nil {
		t.Error("output was published despite a non-directory component in the path")
	}
}

func TestOutputSymlinkToInputEntryReplaced(t *testing.T) {
	// A destination whose final component is a symlink pointing at an
	// input: the rename replaces the symlink entry, and the input document
	// survives untouched.
	base := t.TempDir()
	inPath := filepath.Join(base, "doc.json")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(inPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(base, "link.json")
	if err := os.Symlink(inPath, dest); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", inPath, "--right", otherPath, "--output", dest}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d (destination symlink entry is replaceable)", code, exitOK)
	}
	inData, err := os.ReadFile(inPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(inData)) != `{"a": 1}` {
		t.Errorf("input document was modified: %s", inData)
	}
	data, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(string(data)) != want {
		t.Errorf("merged file = %s, want %s", strings.TrimSpace(string(data)), want)
	}
}

func TestSymlinkTargetParentRefResolvesThroughWalk(t *testing.T) {
	// A parent reference inside a symlink target (s -> "sub/..") resolves
	// against the link's directory, and symlink targets are resolved through
	// the same permission-enforcing walk as the rest of the path.
	base := t.TempDir()
	sub := filepath.Join(base, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("sub/..", filepath.Join(base, "s")); err != nil {
		t.Fatal(err)
	}
	want, err := filepath.EvalSymlinks(base)
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := resolveDirPath(filepath.Join(base, "s"))
	if err != nil {
		t.Fatal(err)
	}
	if resolved != want {
		t.Errorf("resolveDirPath(s -> \"sub/..\") = %s, want %s", resolved, want)
	}
}

func TestSymlinkLoopRejected(t *testing.T) {
	dir := t.TempDir()
	if err := os.Symlink("b", filepath.Join(dir, "a")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a", filepath.Join(dir, "b")); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveDirPath(filepath.Join(dir, "a")); err == nil {
		t.Error("expected an error for a symlink loop")
	}
}

func TestSymlinkExpansionBudget(t *testing.T) {
	// s0 -> "." ; s(i) -> "s(i-1)/s(i-1)". A nesting-only limit would allow
	// ~2^30 sibling expansions for s30; the total-expansion budget must
	// reject it quickly, like the kernel's ELOOP accounting.
	dir := t.TempDir()
	if err := os.Symlink(".", filepath.Join(dir, "s0")); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 30; i++ {
		prev := fmt.Sprintf("s%d", i-1)
		if err := os.Symlink(prev+"/"+prev, filepath.Join(dir, fmt.Sprintf("s%d", i))); err != nil {
			t.Fatal(err)
		}
	}

	done := make(chan error, 1)
	go func() {
		_, err := resolveDirPath(filepath.Join(dir, "s30"))
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Error("expected an error once the symlink expansion budget is exhausted")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("resolution did not terminate within the budget")
	}
}

func TestOutputSymlinkSameEntryAsInputRefused(t *testing.T) {
	// --output naming the same symlink entry as --left must be refused,
	// even though the rename would only replace the entry.
	base := t.TempDir()
	target := filepath.Join(base, "doc.json")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(target, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	inLink := filepath.Join(base, "in-link.json")
	if err := os.Symlink(target, inLink); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", inLink, "--right", otherPath, "--output", inLink}, &out, &errOut)
	if code != exitUsage {
		t.Errorf("exit code = %d, want %d (destination is the input symlink entry)", code, exitUsage)
	}
	if fi, err := os.Lstat(inLink); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Error("input symlink entry was replaced despite the alias refusal")
	}
}

func TestStagingEntrySwapRefusesToPublish(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	tmpName, f, err := openTempFile(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte(`{"staged": true}`)); err != nil {
		t.Fatal(err)
	}

	// A second entry created inside the same root takes the staging name,
	// as a concurrent participant would.
	other, err := root.OpenFile("other", os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Write([]byte(`{"intruder": true}`)); err != nil {
		t.Fatal(err)
	}
	other.Close()
	if err := root.Rename("other", tmpName); err != nil {
		t.Fatal(err)
	}

	err = publishStaged(root, f, tmpName, "out.json")
	if err == nil {
		t.Fatal("expected refusal when the staging entry was replaced")
	}
	if _, statErr := root.Lstat("out.json"); statErr == nil {
		t.Error("output was published despite the staging entry swap")
	}
	// The staged descriptor's bytes are still only the staged document.
	data, err := os.ReadFile(filepath.Join(dir, tmpName))
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(data)) != `{"intruder": true}` {
		t.Errorf("unexpected content at the staging name: %s", data)
	}
}

func TestOutputHardLinkToInputSymlinkAllowed(t *testing.T) {
	// A hard link to an input symlink is a distinct directory entry with
	// the same inode: it must stay replaceable even though Lstat identity
	// matches.
	base := t.TempDir()
	target := filepath.Join(base, "doc.json")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(target, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	inLink := filepath.Join(base, "in-link.json")
	if err := os.Symlink(target, inLink); err != nil {
		t.Fatal(err)
	}
	outLink := filepath.Join(base, "out-link.json")
	if err := os.Link(inLink, outLink); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", inLink, "--right", otherPath, "--output", outLink}, &out, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d (hard link to an input symlink is a distinct entry)", code, exitOK)
	}
	if fi, err := os.Lstat(inLink); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Error("input symlink entry was modified")
	}
	data, err := os.ReadFile(outLink)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(string(data)) != want {
		t.Errorf("merged file = %s, want %s", strings.TrimSpace(string(data)), want)
	}
}

func TestOutOfRangeNumbersPreservedVerbatim(t *testing.T) {
	// Numbers that are not exact int64 values keep their original literal;
	// rounding before publication would violate the carry-through contract.
	code, out, _ := runCLI(t, `{"big": 99999999999999999999, "prec": 3.141592653589793238}`, `{"other": 1}`)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	merged := strings.TrimSpace(out)
	for _, want := range []string{
		`"big":99999999999999999999`,
		`"prec":3.141592653589793238`,
	} {
		if !strings.Contains(merged, want) {
			t.Errorf("merged = %s, want %s preserved verbatim", merged, want)
		}
	}
}

func TestRemoveStagingSkipsSwappedEntry(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()

	// A staging entry that was swapped for a different file is left alone.
	tmpName, f, err := openTempFile(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte(`{"staged": true}`)); err != nil {
		t.Fatal(err)
	}
	staged, err := f.Stat()
	if err != nil {
		t.Fatal(err)
	}
	other, err := root.OpenFile("other", os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Write([]byte(`{"intruder": true}`)); err != nil {
		t.Fatal(err)
	}
	other.Close()
	if err := root.Rename("other", tmpName); err != nil {
		t.Fatal(err)
	}
	removeStaging(root, staged, tmpName)
	if _, err := root.Lstat(tmpName); err != nil {
		t.Error("abort cleanup removed a staging entry that was swapped in by someone else")
	}

	// A staging entry that still names the staged file is removed.
	tmpName2, f2, err := openTempFile(root)
	if err != nil {
		t.Fatal(err)
	}
	staged2, err := f2.Stat()
	if err != nil {
		t.Fatal(err)
	}
	f2.Close()
	removeStaging(root, staged2, tmpName2)
	if _, err := root.Lstat(tmpName2); err == nil {
		t.Error("stale staging entry left behind")
	}
}

func TestInputThroughOutputSymlinkRefused(t *testing.T) {
	// The input path resolves through the output symlink entry: replacing
	// that entry would change what the input path reads on the next run.
	base := t.TempDir()
	dataDir := filepath.Join(base, "data")
	if err := os.Mkdir(dataDir, 0o755); err != nil {
		t.Fatal(err)
	}
	inPath := filepath.Join(dataDir, "doc.json")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(inPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	sym := filepath.Join(base, "sym")
	if err := os.Symlink(dataDir, sym); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", filepath.Join(sym, "doc.json"), "--right", otherPath, "--output", sym}, &out, &errOut)
	if code != exitUsage {
		t.Errorf("exit code = %d, want %d (input resolves through the output symlink)", code, exitUsage)
	}
	if fi, err := os.Lstat(sym); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Error("output symlink entry was replaced despite the input-path traversal")
	}
	inData, err := os.ReadFile(inPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(inData)) != `{"a": 1}` {
		t.Errorf("input document changed: %s", inData)
	}
}

func TestInputChainThroughOutputSymlinkRefused(t *testing.T) {
	// in.json -> out.json -> data.json: the input resolves through the
	// output symlink entry, including via the input's own final component.
	base := t.TempDir()
	dataPath := filepath.Join(base, "data.json")
	otherPath := filepath.Join(base, "other.json")
	if err := os.WriteFile(dataPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(otherPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	inLink := filepath.Join(base, "in.json")
	outLink := filepath.Join(base, "out.json")
	if err := os.Symlink(dataPath, outLink); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outLink, inLink); err != nil {
		t.Fatal(err)
	}

	var out, errOut strings.Builder
	code := run([]string{"--left", inLink, "--right", otherPath, "--output", outLink}, &out, &errOut)
	if code != exitUsage {
		t.Errorf("exit code = %d, want %d (input chain resolves through the output symlink)", code, exitUsage)
	}
	if fi, err := os.Lstat(outLink); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Error("output symlink entry was replaced despite the input chain")
	}
}

func TestWriteOutputRefusesInputSymlinkDirectly(t *testing.T) {
	// The publication path itself re-validates the alias rules against the
	// opened directory, so an aliased destination is refused even when the
	// caller bypasses the startup check.
	base := t.TempDir()
	dataPath := filepath.Join(base, "data.json")
	if err := os.WriteFile(dataPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	inLink := filepath.Join(base, "in-link.json")
	if err := os.Symlink(dataPath, inLink); err != nil {
		t.Fatal(err)
	}

	err := writeOutput(inLink, []byte(`{"merged": true}`), []string{inLink}, io.Discard)
	if err == nil {
		t.Error("expected refusal when the destination is an input symlink entry")
	}
	if fi, statErr := os.Lstat(inLink); statErr != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Error("input symlink entry was replaced by the direct publication call")
	}
}

func TestOutputReplacedAtomically(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	outPath := filepath.Join(dir, "merged.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outPath, []byte("stale contents"), 0o600); err != nil {
		t.Fatal(err)
	}
	var errOut strings.Builder
	if code := run([]string{"--left", leftPath, "--right", rightPath, "--output", outPath}, &strings.Builder{}, &errOut); code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	data, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(string(data)) != want {
		t.Errorf("merged file = %s, want %s", strings.TrimSpace(string(data)), want)
	}
	info, err := os.Stat(outPath)
	if err != nil {
		t.Fatal(err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("output file mode = %o, want 600", perm)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 3 {
		t.Errorf("temporary files left behind: %d entries, want 3", len(entries))
	}
}

func TestReportNotPrintedByDefault(t *testing.T) {
	_, _, stderr := runCLI(t, `{"a": 1}`, `{"a": 2}`)
	if strings.Contains(stderr, "conflict") {
		t.Errorf("report printed without --report, got: %s", stderr)
	}
}

func TestScalarTypeConflictReported(t *testing.T) {
	_, out, stderr := runCLI(t, `{"name": 1}`, `{"name": "prod"}`, "--report")
	if !strings.Contains(strings.TrimSpace(out), `"name":"prod"`) {
		t.Errorf("merged = %s, want right value prod for key name", out)
	}
	if !strings.Contains(stderr, `"name": left=1 right="prod"`) {
		t.Errorf("report missing type conflict entry, got: %s", stderr)
	}
}

func TestSeparateNestedObjectsBothKept(t *testing.T) {
	_, out, _ := runCLI(t, `{"a": {"x": 1}}`, `{"b": {"y": 2}}`)
	merged := strings.TrimSpace(out)
	for _, want := range []string{`"a":{"x":1}`, `"b":{"y":2}`} {
		if !strings.Contains(merged, want) {
			t.Errorf("merged = %s, want %s", merged, want)
		}
	}
}

func TestTypeMismatchRightWins(t *testing.T) {
	_, out, stderr := runCLI(t, `{"a": {"x": 1}}`, `{"a": 2}`, "--report")
	if !strings.Contains(strings.TrimSpace(out), `"a":2`) {
		t.Errorf("merged = %s, want scalar 2 for key a", out)
	}
	if !strings.Contains(stderr, `"a": left=`) {
		t.Errorf("report missing type mismatch entry, got: %s", stderr)
	}
}

func TestOutputToFile(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	rightPath := filepath.Join(dir, "right.json")
	outPath := filepath.Join(dir, "merged.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rightPath, []byte(`{"b": 2}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", rightPath, "--output", outPath}, &strings.Builder{}, &errOut)
	if code != exitOK {
		t.Fatalf("exit code = %d, want %d", code, exitOK)
	}
	data, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatalf("read merged output: %v", err)
	}
	if want := `{"a":1,"b":2}`; strings.TrimSpace(string(data)) != want {
		t.Errorf("merged file = %s, want %s", strings.TrimSpace(string(data)), want)
	}
}

func TestInvalidJSONExitsOne(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	badPath := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(badPath, []byte(`{"a": `), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", badPath, "--output", "-"}, &out, &errOut)
	if code != exitError {
		t.Errorf("exit code = %d, want %d", code, exitError)
	}
	if !strings.Contains(errOut.String(), "parse") {
		t.Errorf("stderr missing parse error, got: %s", errOut.String())
	}
}

func TestMissingFileExitsOne(t *testing.T) {
	dir := t.TempDir()
	leftPath := filepath.Join(dir, "left.json")
	if err := os.WriteFile(leftPath, []byte(`{"a": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	code := run([]string{"--left", leftPath, "--right", filepath.Join(dir, "nope.json"), "--output", "-"}, &out, &errOut)
	if code != exitError {
		t.Errorf("exit code = %d, want %d", code, exitError)
	}
}

func TestBadUsageExitsTwo(t *testing.T) {
	cases := [][]string{
		{"--left", "x.json"},                                      // missing --right and --output
		{"--left", "x", "--right", "y"},                           // missing --output
		{"--unknown", "x"},                                        // unknown flag
		{"--left", "x", "--right", "y", "--output", "-", "extra"}, // stray arg
	}
	for _, args := range cases {
		var out, errOut strings.Builder
		if code := run(args, &out, &errOut); code != exitUsage {
			t.Errorf("run(%q) exit code = %d, want %d", args, code, exitUsage)
		}
	}
}
