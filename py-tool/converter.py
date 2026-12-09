"""Convert a CSV file to a JSON array of objects with validation.

The first row of the CSV file is treated as the header row. Each
remaining row becomes one JSON object whose keys are the headers and
whose values are the row's fields as strings (no type coercion).

Validation is strict and happens fully before any output is written:

* the file must contain a header row;
* every header name must be non-empty (a name that is empty or only
  whitespace is rejected) and unique;
* every data row must have exactly as many fields as the header row;
* malformed CSV (for example an unclosed quoted field or a field
  over the parser size limit) is rejected instead of being silently
  accepted.

On any validation failure a clear error naming the row number and the
problem is printed to stderr and the process exits non-zero. Output is
written to a temporary file in the destination directory and renamed
into place only after the whole input has validated and been written
successfully, so a failure never leaves a partial output file behind
(a pre-existing output file is left untouched).
"""

import argparse
import csv
import json
import os
import sys
import tempfile


class ValidationError(Exception):
    """Raised when the input CSV fails validation."""


def read_records(input_path):
    """Read and validate a CSV file, returning a list of dicts.

    Raises:
        ValidationError: on any validation problem, with the row number.
        OSError: if the file cannot be read.
    """
    records = []
    with open(input_path, newline="", encoding="utf-8-sig") as csv_file:
        reader = csv.reader(csv_file, strict=True)

        try:
            headers = next(reader)
        except StopIteration:
            raise ValidationError(
                "row 1: missing header row (file is empty)"
            ) from None
        except csv.Error as exc:
            raise ValidationError(
                f"row {reader.line_num or 1}: {exc}"
            ) from None

        # reader.line_num is the physical line just read, so error
        # messages point at the correct line even when an earlier
        # quoted field spans multiple lines.
        header_row = reader.line_num or 1
        if not headers:
            raise ValidationError(f"row {header_row}: missing header row")

        seen = set()
        for index, header in enumerate(headers, start=1):
            if not header.strip():
                raise ValidationError(
                    f"row {header_row}: header {index} is empty"
                )
            if header in seen:
                raise ValidationError(
                    f"row {header_row}: duplicate header {header!r}"
                )
            seen.add(header)

        expected = len(headers)
        try:
            for row in reader:
                row_number = reader.line_num
                if len(row) != expected:
                    raise ValidationError(
                        f"row {row_number}: expected {expected} fields, "
                        f"found {len(row)}"
                    )
                records.append(dict(zip(headers, row)))
        except csv.Error as exc:
            raise ValidationError(
                f"row {reader.line_num}: {exc}"
            ) from None

    return records


def convert(input_path, output_path):
    """Validate the CSV at input_path and write JSON to output_path.

    The output is written atomically via a temporary file in the same
    directory, renamed only on complete success.
    """
    records = read_records(input_path)

    output_dir = os.path.dirname(os.path.abspath(output_path))
    fd, temp_path = tempfile.mkstemp(
        dir=output_dir, prefix=".converter-", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as temp_file:
            json.dump(records, temp_file, ensure_ascii=False, indent=2)
            temp_file.write("\n")
        os.replace(temp_path, output_path)
    except BaseException:
        # Never leave the temporary file behind on failure; the
        # destination itself is untouched because replace has not
        # happened (or, if it has, the temp path no longer exists).
        try:
            os.unlink(temp_path)
        except OSError:
            pass
        raise
    return records


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Convert a CSV file to a JSON array of objects."
    )
    parser.add_argument("--input", required=True, help="input CSV file")
    parser.add_argument("--output", required=True, help="output JSON file")
    args = parser.parse_args(argv)

    try:
        convert(args.input, args.output)
    except ValidationError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
