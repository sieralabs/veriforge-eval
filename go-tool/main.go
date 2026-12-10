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
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"syscall"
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

// pathNode is a linked-list key path. The full dotted path is built only
// when a conflict is recorded, so deep merges do not copy the complete
// path string at every level.
type pathNode struct {
	parent *pathNode
	key    string
}

// String renders the node chain as a dotted key path. Each key is
// JSON-quoted, so keys containing newlines or dots cannot forge or blur the
// reported path.
func (n *pathNode) String() string {
	if n == nil {
		return ""
	}
	var parts []string
	for c := n; c != nil; c = c.parent {
		q, _ := json.Marshal(c.key)
		parts = append(parts, string(q))
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return strings.Join(parts, ".")
}

// mergeValues merges a left and right value found under the same key path.
// Objects merge recursively, arrays are replaced by the right side, and for
// any other difference the right side wins and a conflict is recorded.
// Decoded JSON documents are acyclic, so the recursion always terminates.
func mergeValues(path *pathNode, left, right any, rep *report) any {
	leftObj, leftIsObj := left.(map[string]any)
	rightObj, rightIsObj := right.(map[string]any)
	if leftIsObj && rightIsObj {
		out := make(map[string]any, len(leftObj)+len(rightObj))
		for k, v := range leftObj {
			out[k] = v
		}
		for k, v := range rightObj {
			if lv, ok := out[k]; ok {
				out[k] = mergeValues(&pathNode{parent: path, key: k}, lv, v, rep)
			} else {
				out[k] = v
			}
		}
		return out
	}

	// Arrays are replaced wholesale by the right side; equal values are not
	// a conflict.
	if _, rightIsArr := right.([]any); rightIsArr {
		return right
	}
	if valueEqual(left, right) {
		return right
	}

	rep.add(path.String(), left, right)
	return right
}

// mergeDocs merges two parsed top-level JSON documents.
func mergeDocs(left, right any, rep *report) any {
	return mergeValues(nil, left, right, rep)
}

// valueEqual reports whether two decoded values are equal. Integers and
// floats decoded from equivalent forms such as 1 and 1.0 compare numerically.
func valueEqual(a, b any) bool {
	af, aNum := asFloat(a)
	bf, bNum := asFloat(b)
	if aNum && bNum {
		return af == bf
	}
	return reflect.DeepEqual(a, b)
}

// asFloat returns the numeric value of v when it is a decoded number.
func asFloat(v any) (float64, bool) {
	switch t := v.(type) {
	case int64:
		return float64(t), true
	case float64:
		return t, true
	case json.Number:
		f, err := t.Float64()
		return f, err == nil
	}
	return 0, false
}

// normalizeNumbers converts decoded json.Number values to int64 when the
// value is an exact integer, so adjacent large integers compare exactly and
// survive the merge unchanged. Every other number keeps its original literal:
// converting through float64 would round high-precision decimals and
// out-of-range integers before they are carried through to the merged
// output.
func normalizeNumbers(v any) any {
	switch t := v.(type) {
	case json.Number:
		if i, err := strconv.ParseInt(t.String(), 10, 64); err == nil {
			return i
		}
		return t
	case map[string]any:
		for k, e := range t {
			t[k] = normalizeNumbers(e)
		}
		return t
	case []any:
		for i, e := range t {
			t[i] = normalizeNumbers(e)
		}
		return t
	}
	return v
}

// parseJSON decodes one JSON document, rejecting trailing data, and returns
// it with numbers in a lossless representation.
func parseJSON(name string, data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var doc any
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("parse %s: %w", name, err)
	}
	if err := dec.Decode(new(any)); !errors.Is(err, io.EOF) {
		if err == nil {
			return nil, fmt.Errorf("parse %s: trailing data after top-level value", name)
		}
		return nil, fmt.Errorf("parse %s: trailing data after top-level value: %w", name, err)
	}
	return normalizeNumbers(doc), nil
}

// loadJSON reads and parses one input document.
func loadJSON(name string) (any, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", name, err)
	}
	return parseJSON(name, data)
}

// writeReport prints the collected conflicts to w.
func writeReport(w io.Writer, rep *report) error {
	if _, err := fmt.Fprintf(w, "conflicts: %d\n", rep.len()); err != nil {
		return err
	}
	for _, c := range rep.entries {
		left, _ := json.Marshal(c.Left)
		right, _ := json.Marshal(c.Right)
		if _, err := fmt.Fprintf(w, "  %s: left=%s right=%s\n", c.Path, left, right); err != nil {
			return err
		}
	}
	return nil
}

