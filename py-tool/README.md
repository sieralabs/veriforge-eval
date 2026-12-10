# wordfreq

A small command-line tool that reads a text file and prints word frequencies
as JSON. Standard library only, Python 3.8+.

## Usage

```
wordfreq input.txt [--output out.json] [--top N] [--min-length N]
```

- `input.txt` — the text file to analyze.
- `--output PATH` — write the JSON report to PATH instead of stdout.
  Use `-` (the default) to print to stdout.
- `--top N` — keep only the N most frequent words.
- `--min-length N` — skip words shorter than N characters.

Words are runs of letters and digits; whitespace and punctuation separate
them. Words are lowercased before counting. The JSON object maps each word to
its count and is emitted in descending count order (ties alphabetical).

## Examples

```
$ printf 'the cat and the dog\n' > sample.txt
$ python3 wordfreq.py sample.txt
{
  "the": 2,
  "and": 1,
  "cat": 1,
  "dog": 1
}

$ python3 wordfreq.py sample.txt --top 2
{
  "the": 2,
  "and": 1
}

$ python3 wordfreq.py sample.txt --output report.json --min-length 4
```

## Exit codes

| Code | Meaning                             |
|------|-------------------------------------|
| 0    | Success                             |
| 1    | Input file unreadable, or output write failed |
| 2    | Bad flags or usage error            |

## Tests

Run from the repository root:

```
python -m pytest py-tool
```

or with the standard library runner:

```
python3 -m unittest discover -s py-tool -v
```
