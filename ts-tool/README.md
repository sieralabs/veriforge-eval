# ts-tool — Markdown-to-HTML converter

A small Markdown-to-HTML converter written in TypeScript (strict mode,
no runtime dependencies). It reads a Markdown file and writes HTML.

## Usage

```sh
npm ci
npm run build
node dist/src/cli.js --input input.md --output output.html
```

If `--input` is omitted the tool reads Markdown from stdin, and if
`--output` is omitted it writes HTML to stdout:

```sh
echo "# Hello" | node dist/src/cli.js
```

## Example

Input (`input.md`):

```markdown
# Hello

Some **bold** text and a [link](https://example.com).

- one
- two
```

Output (`output.html`):

```html
<h1>Hello</h1>
<p>Some <strong>bold</strong> text and a <a href="https://example.com">link</a>.</p>
<ul>
<li>one</li>
<li>two</li>
</ul>
```

## Supported syntax

- Headings: `#` to `######`
- Bold: `**text**`, italic: `*text*`, inline code: `` `code` ``
- Links: `[text](url)` (dangerous URL schemes such as `javascript:` are
  neutralised to `#`)
- Unordered lists (`- item`), ordered lists (`1. item`)
- Paragraphs and fenced code blocks (```)
- HTML special characters (`& < > " '`) are escaped in text and code

## Tests

```sh
npm test
```