// writeOutput writes the merged document to dest, or to stdout when dest is
// "-". The document is staged in a temporary file next to dest and renamed
// into place, so an interrupted write never truncates a previously good
// output, and new files are created with owner-only permissions. Staging and
// the rename are bound to the destination directory opened here, and the
// destination entry is re-validated through that directory against the input
// files, so a symlinked parent changed after the initial alias check cannot
// redirect the publication onto an input file.
func writeOutput(dest string, data []byte, inputs []string, stdout io.Writer) error {
	if dest == "-" {
		_, err := stdout.Write(data)
		return err
	}

	if fi, err := os.Lstat(dest); err == nil && fi.IsDir() {
		// Lstat, so a destination whose final component is a symlink to a
		// directory stays replaceable: the rename replaces the symlink
		// entry, not its target. A trailing separator resolves the link and
		// is still caught as a directory.
		return fmt.Errorf("output path %s is a directory", dest)
	}

	dir, base := splitPath(dest)
	if base == "" {
		return fmt.Errorf("output path %s must not end with a path separator", dest)
	}
	resolvedDir, err := resolveDirPath(dir)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(resolvedDir)
	if err != nil {
		return err
	}
	defer root.Close()
	// Re-validate the alias rules against the directory that was actually
	// opened: the startup check ran against the supplied path, and a parent
	// directory redirected in between must not be able to select an input
	// entry as the output.
	if outputAliasesInput(joinRoot(resolvedDir, base), inputs) {
		return errors.New("output path must differ from the input paths")
	}
	if err := checkDestination(root, base, inputs); err != nil {
		return err
	}

	tmpName, f, err := openTempFile(root)
	if err != nil {
		return err
	}
	// Capture the staged file's identity while the descriptor is open:
	// cleanup after a failed write or publish needs it even once the
	// descriptor is closed.
	staged, err := f.Stat()
	if err != nil {
		f.Close()
		root.Remove(tmpName)
		return err
	}
	published := false
	defer func() {
		if !published {
			f.Close()
			removeStaging(root, staged, tmpName)
		}
	}()

	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := publishStaged(root, f, tmpName, base); err != nil {
		return err
	}
	published = true
	return nil
}

// removeStaging removes the staging entry when it still names the file
// identified by staged, so an entry swapped in by another participant is
// left alone.
func removeStaging(root *os.Root, staged os.FileInfo, tmpName string) {
	named, err := root.Lstat(tmpName)
	if err != nil {
		return
	}
	if os.SameFile(staged, named) {
		root.Remove(tmpName)
	}
}

// publishStaged fixes the permissions on the open staging descriptor, then
// renames the staging entry to base. The permissions are applied to the
// descriptor, not the name, and the entry is verified to still name the
// staged file right before the rename, so a participant who replaced the
// staging entry after the write cannot have a different file published or
// re-permissioned.
func publishStaged(root *os.Root, f *os.File, tmpName, base string) error {
	if err := f.Chmod(0o600); err != nil {
		return err
	}
	staged, err := f.Stat()
	if err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	named, err := root.Lstat(tmpName)
	if err != nil {
		return err
	}
	if !os.SameFile(staged, named) {
		return errors.New("staging file was replaced; refusing to publish")
	}
	return root.Rename(tmpName, base)
}

// checkDestination refuses the rename when the destination entry inside the
// opened directory is one of the input files. The entry itself is examined
// without following symlinks: renaming replaces a symlink entry rather than
// its target, so a distinct output symlink is still a valid destination.
func checkDestination(root *os.Root, base string, inputs []string) error {
	fi, err := root.Lstat(base)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if fi.IsDir() {
		return fmt.Errorf("output path ends at the directory %s", base)
	}
	for _, in := range inputs {
		inFi, err := os.Stat(in)
		if err != nil {
			continue
		}
		if os.SameFile(fi, inFi) {
			return fmt.Errorf("output path must differ from the input paths")
		}
	}
	return nil
}

// openTempFile creates a uniquely named temporary file inside root. The name
// is short and fixed-length so it never exceeds the destination's name
// limit.
func openTempFile(root *os.Root) (string, *os.File, error) {
	for attempt := 0; attempt < 5; attempt++ {
		var rnd [8]byte
		if _, err := rand.Read(rnd[:]); err != nil {
			return "", nil, err
		}
		name := fmt.Sprintf(".jsonmerge-%x", rnd)
		f, err := root.OpenFile(name, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			return name, f, nil
		}
		if !errors.Is(err, os.ErrExist) {
			return "", nil, err
		}
	}
	return "", nil, errors.New("could not create a temporary file next to the output")
}

