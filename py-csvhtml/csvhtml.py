"""csvhtml: a small CSV-to-HTML table converter.

Reads a CSV file and writes a standalone HTML page containing the data as
a table: the first CSV row becomes the ``<thead>`` header row, the
remaining rows go into ``<tbody>``.

With ``--linkify``, cells that look like URLs are rendered as clickable
``<a>`` links. With ``--title``, the page gets a title. Without
``--output``, the page is written to stdout.

Exit codes:
    0  the CSV was converted successfully
    1  the input was not valid CSV
    2  a file error: the input could not be read or the output not written

Usage:
    python3 csvhtml.py --input data.csv [--output out.html] [--title T] [--linkify]
"""

import argparse
import contextlib
import csv
import html
import os
import re
import sys
import tempfile

# Only http(s) URLs are linkified: an explicit scheme allowlist so cells
# like "javascript:alert(1)" or "data:text/html,..." are never turned
# into links.
URL_RE = re.compile(r"^https?://\S+$", re.IGNORECASE)

DEFAULT_TITLE = "CSV table"

PAGE_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{title}</title>
<style>
body {{ font-family: system-ui, sans-serif; margin: 2rem; }}
table {{ border-collapse: collapse; }}
th, td {{ border: 1px solid #999; padding: 0.4rem 0.8rem; text-align: left; }}
thead {{ background: #eee; }}
</style>
</head>
<body>
<h1>{title}</h1>
{table}
</body>
</html>
"""


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        prog="csvhtml",
        description="Convert a CSV file to a standalone HTML table page.",
    )
    parser.add_argument(
        "--input",
        required=True,
        help="path to the input CSV file",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="path to write the HTML page to (defaults to stdout)",
    )
    parser.add_argument(
        "--title",
        default=DEFAULT_TITLE,
        help="title for the HTML page (default: %(default)s)",
    )
    parser.add_argument(
        "--linkify",
        action="store_true",
        help="render cells that look like URLs as clickable links",
    )
    return parser.parse_args(argv)


def set_field_size_limit():
    """Raise the csv field-size limit so large valid fields are accepted.

    The module default (131072 bytes) rejects perfectly valid quoted
    fields. sys.maxsize is the natural limit; on platforms where it
    overflows the C long, fall back to the largest portable value.
    """
    try:
        csv.field_size_limit(sys.maxsize)
    except OverflowError:
        csv.field_size_limit(2**31 - 1)


def read_rows(path):
    """Read the CSV file and return its rows as a list of lists."""
    set_field_size_limit()
    with open(path, newline="", encoding="utf-8") as handle:
        # strict=True rejects malformed input such as an unterminated
        # quoted field instead of silently accepting a partial row.
        return [row for row in csv.reader(handle, strict=True)]


def is_url(value):
    """Return True when the cell value is an http(s) URL."""
    return bool(URL_RE.match(value))


def render_cell(value, linkify):
    """Render one cell value as escaped HTML text."""
    escaped = html.escape(value, quote=True)
    if linkify and is_url(value):
        return '<a href="{}">{}</a>'.format(escaped, escaped)
    return escaped


def render_table(rows, linkify=False):
    """Render the CSV rows as a <table> with <thead> and <tbody>."""
    header, body = rows[0] if rows else [], rows[1:]
    cells = "".join(
        "<th>{}</th>".format(render_cell(c, linkify)) for c in header
    )
    out = ["<table>", "<thead><tr>{}</tr></thead>".format(cells), "<tbody>"]
    for row in body:
        cells = "".join(
            "<td>{}</td>".format(render_cell(c, linkify)) for c in row
        )
        out.append("<tr>{}</tr>".format(cells))
    out.append("</tbody>")
    out.append("</table>")
    return "\n".join(out)


def build_page(title, table_html):
    """Wrap the rendered table in a standalone HTML page."""
    return PAGE_TEMPLATE.format(
        title=html.escape(title, quote=True), table=table_html
    )


def write_stdout(page):
    """Write the page to stdout and abort with exit code 2 on failure."""
    try:
        # The page declares <meta charset="utf-8">; force the same
        # encoding on stdout so non-ASCII cells survive even when the
        # ambient locale is ASCII (e.g. LC_ALL=C).
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8")
        sys.stdout.write(page)
        sys.stdout.flush()
    except (OSError, UnicodeError) as exc:
        # Diagnostics are best-effort: a failing stderr write must not
        # prevent exiting with the file-error status.
        try:
            print("csvhtml: cannot write to stdout: {}".format(exc), file=sys.stderr)
            sys.stderr.flush()
        except OSError:
            pass
        finally:
            # Exit hard: interpreter shutdown would retry the failed
            # flush and override the file-error exit status (Python
            # exits 120 when flushing standard streams fails during
            # cleanup).
            os._exit(2)


def write_file(path, page):
    """Write the page to path, replacing the destination atomically.

    Opening the destination directly truncates it before the new
    content is complete, so a failed or interrupted write would destroy
    the previous file (possibly the source CSV when input and output
    name the same path). Render to a temporary file in the destination
    directory first and rename it into place.

    Permissions: both the staged file and the published report are
    private (mkstemp creates the staged file with mode 0600 and no mode
    is copied onto it). Nothing is ever exposed to other local users,
    and no destination's group or umask-derived access is silently
    widened or carried over. Broader access is an explicit policy:
    chmod the published file afterwards if it is needed. The guarantee
    assumes a trusted output directory: an untrusted principal with
    write access to the directory could substitute directory entries.
    """
    directory = os.path.dirname(os.path.abspath(path))
    tmp_fd, tmp_path = tempfile.mkstemp(
        dir=directory, prefix=".csvhtml-", suffix=".tmp"
    )
    try:
        with os.fdopen(tmp_fd, "w", encoding="utf-8") as handle:
            handle.write(page)
        os.replace(tmp_path, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_path)
        raise


def convert(args):
    """Run the conversion for parsed arguments. Returns the exit code."""
    try:
        rows = read_rows(args.input)
    except (OSError, UnicodeDecodeError) as exc:
        print("csvhtml: cannot read {}: {}".format(args.input, exc), file=sys.stderr)
        return 2
    except csv.Error as exc:
        print("csvhtml: invalid CSV in {}: {}".format(args.input, exc), file=sys.stderr)
        return 1

    page = build_page(args.title, render_table(rows, linkify=args.linkify))

    if args.output is None:
        write_stdout(page)
        return 0
    try:
        write_file(args.output, page)
    except (OSError, UnicodeError) as exc:
        print("csvhtml: cannot write {}: {}".format(args.output, exc), file=sys.stderr)
        return 2
    return 0


def main(argv=None):
    args = parse_args(argv)
    return convert(args)


if __name__ == "__main__":
    sys.exit(main())
