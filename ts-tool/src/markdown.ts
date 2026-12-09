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

/**
 * Find the end of an inline code span starting at text[start] === '`'.
 * Returns the index just past the closing backtick run, or -1 when the
 * span is unterminated. The run length must match the opener.
 */
function codeSpanEnd(text: string, start: number): number {
  let openEnd = start;
  while (openEnd < text.length && text[openEnd] === "`") {
    openEnd++;
  }
  const runLen = openEnd - start;
  let i = openEnd;
  while (i < text.length) {
    let j = i;
    while (j < text.length && text[j] === "`") {
      j++;
    }
    if (j - i === runLen) {
      return j;
    }
    i = j > i ? j : i + 1;
  }
  return -1;
}

/**
 * Find a closing emphasis delimiter that is not preceded by whitespace.
 * Code spans and link destinations are skipped so asterisks inside them
 * cannot close the surrounding emphasis, and asterisk runs that are part
 * of a longer run are not mistaken for a shorter delimiter.
 */
function findClosingDelimiter(
  text: string,
  start: number,
  delimiter: string,
): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "`") {
      const end = codeSpanEnd(text, i);
      i = end === -1 ? i + 1 : end;
      continue;
    }
    if (ch === "[") {
      const linkEnd = linkDestinationEnd(text, i);
      i = linkEnd === -1 ? i + 1 : linkEnd;
      continue;
    }
    if (text.startsWith(delimiter, i)) {
      // Reject matches that are part of a longer asterisk run: the char
      // before must not be '*' and the char after the delimiter must not
      // be '*' (this keeps ** from closing * and *** from closing **).
      const before = i > 0 ? (text[i - 1] ?? "") : "";
      const after = text[i + delimiter.length] ?? "";
      if (
        before !== "*" &&
        after !== "*" &&
        before !== "" &&
        !/\s/.test(before)
      ) {
        return i;
      }
      i++;
      continue;
    }
    i++;
  }
  return -1;
}

/**
 * If a well-formed link destination `(url)` follows the bracket opened at
 * text[start] === '[', return the index just past the closing ')'.
 * Returns -1 when no such destination exists. Used to keep asterisks in
 * a URL from closing surrounding emphasis while scanning.
 */
function linkDestinationEnd(text: string, start: number): number {
  const bracketEnd = findBracketEnd(text, start);
  if (bracketEnd === -1 || text[bracketEnd + 1] !== "(") {
    return -1;
  }
  let depth = 0;
  for (let i = bracketEnd + 1; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      return -1;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Find the ']' matching the '[' at text[start], tracking bracket depth
 * and skipping inline code spans so brackets inside code do not count.
 * Returns -1 when there is no matching bracket.
 */
function findBracketEnd(text: string, start: number): number {
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "`") {
      const end = codeSpanEnd(text, i);
      i = end === -1 ? i + 1 : end;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

/**
 * Upper bound on a link destination scan. Ordinary URLs are far shorter;
 * capping the scan keeps a failed "[x](" in a long whitespace-free run
 * from rescanning the whole suffix (quadratic blow-up).
 */
const MAX_URL_SCAN = 2000;

/**
 * Find the end of the `(url)` destination opening at text[start] === '('.
 * Returns { url, nextIndex } on success, or null when the destination is
 * malformed (whitespace, unterminated or implausibly long). Parentheses
 * inside the URL must balance (e.g. https://example.com/Foo_(bar)).
 */
function parseDestination(
  text: string,
  start: number,
): { url: string; nextIndex: number } | null {
  let depth = 0;
  const limit = Math.min(text.length, start + MAX_URL_SCAN);
  for (let i = start; i < limit; i++) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      return null;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return { url: text.slice(start + 1, i), nextIndex: i + 1 };
      }
    }
  }
  return null;
}

/** Parse a [text](url) link starting at text[start] === '['. */
function parseLink(
  text: string,
  start: number,
): { html: string; nextIndex: number } | null {
  const bracketEnd = findBracketEnd(text, start);
  if (bracketEnd === -1) {
    return null;
  }
  if (text[bracketEnd + 1] !== "(") {
    return null;
  }
  const dest = parseDestination(text, bracketEnd + 1);
  if (!dest) {
    return null;
  }
  const linkText = text.slice(start + 1, bracketEnd);
  const href = escapeHtml(sanitizeUrl(dest.url));
  return {
    html: `<a href="${href}">${parseInline(linkText)}</a>`,
    nextIndex: dest.nextIndex,
  };
}

/** Convert inline Markdown (bold, italic, code, links) to HTML. */
export function parseInline(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "`") {
      const end = codeSpanEnd(text, i);
      // codeSpanEnd returns one past the closing run; content ends where
      // the closing run begins (same run length as the opener).
      if (end !== -1) {
        let openEnd = i;
        while (openEnd < text.length && text[openEnd] === "`") {
          openEnd++;
        }
        const closeStart = end - (openEnd - i);
        result += `<code>${escapeHtml(text.slice(openEnd, closeStart))}</code>`;
        i = end;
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
      // *text* -> italic (single star, not part of a ** pair). The closer
      // search rejects asterisk runs longer than one, so nested bold such
      // as *a **b** c* keeps its inner ** for recursive parsing.
      if (!text.startsWith("**", i) && text[i + 1] !== undefined && text[i + 1] !== " " && text[i + 1] !== "*") {
        const end = findClosingDelimiter(text, i + 1, "*");
        if (end > i + 1) {
          result += `<em>${parseInline(text.slice(i + 1, end))}</em>`;
          i = end + 1;
          continue;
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

/** Number of backticks in the leading run of a (possibly indented) fence line. */
function fenceLength(line: string): number {
  let i = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t")) {
    i++;
  }
  let count = 0;
  while (i + count < line.length && line[i + count] === "`") {
    count++;
  }
  return count;
}

/**
 * A closing fence needs a backtick run at least as long as the opener
 * followed only by whitespace. Shorter runs and runs with trailing text
 * (such as an info string) stay inside the fenced block as content.
 */
function isClosingFence(line: string, minLength: number): boolean {
  const trimmed = line.trim();
  let count = 0;
  while (count < trimmed.length && trimmed[count] === "`") {
    count++;
  }
  return count >= minLength && trimmed.slice(count).trim() === "";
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
      const openLen = fenceLength(line);
      i++; // skip opening fence (optional info string is ignored)
      const codeLines: string[] = [];
      while (
        i < lines.length &&
        !isClosingFence(lines[i] ?? "", openLen)
      ) {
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