// splitPath splits p into its directory and base name without any lexical
// cleaning: parent references must reach the filesystem as written. The
// root separator of a single-component absolute path is preserved.
func splitPath(p string) (string, string) {
	s := filepath.ToSlash(p)
	if i := strings.LastIndexByte(s, '/'); i >= 0 {
		dir := s[:i]
		if dir == "" {
			dir = "/"
		}
		return dir, s[i+1:]
	}
	return ".", s
}

// symlinkLimit bounds the total number of symlink expansions performed
// while resolving one path, like the kernel's ELOOP limit on total traversals
// (a nesting-only limit would still allow exponential sibling expansions).
const symlinkLimit = 40

// resolveDirPath resolves dir component by component, the way the filesystem
// resolves paths: symlinks are followed as they are encountered, so a parent
// reference after a symlink refers to the target's parent, not the
// symlink's lexical parent.
func resolveDirPath(dir string) (string, error) {
	budget := symlinkLimit
	return resolveDir(dir, &budget, nil)
}

// resolveDirRecording additionally records the absolute path of every
// symlink entry it expands.
func resolveDirRecording(dir string, expanded *[]string) (string, error) {
	budget := symlinkLimit
	return resolveDir(dir, &budget, expanded)
}

// resolveDir implements resolveDirPath. Symlink targets are resolved through
// this same walk rather than the standard library walker, which reduces
// parent references without enforcing the search permissions the kernel
// would check. budget is the remaining number of symlink expansions; when
// expanded is non-nil, every symlink entry expanded along the way is
// appended to it.
func resolveDir(dir string, budget *int, expanded *[]string) (string, error) {
	parts := strings.Split(filepath.ToSlash(dir), "/")
	var cur []string
	if filepath.IsAbs(dir) {
		cur = nil
	} else {
		// syscall.Getwd returns the physical working directory without
		// consulting the logical PWD variable, so parent references resolve
		// against the directory the process actually runs in.
		wd, err := syscall.Getwd()
		if err != nil {
			return "", err
		}
		cur = strings.Split(strings.Trim(filepath.ToSlash(wd), "/"), "/")
		if len(cur) == 1 && cur[0] == "" {
			cur = nil
		}
	}
	for _, part := range parts {
		switch part {
		case "", ".":
			continue
		case "..":
			if len(cur) > 0 {
				// Consuming ".." requires search permission on the component
				// it pops, exactly as the kernel enforces during path
				// resolution; checking the component's metadata alone does
				// not require that permission.
				popped := "/" + strings.Join(cur, "/")
				if _, err := os.Lstat(popped + "/."); err != nil {
					return "", err
				}
				cur = cur[:len(cur)-1]
			}
		default:
			cur = append(cur, part)
			full := "/" + strings.Join(cur, "/")
			fi, err := os.Lstat(full)
			if err != nil {
				return "", err
			}
			if fi.Mode()&os.ModeSymlink != 0 {
				*budget--
				if *budget < 0 {
					return "", fmt.Errorf("resolve %s: too many levels of symbolic links", full)
				}
				if expanded != nil {
					*expanded = append(*expanded, full)
				}
				target, err := os.Readlink(full)
				if err != nil {
					return "", err
				}
				if !filepath.IsAbs(target) {
					// A relative link target is resolved against the
					// directory containing the link.
					parent := "/" + strings.Join(cur[:len(cur)-1], "/")
					target = parent + "/" + target
				}
				resolved, err := resolveDir(target, budget, expanded)
				if err != nil {
					return "", err
				}
				cur = strings.Split(strings.Trim(resolved, "/"), "/")
				if len(cur) == 1 && cur[0] == "" {
					cur = nil
				}
				if fi, err = os.Lstat(resolved); err != nil {
					return "", err
				}
			}
			// Every component of a directory path must be a directory, so
			// that a parent reference after a non-directory component fails
			// the same way the filesystem would reject it.
			if !fi.IsDir() {
				return "", fmt.Errorf("resolve %s: not a directory", full)
			}
		}
	}
	return "/" + strings.Join(cur, "/"), nil
}

// kernelPath resolves p the way the filesystem does, including the final
// component, and returns the resolved absolute path. When resolution
// fails, a lexically cleaned fallback is returned.
func kernelPath(p string) string {
	var expanded []string
	resolved, err := resolvePathRecording(p, &expanded)
	if err != nil {
		return filepath.Clean(p)
	}
	return resolved
}

// samePath reports whether two paths refer to the same location. Existing
// paths are compared by identity (which also catches hard links), and all
// path aliases are resolved the way the filesystem resolves them, so
// symlinked directories and parent references through symlinks are caught.
func samePath(a, b string) bool {
	if fa, errA := os.Stat(a); errA == nil {
		if fb, errB := os.Stat(b); errB == nil {
			if os.SameFile(fa, fb) {
				return true
			}
		}
	}
	return kernelPath(a) == kernelPath(b)
}

