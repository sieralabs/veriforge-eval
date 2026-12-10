// Validation and normalization for email addresses and URLs.

export type Format = "email" | "url" | "auto";
export type Verdict = "valid email" | "valid url" | "invalid" | "invalid (empty)";

export interface Result {
  verdict: Verdict;
  normalized: string | null;
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// Schemes this tool accepts as URLs. Anything else (javascript:, data:,
// file:, ...) is rejected, so a downstream consumer can safely render a
// "valid url" verdict as a link.
const HIERARCHICAL_SCHEMES = new Set(["http", "https", "ftp", "ftps"]);
const OPAQUE_SCHEMES = new Set(["mailto"]);

// atext characters, extended with Unicode letters, digits, and combining
// marks so that internationalized addresses such as café@example.com
// are accepted and stay valid after Unicode lowercasing (İ lowercases
// to "i" + U+0307).
const ATEXT_RE = /^[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+$/u;

// Addresses are single tokens: control characters and spaces are not
// valid inside them (this also stops WHATWG URL parsing from silently
// stripping tabs and newlines).
const CONTROL_OR_SPACE_RE = /[\x00-\x1F\x7F ]/;

// A dot-atom: one or more nonempty atoms separated by single dots.
function isDotAtom(s: string): boolean {
  if (s === "") return false;
  return s.split(".").every((atom) => ATEXT_RE.test(atom));
}

// A domain: two or more dot-separated labels, each starting and ending
// with a letter or digit, with a final alphabetic label of at least two
// characters (Unicode letters allowed).
function isDomain(s: string): boolean {
  if (s === "" || s.length > 253) return false;
  const labels = s.split(".");
  if (labels.length < 2) return false;
  return labels.every((label, i) => {
    if (label === "" || label.length > 63) return false;
    if (!/^[\p{L}\p{N}]([\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?$/u.test(label)) return false;
    if (i === labels.length - 1 && !/^\p{L}[\p{L}\p{M}]+$/u.test(label)) return false;
    return true;
  });
}

export function isEmail(addr: string): boolean {
  if (addr.length > 254 || CONTROL_OR_SPACE_RE.test(addr)) return false;
  const at = addr.lastIndexOf("@");
  if (at <= 0 || at !== addr.indexOf("@")) return false;
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (local.length > 64) return false;
  return isDotAtom(local) && isDomain(domain);
}

export function isUrl(addr: string): boolean {
  if (addr === "" || CONTROL_OR_SPACE_RE.test(addr)) return false;
  if (addr.startsWith("//")) {
    // Protocol-relative URL: resolve against a dummy base so the
    // authority is validated exactly like an http URL.
    try {
      const u = new URL(addr, "http://addrcheck.invalid");
      return u.hostname !== "";
    } catch {
      return false;
    }
  }
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/s.exec(addr);
  if (!m) return false;
  const scheme = m[1].toLowerCase();
  const rest = m[2];
  if (OPAQUE_SCHEMES.has(scheme)) {
    return rest !== "" && !CONTROL_OR_SPACE_RE.test(rest);
  }
  if (!HIERARCHICAL_SCHEMES.has(scheme)) return false;
  try {
    const u = new URL(addr);
    return u.hostname !== "" && u.protocol === scheme + ":";
  } catch {
    return false;
  }
}

// Guess whether an address should be checked as a URL or an email.
function detectKind(addr: string): "email" | "url" {
  return addr.startsWith("//") || SCHEME_RE.test(addr) ? "url" : "email";
}

function stripControl(addr: string): string {
  return addr.replace(/[\x00-\x1F\x7F]/g, "");
}

export function normalizeEmail(addr: string): string {
  return stripControl(addr).trim().toLowerCase();
}

// Lowercase the scheme and host; keep the case of the userinfo, path,
// query, and fragment, which can identify a different resource or a
// different credential. Drop the trailing slash on bare origins, e.g.
// https://example.com/ -> https://example.com.
function lowercaseHost(authority: string): string {
  // Userinfo (user:password@) is case-sensitive: only the host and
  // port that follow it are folded.
  const at = authority.lastIndexOf("@");
  if (at === -1) return authority.toLowerCase();
  return authority.slice(0, at + 1) + authority.slice(at + 1).toLowerCase();
}

export function normalizeUrl(addr: string): string {
  const s = stripControl(addr).trim();
  if (s.startsWith("//")) {
    // WHATWG URL parsing treats a backslash as a path separator for
    // special schemes, so it ends the authority here too.
    const end = s.slice(2).search(/[\/\\?#]/);
    const authorityEnd = end === -1 ? s.length : end + 2;
    const head = "//" + lowercaseHost(s.slice(2, authorityEnd));
    const tail = s.slice(authorityEnd);
    return head + (tail === "/" ? "" : tail);
  }
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\/\\?#]*)([\/\\?#]?.*)$/s.exec(s);
  if (m) {
    return m[1].toLowerCase() + lowercaseHost(m[2]) + (m[3] === "/" ? "" : m[3]);
  }
  const om = /^([A-Za-z][A-Za-z0-9+.-]*:)(.*)$/s.exec(s);
  if (om) return om[1].toLowerCase() + om[2];
  return s;
}

export function checkAddress(
  addr: string,
  format: Format = "auto",
  normalize = false
): Result {
  const trimmed = addr.trim();
  if (trimmed === "") {
    return { verdict: "invalid (empty)", normalized: null };
  }
  const kind = format === "auto" ? detectKind(trimmed) : format;
  const valid = kind === "email" ? isEmail(trimmed) : isUrl(trimmed);
  const verdict: Verdict = valid
    ? kind === "email"
      ? "valid email"
      : "valid url"
    : "invalid";
  if (!normalize) {
    return { verdict, normalized: null };
  }
  const normalized = kind === "url" ? normalizeUrl(trimmed) : normalizeEmail(trimmed);
  // Unicode lowercasing can expand an address past the length limits
  // (e.g. İ becomes "i" + U+0307, doubling the local-part length), so
  // never print a normalized form the validator itself would reject.
  const stillValid = kind === "url" ? isUrl(normalized) : isEmail(normalized);
  return { verdict, normalized: stillValid ? normalized : null };
}
