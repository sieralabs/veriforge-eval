"""jsonfmt: a small JSON pretty-printer and validator.

Reads JSON from a file (or stdin when no file is given), validates it by
parsing, and prints the document back out pretty-printed. The output can
also be written to a file with ``--output``.

Exit codes:
    0  the input was valid JSON and was formatted
    1  the input was not valid JSON
    2  the input file could not be read

Usage:
    python3 -m jsonfmt [--indent N] [--sort-keys] [--output PATH] [file]
"""

import argparse
import json
import sys


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        prog="jsonfmt",
        description="Validate and pretty-print JSON.",
    )
    parser.add_argument(
        "file",
        nargs="?",
        help="input JSON file (reads stdin when omitted)",
    )
    parser.add_argument(
        "--indent",
        type=int,
        default=2,
        help="number of spaces per indentation level (default: 2)",
    )
    parser.add_argument(
        "--sort-keys",
        action="store_true",
        help="sort object keys in the output",
    )
    parser.add_argument(
        "--output",
        help="write the formatted JSON to this file instead of stdout",
    )
    return parser.parse_args(argv)


def read_input(path):
    """Return the raw text of the input file, or of stdin when path is None."""
    if path is None:
        return sys.stdin.read()
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read()
    except OSError as exc:
        print(
            "jsonfmt: cannot read '%s': %s" % (path, exc.strerror),
            file=sys.stderr,
        )
        raise SystemExit(2) from None


def format_json(data, indent=2, sort_keys=False):
    """Serialize parsed JSON data into the pretty-printed output text."""
    return json.dumps(data, indent=indent, sort_keys=sort_keys)


def main(argv=None):
    args = parse_args(argv)
    text = read_input(args.file)
    data = json.loads(text)
    pretty = format_json(data, indent=args.indent, sort_keys=args.sort_keys)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(pretty + "\n")
    else:
        sys.stdout.write(pretty + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
