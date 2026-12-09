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
 * Upper bounds on look-ahead scans. Ordinary labels, URLs and emphasis
 * spans are far shorter; capping each scan keeps pathological inputs
 * (many unmatched openers in one paragraph) linear instead of quadratic.
 * A construct exceeding its bound is treated as plain text.
 */
const MAX_LABEL_SCAN = 2000;
const MAX_URL_SCAN = 2000;
const MAX_EMPHASIS_SCAN = 2000;

/** Per-parse caches so repeated lookahead reuses each scan once. */
interface ScanCache {
  bracketEnd: Map<number, number>;
  codeSpan: Map<number, number>;
}

function newScanCache(): ScanCache {
  return { bracketEnd: new Map(), codeSpan: new Map() };
}

/** Length of the backtick run starting at index i (0 when not a backtick). */
function backtickRunLength(text: string, i: number): number {
  let j = i;
  while (j < text.length && text[j] === "`") {
    j++;
  }
  return j - i;
}

/**
 * Find the end of an inline code span starting at text[start] === '`'.
 * Returns the index just past the closing backtick run, or -1 when the
 * span is unterminated. The run length must match the opener.
 */
/**
 * Resolve a code span at `start` within `limit`, using the cache.
 * When the bounded search exhausts its budget, confirm once (cached)
 * whether a matching run exists anywhere later: if none exists the span
 * is simply unmatched (resume after the run); if one exists, report
 * CODE_SPAN_EXHAUSTED so callers apply code-span precedence.
 */
function resolveCodeSpan(
  text: string,
  start: number,
  limit: number,
  cache: ScanCache,
): number {
  const hit = cache.codeSpan.get(start);
  if (hit !== undefined && hit !== CODE_SPAN_EXHAUSTED) {
    // Cached value is the actual endpoint (or -1 when unmatched).
    return hit > limit ? CODE_SPAN_EXHAUSTED : hit;
  }
  let result = codeSpanEnd(text, start, limit);
  if (result === CODE_SPAN_EXHAUSTED) {
    // One confirming scan to end of text; cache the actual endpoint so
    // later full-text lookups can still render the matched span.
    const full = codeSpanEnd(text, start);
    cache.codeSpan.set(start, full);
    return full === -1 ? -1 : CODE_SPAN_EXHAUSTED;
  }
  cache.codeSpan.set(start, result);
  return result;
}

/** Returned when a code-span search reaches its limit without a match. */
const CODE_SPAN_EXHAUSTED = -2;

function codeSpanEnd(
  text: string,
  start: number,
  limit: number = text.length,
): number {
  let openEnd = start;
  while (openEnd < limit && text[openEnd] === "`") {
    openEnd++;
  }
  const runLen = openEnd - start;
  let i = openEnd;
  while (i < limit) {
    let j = i;
    while (j < limit && text[j] === "`") {
      j++;
    }
    if (j === limit && j < text.length && text[j] === "`") {
      // The limit splits this backtick run: its true length is unknown,
      // so it cannot be accepted as a closer. Exhaust the budget.
      return CODE_SPAN_EXHAUSTED;
    }
    if (j - i === runLen) {
      return j;
    }
    i = j > i ? j : i + 1;
  }
  // Reached the limit: distinguish "no closer within budget" (-2) from
  // "no closer exists in the text" (-1, only when limit is the full text).
  return limit < text.length ? CODE_SPAN_EXHAUSTED : -1;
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
  cache: ScanCache,
): number {
  const limit = Math.min(text.length, start + MAX_EMPHASIS_SCAN);
  let i = start;
  while (i < limit) {
    const ch = text[i] ?? "";
    if (ch === "`") {
      const end = resolveCodeSpan(text, i, limit, cache);
      if (end === CODE_SPAN_EXHAUSTED) {
        // Budget exhausted inside a possible code span: stop rather than
        // resuming inside it and mistaking its contents for a closer.
        return -1;
      }
      // On failure skip the whole unmatched run so a shorter run inside
      // it cannot be retried as a fresh opener.
      i = end === -1 ? i + Math.max(1, backtickRunLength(text, i)) : end;
      continue;
    }
    if (ch === "[") {
      const linkEnd = linkDestinationEnd(text, i, cache);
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
function linkDestinationEnd(
  text: string,
  start: number,
  cache: ScanCache,
): number {
  const bracketEnd = findBracketEnd(text, start, cache);
  if (bracketEnd === -1 || text[bracketEnd + 1] !== "(") {
    return -1;
  }
  // Reuse the bounded destination scan so emphasis lookahead over many
  // failed "[x](" attempts stays linear instead of rescanning suffixes.
  const dest = parseDestination(text, bracketEnd + 1);
  return dest ? dest.nextIndex : -1;
}

/**
 * Find the ']' matching the '[' at text[start], tracking bracket depth
 * and skipping inline code spans so brackets inside code do not count.
 * Returns -1 when there is no matching bracket (or the label would
 * exceed MAX_LABEL_SCAN characters).
 */
function findBracketEnd(
  text: string,
  start: number,
  cache: ScanCache,
): number {
  const cached = cache.bracketEnd.get(start);
  if (cached !== undefined) {
    return cached;
  }
  const limit = Math.min(text.length, start + MAX_LABEL_SCAN);
  let depth = 0;
  let i = start;
  while (i < limit) {
    const ch = text[i] ?? "";
    if (ch === "`") {
      const end = resolveCodeSpan(text, i, limit, cache);
      if (end === CODE_SPAN_EXHAUSTED) {
        // The matching ']' may lie inside a code span past the budget;
        // reject this link candidate instead of resuming inside the span.
        // Do not cache -1 here: the cached codeSpan result lets a later
        // full-text lookup succeed (see resolveCodeSpan).
        return -1;
      }
      i = end === -1 ? i + Math.max(1, backtickRunLength(text, i)) : end;
      continue;
    }
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        cache.bracketEnd.set(start, i);
        return i;
      }
    }
    i++;
  }
  cache.bracketEnd.set(start, -1);
  return -1;
}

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
  cache: ScanCache,
): { html: string; nextIndex: number } | null {
  const bracketEnd = findBracketEnd(text, start, cache);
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
    html: `<a href="${href}">${parseInline(linkText, true)}</a>`,
    nextIndex: dest.nextIndex,
  };
}

