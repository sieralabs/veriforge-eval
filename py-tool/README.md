# py-tool: CSV-to-JSON converter

A small CSV-to-JSON converter with validation, using only the Python 3
standard library (no external dependencies).

The first row of the CSV file is treated as the header row. The output
is a JSON array with one object per data row: keys are the headers and
values are the fields exactly as written in the CSV (strings, no type
coercion).

## Usage

```
python3 py-tool/converter.py --input <csv> --output <json>
```

Both `--input` and `--output` are required.

Validation rules:

- The file must contain a header row.
- Every header name must be non-empty and unique.
- Every data row must have exactly as many fields as the header row.

On a validation failure, a clear error naming the row number and the
problem is printed to stderr and the command exits non-zero. The input
is validated fully before anything is written, and the output is
written via a temporary file that is renamed into place only on
success, so a failure never leaves a partial output file behind.

## Example

Given `people.csv`:

```csv
name,age,city
Alice,30,Paris
Bob,25,London
```

Running:

```
python3 py-tool/converter.py --input people.csv --output people.json
```

produces `people.json`:

```json
[
  {
    "name": "Alice",
    "age": "30",
    "city": "Paris"
  },
  {
    "name": "Bob",
    "age": "25",
    "city": "London"
  }
]
```

## Tests

```
python3 -m unittest discover -s py-tool -v
```
