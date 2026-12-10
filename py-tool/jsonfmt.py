"""jsonfmt: a small JSON pretty-printer and validator.

Reads JSON from a file (or stdin when no file is given), validates it by
parsing, and prints the document back out pretty-printed. The output can
also be written to a file with ``--output``.

Numbers are kept as their exact source tokens and re-emitted verbatim,
so reformatting a document never changes a numeric value, whatever its
size or exponent. The non-standard constants ``NaN``, ``Infinity`` and
``-Infinity`` are rejected as invalid JSON, as are objects with
duplicate member names. Input must be valid UTF-8, and documents nested
more deeply than the interpreter's recursion limit are rejected rather
than crashing.

Exit codes:
    0  the input was valid JSON and was formatted
    1  the input was not valid JSON
    2  a file error: the input could not be read or the output not written

Usage:
    python3 -m jsonfmt [--indent N] [--sort-keys] [--output PATH] [file]
"""

import argparse
import json
import os
import sys
import tempfile


class _RawNumber:
    """A JSON number kept as its exact source token."""

    __slots__ = ("token",)

    def __init__(self, token):
        self.token = token

    def __eq__(self, other):
        return (
            isinstance(other, _RawNumber) and self.token == other.token
        )

    def __hash__(self):
        return hash(self.token)

    def __repr__(self):
        return self.token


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
    try:
        if path is None:
            # Decode stdin explicitly as strict UTF-8; the text stream
            # would pass invalid bytes through as surrogates.
            return sys.stdin.buffer.read().decode("utf-8")
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read()
    except OSError as exc:
        # repr() escapes the path so untrusted filenames cannot inject
        # line breaks or control characters into the diagnostic.
        print(
            "jsonfmt: cannot read %r: %s" % (path, exc.strerror),
            file=sys.stderr,
        )
        raise SystemExit(2) from None
    except UnicodeDecodeError:
        print(
            "jsonfmt: cannot read %r: input is not valid UTF-8"
            % (path if path is not None else "<stdin>"),
            file=sys.stderr,
        )
        raise SystemExit(2) from None


def _reject_constant(name):
    raise ValueError("non-standard JSON constant '%s'" % name)


def _object_pairs(pairs):
    """Build an object, rejecting duplicate member names.

    Keeping only the last value for a repeated name would silently discard
    data, so a document with duplicate names is treated as invalid.
    """
    obj = {}
    for key, value in pairs:
        if key in obj:
            # repr() escapes the key so untrusted content cannot inject
            # line breaks or control characters into the diagnostic.
            raise ValueError("duplicate object member %r" % key)
        obj[key] = value
    return obj


def parse_json(text):
    """Parse JSON text, keeping numbers as their exact source tokens.

    Raises ValueError (including json.JSONDecodeError) for invalid input.
    """
    return json.loads(
        text,
        parse_float=_RawNumber,
        parse_int=_RawNumber,
        parse_constant=_reject_constant,
        object_pairs_hook=_object_pairs,
    )


