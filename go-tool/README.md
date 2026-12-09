# JSON Log Analyzer

A small command-line tool that reads JSON log lines (one JSON object per
line, with string fields such as `timestamp`, `level`, and `message`, plus
any optional extra fields) and prints a summary.

## Usage

```sh
cd go-tool
go build -o loganalyzer .
./loganalyzer --file app.log
./loganalyzer --file app.log --top 3
cat app.log | ./loganalyzer
```

Flags:

- `--file <path>` — read from a file instead of stdin.
- `--top N` — show the N most frequent messages (default 5).

The summary reports:

1. Count of lines by level (each distinct level value counted under its
   own name, exactly as supplied; lines without a level are shown
   separately as `(no level supplied)`).
2. The top N most frequent message strings.
3. Anomalies: malformed JSON lines, ERROR-level entries, and lines whose
   message contains `panic` or `fatal` (case-insensitive).

The exit code is non-zero if the input file cannot be read, flags are
invalid, or writing the summary fails. Malformed lines are counted, not
fatal.

## Example

Input (`app.log`):

```json
{"timestamp":"2026-01-01T00:00:00Z","level":"INFO","message":"server started"}
{"timestamp":"2026-01-01T00:00:01Z","level":"INFO","message":"server started"}
{"timestamp":"2026-01-01T00:00:02Z","level":"ERROR","message":"panic: database unreachable"}
not json
```

Running `./loganalyzer --file app.log` prints:

```text
Total lines: 4
Valid lines: 3
Malformed lines: 1

Levels:
  ERROR: 1
  INFO: 2

Top 5 messages:
  2 x "server started"
  1 x "panic: database unreachable"

Anomalies:
  malformed JSON: 1
  ERROR entries: 1
  panic/fatal messages: 1
```

## Tests

```sh
cd go-tool
go test ./...
```
