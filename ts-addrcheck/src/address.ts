// Validation and normalization for email addresses and URLs.

export type Format = "email" | "url" | "auto";
export type Verdict = "valid email" | "valid url" | "invalid";

export interface Result {
  verdict: Verdict;
  normalized: string | null;
}

// Local part: letters, digits, and the usual punctuation. Domain: dot
// separated labels, each starting and ending with a letter or digit,
// with a final alphabetic TLD of at least two characters.
const EMAIL_RE =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// Hierarchical URL: scheme, authority (host, optional port), optional
// path/query/fragment without spaces or control characters.
const HIERARCHICAL_URL_RE =
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?::\d{1,5})?(?:[\/?#][!-~]*)?$/;

export function isEmail(addr: string): boolean {
  return EMAIL_RE.test(addr);
}

export function isUrl(addr: string): boolean {
  // Protocol-relative URLs are URLs by definition.
  if (addr.startsWith("//")) return true;
  const m = SCHEME_RE.exec(addr);
  if (!m) return false;
  // Opaque URIs (mailto:, data:, javascript:, ...) have no authority
  // component, so there is no host to validate: they are URLs.
  if (!addr.startsWith(m[0] + "//")) return true;
  return HIERARCHICAL_URL_RE.test(addr);
}

// Guess whether an address should be checked as a URL or an email.
function detectKind(addr: string): "email" | "url" {
  const first = addr[0].toLowerCase();
  return first === "/" || SCHEME_RE.test(addr) ? "url" : "email";
}

// Strip control characters so they cannot sneak past the checks, trim
// surrounding whitespace, and lowercase the result.
function sanitize(addr: string): string {
  let s = addr.replace(/[^\x20-\x7E]/g, "");
  s = s.trim();
  return s.toLowerCase();
}

export function normalizeEmail(addr: string): string {
  return sanitize(addr);
}

export function normalizeUrl(addr: string): string {
  const s = sanitize(addr);
  // Drop the trailing slash on bare origins, e.g.
  // https://example.com/ -> https://example.com
  return s.replace(/^(https?:\/\/[^/]+)\/$/, "$1");
}

export function checkAddress(
  addr: string,
  format: Format = "auto",
  normalize = false
): Result {
  const trimmed = addr.trim();
  const kind = format === "auto" ? detectKind(trimmed) : format;
  const valid = kind === "email" ? isEmail(trimmed) : isUrl(trimmed);
  const verdict: Verdict = valid
    ? kind === "email"
      ? "valid email"
      : "valid url"
    : "invalid";
  return {
    verdict,
    normalized: normalize
      ? kind === "url"
        ? normalizeUrl(trimmed)
        : normalizeEmail(trimmed)
      : null,
  };
}