def _encode(value, indent, sort_keys, depth):
    """Serialize a parsed JSON value, preserving exact numeric values."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return "null"
    if isinstance(value, str):
        return json.dumps(value)
    if isinstance(value, int):
        return str(value)
    if isinstance(value, _RawNumber):
        return value.token
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("cannot serialize non-finite number %r" % value)
        return json.dumps(value)
    pad = " " * (indent * (depth + 1))
    close_pad = " " * (indent * depth)
    if isinstance(value, list):
        if not value:
            return "[]"
        parts = []
        for item in value:
            parts.append(pad + _encode(item, indent, sort_keys, depth + 1))
        return "[\n" + ",\n".join(parts) + "\n" + close_pad + "]"
    if isinstance(value, dict):
        if not value:
            return "{}"
        keys = sorted(value) if sort_keys else list(value)
        if not all(isinstance(key, str) for key in keys):
            raise TypeError("object keys must be strings")
        parts = []
        for key in keys:
            parts.append(
                pad + json.dumps(key) + ": "
                + _encode(value[key], indent, sort_keys, depth + 1)
            )
        return "{\n" + ",\n".join(parts) + "\n" + close_pad + "}"
    raise TypeError("cannot serialize %s" % type(value).__name__)


def format_json(data, indent=2, sort_keys=False):
    """Serialize parsed JSON data into the pretty-printed output text."""
    return _encode(data, indent, sort_keys, 0)


def _copy_access_acl(source, target):
    """Copy source's POSIX access ACL onto target.

    Returns False when source has no extended ACL or the platform
    cannot report ACLs (mode-bit preservation is then sufficient).
    Raises OSError when an ACL exists but cannot be copied, in which
    case the destination must not be replaced: the mode bits cannot
    represent an extended ACL, and a plain chmod could grant the owning
    group access that the ACL's group entry denied.
    """
    getxattr = getattr(os, "getxattr", None)
    setxattr = getattr(os, "setxattr", None)
    if getxattr is None or setxattr is None:
        return False
    try:
        acl = getxattr(source, "system.posix_acl_access")
    except OSError:
        return False
    setxattr(target, "system.posix_acl_access", acl)
    return True


def write_output(path, text):
    """Write text to path, replacing the destination only on success.

    The text goes to a temporary file in the destination directory, so a
    write or close failure never leaves a truncated or partial document
    at the destination.
    """
    if not path:
        print(
            "jsonfmt: cannot write %r: no such file or directory" % path,
            file=sys.stderr,
        )
        raise SystemExit(2) from None
    directory = os.path.dirname(os.path.abspath(path))
    try:
        existing = os.stat(path)
    except OSError:
        existing = None
    if existing is not None and not hasattr(os, "chown"):
        # This platform cannot carry the destination's access rules over
        # to the replacement file (os.chown does not exist), so leave
        # the destination unchanged rather than risk broadening its
        # access. New destinations are unaffected.
        print(
            "jsonfmt: cannot write %r: cannot preserve the access rules "
            "of the existing destination" % path,
            file=sys.stderr,
        )
        raise SystemExit(2) from None
    tmp_path = None
    try:
        fd, tmp_path = tempfile.mkstemp(
            dir=directory, prefix=".jsonfmt-", suffix=".tmp"
        )
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        if existing is not None:
            # Restore the destination's owner, group, and permissions so
            # the replacement does not expose it to a wider audience
            # (the temporary file is created with the process's group
            # and a restrictive mode). If the identity cannot be
            # restored, the error handler leaves the destination
            # unchanged.
            os.chown(tmp_path, existing.st_uid, existing.st_gid)
            os.chmod(tmp_path, existing.st_mode & 0o7777)
            # Copy any extended POSIX access ACL verbatim; the mode bits
            # above cannot represent it, and leaving it behind would
            # grant the owning group whatever the mode bits imply. An
            # OSError here also routes to the error handler, leaving the
            # destination unchanged.
            _copy_access_acl(path, tmp_path)
        os.replace(tmp_path, path)
    except OSError as exc:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        # repr() escapes the path so untrusted filenames cannot inject
        # line breaks or control characters into the diagnostic.
        print(
            "jsonfmt: cannot write %r: %s" % (path, exc.strerror),
            file=sys.stderr,
        )
        raise SystemExit(2) from None


def main(argv=None):
    args = parse_args(argv)
    text = read_input(args.file)
    try:
        data = parse_json(text)
        pretty = format_json(data, indent=args.indent, sort_keys=args.sort_keys)
    except ValueError as exc:
        print("jsonfmt: invalid JSON: %s" % exc, file=sys.stderr)
        raise SystemExit(1) from None
    except RecursionError:
        print(
            "jsonfmt: invalid JSON: nested too deeply to process",
            file=sys.stderr,
        )
        raise SystemExit(1) from None
    if args.output is not None:
        write_output(args.output, pretty + "\n")
    else:
        sys.stdout.write(pretty + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
