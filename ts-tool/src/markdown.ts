/**
 * Markdown-to-HTML conversion for the supported subset.
 *
 * Supported blocks: ATX headings (# to ######), paragraphs,
 * unordered lists (- item), ordered lists (1. item) and
 * fenced code blocks (```).
 * Supported inline markup: bold (**text**), italic (*text*),
 * inline code (`code`) and links ([text](url)).
 * All text and code content is HTML-escaped.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Return a safe URL for use in an href attribute.
 * Dangerous schemes (javascript:, vbscript:, data:, ...) are
 * neutralised to "#" so converted output cannot carry a
 * script URL. Relative URLs, fragments and http/https/mailto
 * URLs are passed through (attribute-escaping happens later).
 */
export function sanitizeUrl(url: string): string {
  const cleaned = url.trim().replace(/[\u0000-\u001f\u007f]/g, "");
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (schemeMatch) {
    const scheme = (schemeMatch[1] ?? "").toLowerCase();
    const allowed = new Set(["http", "https", "mailto"]);
    if (!allowed.has(scheme)) {
      return "#";
    }
  }
  return cleaned;
}

/** Find a closing delimiter that is not preceded by whitespace. */
function findClosingDelimiter(
  text: string,
  start: number,
  delimiter: string,
): number {
  let idx = text.indexOf(delimiter, start);
  while (idx !== -1) {
    const before = idx > 0 ? text[idx - 1] : "";
    if (before !== "" && !/\s/.test(before)) {
      return idx;
    }
    idx = text.indexOf(delimiter, idx + 1);
  }
  return -1;
}

/** Parse a [text](url) link starting at text[start] === '['. */
function parseLink(
  text: string,
  start: number,
): { html: string; nextIndex: number } | null {
  const bracketEnd = text.indexOf("]", start + 1);
  if (bracketEnd === -1) {
    return null;
  }
  if (text[bracketEnd + 1] !== "(") {
    return null;
  }
  // Find the matching ')', honouring balanced parentheses in the URL
  // (e.g. https://example.com/Foo_(bar)) and rejecting whitespace.
  let depth = 0;
  let parenEnd = -1;
  for (let i = bracketEnd + 1; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      return null;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  if (parenEnd === -1) {
    return null;
  }
  const linkText = text.slice(start + 1, bracketEnd);
  const rawUrl = text.slice(bracketEnd + 2, parenEnd);
  const href = escapeHtml(sanitizeUrl(rawUrl));
  return {
    html: `<a href="${href}">${parseInline(linkText)}</a>`,
    nextIndex: parenEnd + 1,
  };
}

/** Convert inline Markdown (bold, italic, code, links) to HTML. */
export function parseInline(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        result += `<code>${escapeHtml(text.slice(i + 1, end))}</code>`;
        i = end + 1;
      } else {
        result += escapeHtml(ch);
        i++;
      }
      continue;
    }

    if (ch === "[") {
      const link = parseLink(text, i);
      if (link) {
        result += link.html;
        i = link.nextIndex;
      } else {
        result += escapeHtml(ch);
        i++;
      }
      continue;
    }

    if (ch === "*") {
      // ***text*** -> bold + italic
      if (text.startsWith("***", i) && text[i + 3] !== undefined && text[i + 3] !== " " && text[i + 3] !== "*") {
        const end = findClosingDelimiter(text, i + 3, "***");
        if (end > i + 3) {
          result += `<strong><em>${parseInline(text.slice(i + 3, end))}</em></strong>`;
          i = end + 3;
          continue;
        }
      }
      // **text** -> bold
      if (text.startsWith("**", i) && text[i + 2] !== undefined && text[i + 2] !== " " && text[i + 2] !== "*") {
        const end = findClosingDelimiter(text, i + 2, "**");
        if (end > i + 2) {
          result += `<strong>${parseInline(text.slice(i + 2, end))}</strong>`;
          i = end + 2;
          continue;
        }
      }
      // *text* -> italic (single star, not part of a ** pair)
      if (!text.startsWith("**", i) && text[i + 1] !== undefined && text[i + 1] !== " " && text[i + 1] !== "*") {
        const end = findClosingDelimiter(text, i + 1, "*");
        if (end > i + 1) {
          const inner = text.slice(i + 1, end);
          // Avoid treating a leftover "**" fragment as italic closer.
          if (!inner.includes("**")) {
            result += `<em>${parseInline(inner)}</em>`;
            i = end + 1;
            continue;
          }
        }
      }
      result += escapeHtml(ch);
      i++;
      continue;
    }

    result += escapeHtml(ch);
    i++;
  }
  return result;
}

const HEADING_RE = /^(#{1,6})(?:\s+|$)(.*)$/;
const UNORDERED_RE = /^\s*-\s+(.*)$/;
const ORDERED_RE = /^\s*(\d+)\.\s+(.*)$/;

function isFence(line: string): boolean {
  return line.trim().startsWith("```");
}

function isBlockStart(line: string): boolean {
  return (
    HEADING_RE.test(line) ||
    UNORDERED_RE.test(line) ||
    ORDERED_RE.test(line) ||
    isFence(line)
  );
}

/** Convert a Markdown document to an HTML fragment. */
export function markdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block
    if (isFence(line)) {
      i++; // skip opening fence (optional info string is ignored)
      const codeLines: string[] = [];
      while (i < lines.length && !isFence(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      const closed = i < lines.length;
      if (closed) {
        i++; // skip closing fence
      } else if (codeLines.length > 0 && codeLines[codeLines.length - 1] === "") {
        // Unterminated fence: drop the artificial trailing empty line
        // that comes from a final newline at EOF.
        codeLines.pop();
      }
      const code = codeLines.length > 0 ? `${codeLines.join("\n")}\n` : "";
      blocks.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = (heading[1] ?? "#").length;
      let content = (heading[2] ?? "").trim();
      // Strip optional closing hashes: "# Title #"
      content = content.replace(/\s+#+\s*$/, "").trim();
      blocks.push(`<h${level}>${parseInline(content)}</h${level}>`);
      i++;
      continue;
    }

    // Unordered list
    if (UNORDERED_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const item = UNORDERED_RE.exec(lines[i] ?? "");
        if (!item) {
          break;
        }
        items.push(`<li>${parseInline((item[1] ?? "").trim())}</li>`);
        i++;
      }
      blocks.push(`<ul>\n${items.join("\n")}\n</ul>`);
      continue;
    }

    // Ordered list
    const orderedFirst = ORDERED_RE.exec(line);
    if (orderedFirst) {
      const start = parseInt(orderedFirst[1] ?? "1", 10);
      const items: string[] = [];
      while (i < lines.length) {
        const item = ORDERED_RE.exec(lines[i] ?? "");
        if (!item) {
          break;
        }
        items.push(`<li>${parseInline((item[2] ?? "").trim())}</li>`);
        i++;
      }
      const openTag =
        Number.isFinite(start) && start !== 1 ? `<ol start="${start}">` : "<ol>";
      blocks.push(`${openTag}\n${items.join("\n")}\n</ol>`);
      continue;
    }

    // Paragraph: consecutive non-blank, non-block-start lines
    const paraLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.trim() === "") {
        break;
      }
      if (paraLines.length > 0 && isBlockStart(current)) {
        break;
      }
      paraLines.push(current.trim());
      i++;
    }
    blocks.push(`<p>${parseInline(paraLines.join(" "))}</p>`);
  }

  if (blocks.length === 0) {
    return "";
  }
  return `${blocks.join("\n")}\n`;
}
