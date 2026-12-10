# jsonmerge

A small Go CLI that deep-merges two JSON files.

## What it does

`jsonmerge` reads two JSON documents, merges them into one, and writes the
result to a file or to stdout:

- **Deep merge**: objects are merged recursively, key by key. When both
  sides have the same key and **both values are objects**, the merge descends
  into both objects and combines their keys. If one value is an object and
  the other is not, the right side wins and the conflict is recorded.
- **Scalars**: when both sides have the same key with different scalar
  values, the **right side wins** and the conflict is recorded in the
  conflict report (key path, left value, right value). Exception: when
  the right side holds an array, no conflict is recorded (see Arrays).
- **Arrays**: when the **right side holds an array**, it replaces the left
  value wholesale; no conflict entry is recorded for this replacement, even
  when the left side holds an object or scalar under the same key. When the
  left side holds an array and the right side holds a non-array, the right
  side wins and the conflict is recorded.
- **Keys present only on one side** are carried through to the merged
  document unchanged.

## Usage

```
jsonmerge --left left.json --right right.json --output merged.json
```

Flags:

| Flag        | Meaning                                             |
| ----------- | --------------------------------------------------- |
| `--left`    | path to the left (base) JSON file                    |
| `--right`   | path to the right (override) JSON file               |
| `--output`  | path for the merged JSON file, or `-` for stdout     |
| `--report`  | print a conflict report to stderr                    |

## Examples

Base file `left.json`:

```json
{"server": {"port": 80, "host": "a.local"}, "items": [1, 2, 3]}
```

Override file `right.json`:

```json
{"server": {"port": 8080, "tls": true}, "items": [9]}
```

```
$ jsonmerge --left left.json --right right.json --output merged.json --report
conflicts: 1
  "server"."port": left=80 right=8080
```

`merged.json`:

```json
{"server": {"port": 8080, "host": "a.local", "tls": true}, "items": [9]}
```

Write to stdout instead of a file:

```
$ jsonmerge --left left.json --right right.json --output -
```

## Exit codes

| Code | Meaning                                                           |
| ---- | ---------------------------------------------------------------- |
| 0    | success (conflicts may still exist)                              |
| 1    | invalid JSON, unreadable input, or an output/report write failure |
| 2    | bad flags / usage error                                          |

Exit code 1 covers write failures for the output file and, when
`--report` was requested, for the conflict report; the report is written
after the output file, so a report failure can occur once the output has
already been published.

## Development

Standard library only; no external dependencies. Runs on Unix-like
systems. From the repository root:

```
cd go-tool
go build ./...
go test ./...
```
