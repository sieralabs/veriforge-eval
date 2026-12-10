#!/usr/bin/env python3
"""wordfreq - compute word frequencies for a text file and print JSON.

Usage:
    wordfreq input.txt [--output out.json] [--top N] [--min-length N]

Words are runs of letters/digits; punctuation and whitespace separate them.
Output is a JSON object mapping each lowercased word to its count, ordered
by count descending. `--output -` (the default) prints to stdout.
"""

import argparse
import json
import os
import re
import stat
import sys
import tempfile

WORD_RE = re.compile(r"[A-Za-z0-9]+")
LOWER_TABLE = str.maketrans(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"
)


def tokenize(text):
    """Return the lowercased words found in *text*, in order."""
    return [w.translate(LOWER_TABLE) for w in WORD_RE.findall(text)]


def count_words(text, min_length=0):
    """Count word occurrences, skipping words shorter than *min_length*."""
    counts = {}
    for word in tokenize(text):
        if len(word) < min_length:
            continue
        counts[word] = counts.get(word, 0) + 1
    return counts


def rank_words(counts, top=None):
    """Return (word, count) pairs sorted by count desc, then word asc."""
    items = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    if top is not None:
        items = items[:top]
    return items


def build_report(counts, top=None):
    return dict(rank_words(counts, top))


def write_report(path, payload):
    """Write *payload* to *path* atomically.

    The destination is resolved through symlinks so writing through a
    link updates its target, and the report is staged in a sibling
    temporary file that keeps the existing destination's permissions
    before being moved into place. A failed or interrupted write
    therefore cannot destroy the current report. Non-regular
    destinations (directories, FIFOs, devices) are refused.
    """
    if not os.path.basename(path):
        # A trailing separator requires the path to name a directory,
        # which this tool refuses to write to.
        raise OSError(f"output path must name a file: {path}")
    try:
        os.stat(path)
    except FileNotFoundError:
        pass  # New destination; staging still needs the parent to exist.
    # Other OSError from the native lookup (e.g. ENOTDIR for paths like
    # "report.json/." or a symlink target naming a file as a directory)
    # propagate and are reported as an invalid output path.
    target = os.path.realpath(path)
    if os.path.exists(target) and not stat.S_ISREG(os.stat(target).st_mode):
        raise OSError(f"refusing to replace non-regular file: {path}")
    directory = os.path.dirname(target)
    fd, tmp_path = tempfile.mkstemp(
        dir=directory, prefix=".wordfreq-", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
        try:
            os.chmod(tmp_path, stat.S_IMODE(os.stat(target).st_mode))
        except FileNotFoundError:
            pass
        os.replace(tmp_path, target)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="wordfreq",
        description="Print word frequencies for a text file as JSON.",
    )
    parser.add_argument("input", help="input text file")
    parser.add_argument(
        "--output",
        default="-",
        help="output file (default: - for stdout)",
    )
    parser.add_argument(
        "--top",
        type=int,
        default=None,
        help="keep only the N most frequent words",
    )
    parser.add_argument(
        "--min-length",
        type=int,
        default=0,
        help="skip words shorter than N characters",
    )
    args = parser.parse_args(argv)

    try:
        with open(args.input, encoding="utf-8") as f:
            text = f.read()
    except OSError as exc:
        print(f"wordfreq: cannot read {args.input}: {exc}", file=sys.stderr)
        return 1

    counts = count_words(text, args.min_length)
    payload = json.dumps(build_report(counts, args.top), indent=2) + "\n"

    if args.output == "-":
        try:
            sys.stdout.write(payload)
            sys.stdout.flush()
        except OSError as exc:
            # Best-effort diagnostic: if stderr fails too, a shutdown
            # flush must not override the exit status, so sink both streams.
            try:
                print(
                    f"wordfreq: cannot write to stdout: {exc}",
                    file=sys.stderr,
                )
                sys.stderr.flush()
            except OSError:
                sys.stderr = open(os.devnull, "w")
            sys.stdout = open(os.devnull, "w")
            return 1
    else:
        try:
            write_report(args.output, payload)
        except OSError as exc:
            print(
                f"wordfreq: cannot write {args.output}: {exc}", file=sys.stderr
            )
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