/**
 * Convert inline Markdown (bold, italic, code, links) to HTML.
 * `inLinkLabel` disables link creation (links cannot nest); it is set
 * while rendering a link label and propagated through nested emphasis.
 */
export function parseInline(
  text: string,
  inLinkLabel = false,
  cache: ScanCache = newScanCache(),
): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";

    if (ch === "`") {
      const end = resolveCodeSpan(text, i, text.length, cache);
      // codeSpanEnd returns one past the closing run; content ends where
      // the closing run begins (same run length as the opener).
      if (end > 0) {
        let openEnd = i;
        while (openEnd < text.length && text[openEnd] === "`") {
          openEnd++;
        }
        const closeStart = end - (openEnd - i);
        result += `<code>${escapeHtml(text.slice(openEnd, closeStart))}</code>`;
        i = end;
      } else {
        // Unmatched run stays literal; emit the whole run at once.
        const runLen = Math.max(1, backtickRunLength(text, i));
        result += escapeHtml(text.slice(i, i + runLen));
        i += runLen;
      }
      continue;
    }

    if (ch === "[" && !inLinkLabel) {
      const link = parseLink(text, i, cache);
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
        const end = findClosingDelimiter(text, i + 3, "***", cache);
        if (end > i + 3) {
          result += `<strong><em>${parseInline(text.slice(i + 3, end), inLinkLabel)}</em></strong>`;
          i = end + 3;
          continue;
        }
      }
      // **text** -> bold
      if (text.startsWith("**", i) && text[i + 2] !== undefined && text[i + 2] !== " " && text[i + 2] !== "*") {
        const end = findClosingDelimiter(text, i + 2, "**", cache);
        if (end > i + 2) {
          result += `<strong>${parseInline(text.slice(i + 2, end), inLinkLabel)}</strong>`;
          i = end + 2;
          continue;
        }
      }
      // *text* -> italic (single star, not part of a ** pair). The closer
      // search rejects asterisk runs longer than one, so nested bold such
      // as *a **b** c* keeps its inner ** for recursive parsing.
      if (!text.startsWith("**", i) && text[i + 1] !== undefined && text[i + 1] !== " " && text[i + 1] !== "*") {
        const end = findClosingDelimiter(text, i + 1, "*", cache);
        if (end > i + 1) {
          result += `<em>${parseInline(text.slice(i + 1, end), inLinkLabel)}</em>`;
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

/**
 * Number of backticks in the leading run of a (possibly indented) fence
 * line. Leading whitespace is normalised the same way as in isFence
 * (trim() also removes a UTF-8 BOM) so the counted length always agrees
 * with fence recognition.
 */
function fenceLength(line: string): number {
  const trimmed = line.trimStart();
  let count = 0;
  while (count < trimmed.length && trimmed[count] === "`") {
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
