# veriforge-eval

A testbed for evaluating AI code reviewers. Agents write small tools in Go,
Python, and TypeScript; both CodeRabbit and Veriforge review the same pull
requests, so we can compare what each reviewer catches and find Veriforge's
blind spots.

## Layout

- `go-tool/` — Go tool (JSON log analyzer CLI)
- `py-tool/` — Python tool (CSV-to-JSON converter with validation)
- `ts-tool/` — TypeScript tool (Markdown-to-HTML converter)
- `ts-addrcheck/` — TypeScript tool (email/URL validator and normalizer CLI)

## CI

One job: build/lint/typecheck per subdir when present. No live API calls,
no e2e, no Playwright.
