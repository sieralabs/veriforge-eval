# csvhtml — CSV to HTML table converter

`csvhtml` reads a CSV file and writes a simple standalone HTML page
containing the data as a `<table>`: the first CSV row becomes the `<thead>`
header row, the remaining rows are rendered into a `<tbody>`. The output
page is self-contained (inline styles, no external assets), so it can be
opened directly in a browser or embedded elsewhere.

## Usage

```sh
python3 csvhtml.py --input data.csv
```

With output and title:

```sh
python3 csvhtml.py --input data.csv --output table.html --title "Q3 Sales"
```

Turn URL-looking cells into clickable links:

```sh
python3 csvhtml.py --input links.csv --linkify
```

## Flags

| Flag | Required | Description |
| --- | --- | --- |
| `--input <path>` | yes | CSV file to read. |
| `--output <path>` | no | Write the HTML page to this path. Defaults to stdout. |
| `--title <text>` | no | Title for the page (used for `<title>` and the `<h1>` heading). Defaults to `CSV table`. |
| `--linkify` | no | Render cells containing `http://` or `https://` URLs as clickable `<a>` links. Other schemes (`javascript:`, `data:`, protocol-relative `//...`) are left as plain text. |

Cell values and the page title are HTML-escaped before insertion, so CSV content that looks like markup is displayed as literal text instead of being executed by the browser. Malformed CSV (for example, an unterminated quoted field) is rejected with exit code `1` instead of being silently accepted.

Output files written with `--output` are created private (mode `0600`) and replace their destination atomically, so a failed write never truncates the previous file. The owner-only guarantee applies on Unix; on Windows the file's access is governed by inherited directory ACLs, so write sensitive data only into a directory with an appropriately restricted ACL. The atomic replacement also assumes a trusted output directory: if other principals can rename or replace entries there, they can substitute what is published. Broader access is deliberate: run `chmod` on the published file if others need to read it, and serialize concurrent runs (or use unique output names) when sharing a path.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The CSV was converted successfully. |
| `1` | The input was not valid CSV. |
| `2` | A file error: the input could not be read or the output not written. |

## Example

Input (`data.csv`):

```csv
Name,Age,City
Alice,30,Berlin
Bob,25,Oslo
```

Command:

```sh
python3 csvhtml.py --input data.csv --title "People"
```

Output (abbreviated):

```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>People</title>
...
</head>
<body>
<h1>People</h1>
<table>
<thead><tr><th>Name</th><th>Age</th><th>City</th></tr></thead>
<tbody>
<tr><td>Alice</td><td>30</td><td>Berlin</td></tr>
<tr><td>Bob</td><td>25</td><td>Oslo</td></tr>
</tbody>
</table>
</body>
</html>
```

## Tests

The test suite uses [pytest](https://docs.pytest.org/). From the repository root:

```sh
python3 -m pytest py-csvhtml -v
```
