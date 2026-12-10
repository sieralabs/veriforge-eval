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

    The report is staged in a sibling temporary file and moved into place,
    so a failed or interrupted write cannot destroy an existing report.
    """
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp_path = tempfile.mkstemp(
        dir=directory, prefix=".wordfreq-", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
        os.replace(tmp_path, path)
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
            # Swap in a sink so interpreter shutdown does not retry the flush.
            sys.stdout = open(os.devnull, "w")
            print(f"wordfreq: cannot write to stdout: {exc}", file=sys.stderr)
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