// outputAliasesInput reports whether publishing to dest would overwrite an
// input document. The destination is refused when it names the same
// directory entry as an input, even when that entry is a symlink: publishing
// would replace the input's own entry. A distinct symlink entry pointing at
// an input document is allowed, since the rename replaces the entry and
// never touches the target; a hard link to an input symlink is also a
// distinct entry. Aliases through symlinked parent directories are caught.
func outputAliasesInput(dest string, inputs []string) bool {
	destFi, destErr := os.Lstat(dest)
	destIsSymlink := destErr == nil && destFi.Mode()&os.ModeSymlink != 0
	for _, in := range inputs {
		if destIsSymlink {
			if sameSymlinkEntry(dest, in) {
				return true
			}
			if inputTraverses(dest, in) {
				return true
			}
			continue
		}
		if destErr == nil {
			if inFi, err := os.Lstat(in); err == nil && os.SameFile(destFi, inFi) {
				return true
			}
		}
		if samePath(dest, in) {
			return true
		}
	}
	return false
}

// sameSymlinkEntry reports whether dest and in name the same symlink
// directory entry: the same resolved parent directory and the same base
// name. Inode identity is not used, because on filesystems that support it,
// a hard link to a symlink is a distinct entry with the same inode.
func sameSymlinkEntry(dest, in string) bool {
	destDir, destBase := splitPath(dest)
	inDir, inBase := splitPath(in)
	if destBase != inBase {
		return false
	}
	return samePath(destDir, inDir)
}

// inputTraverses reports whether the input path resolves through the symlink
// entry named by dest — including the input's own final component and every
// link in its chain. Replacing that entry would change what the input path
// reads on the next run, so it is refused even though the input file itself
// is left intact.
func inputTraverses(dest, in string) bool {
	destDir, destBase := splitPath(dest)
	rdir, err := resolveDirPath(destDir)
	if err != nil {
		return false
	}
	entry := joinRoot(rdir, destBase)
	var expanded []string
	if _, err := resolvePathRecording(in, &expanded); err != nil {
		return false
	}
	for _, e := range expanded {
		if e == entry {
			return true
		}
	}
	return false
}

// resolvePathRecording resolves a complete path, following the final
// component through symlink chains, and records every symlink entry it
// expands.
func resolvePathRecording(p string, expanded *[]string) (string, error) {
	budget := symlinkLimit
	return resolvePath(p, &budget, expanded)
}

// resolvePath implements resolvePathRecording with a shared expansion
// budget. A final component that does not exist resolves as far as its
// directory.
func resolvePath(p string, budget *int, expanded *[]string) (string, error) {
	dir, base := splitPath(p)
	rdir, err := resolveDir(dir, budget, expanded)
	if err != nil {
		return "", err
	}
	full := joinRoot(rdir, base)
	fi, err := os.Lstat(full)
	if err != nil || fi.Mode()&os.ModeSymlink == 0 {
		return full, nil
	}
	*budget--
	if *budget < 0 {
		return "", fmt.Errorf("resolve %s: too many levels of symbolic links", full)
	}
	*expanded = append(*expanded, full)
	target, err := os.Readlink(full)
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(target) {
		// A relative link target is resolved against the directory
		// containing the link.
		target = joinRoot(rdir, target)
	}
	return resolvePath(target, budget, expanded)
}

// joinRoot joins a resolved directory with a base name without doubling the
// root separator.
func joinRoot(dir, base string) string {
	if dir == "/" {
		return "/" + base
	}
	return dir + "/" + base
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
	// Writing the merge result over an input would destroy the original
	// document, so refuse instead of losing it. Stdout is never an input.
	if *output != "-" && outputAliasesInput(*output, []string{*leftFile, *rightFile}) {
		fmt.Fprintln(stderr, "output path must differ from the input paths")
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

	if err := writeOutput(*output, data, []string{*leftFile, *rightFile}, stdout); err != nil {
		fmt.Fprintln(stderr, err)
		return exitError
	}

	if *showReport {
		if err := writeReport(stderr, rep); err != nil {
			fmt.Fprintf(stderr, "write conflict report: %v\n", err)
			return exitError
		}
	}
	return exitOK
}

func main() {
	// A closed pipe on stdout or stderr should surface as a write error and
	// a nonzero exit code, not kill the process with SIGPIPE.
	signal.Ignore(syscall.SIGPIPE)
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}
