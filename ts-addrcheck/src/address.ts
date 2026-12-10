// Validation and normalization for email addresses and URLs.

import { domainToASCII } from "node:url";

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

// Length limits in RFC 5321 are measured in UTF-8 octets, not in
// UTF-16 code units: "é" is one code unit but two octets.
function octets(s: string): number {
  return new TextEncoder().encode(s).length;
}

// A dot-atom: one or more nonempty atoms separated by single dots.
function isDotAtom(s: string): boolean {
  if (s === "") return false;
  return s.split(".").every((atom) => ATEXT_RE.test(atom));
}

// An ASCII punycode label, e.g. xn--p1ai, the encoded form of the
// internationalized TLD .рф.
const PUNYCODE_LABEL_RE = /^xn--[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// A Unicode label: letters, digits, combining marks, and inner
// hyphens. Rejecting URL syntax (/, ?, #, backslashes, percent
// escapes) here is essential: domainToASCII stops at those characters
// instead of failing.
const UNICODE_LABEL_RE = /^[\p{L}\p{N}]([\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?$/u;

// A domain: two or more dot-separated labels. The labels are checked
// in their Unicode form first, then the string is validated and
// measured in its IDNA ASCII form, because the DNS length limits
// apply to the encoded A-labels, not to the Unicode form (RFC 5890).
function isDomain(s: string): boolean {
  if (s === "") return false;
  const uniLabels = s.split(".");
  if (uniLabels.length < 2 || !uniLabels.every((l) => UNICODE_LABEL_RE.test(l))) {
    return false;
  }
  const ascii = domainToASCII(s);
  if (ascii === null || ascii === "") return false;
  if (ascii.length > 253) return false;
  const labels = ascii.split(".");
  if (labels.length < 2) return false;
  return labels.every((label, i) => {
    if (label === "" || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
    if (i === labels.length - 1) {
      if (!/^[a-z]{2,}$/.test(label) && !PUNYCODE_LABEL_RE.test(label)) return false;
    }
    return true;
  });
}

export function isEmail(addr: string): boolean {
  if (octets(addr) > 254 || CONTROL_OR_SPACE_RE.test(addr)) return false;
  const at = addr.lastIndexOf("@");
  if (at <= 0 || at !== addr.indexOf("@")) return false;
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (octets(local) > 64) return false;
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
  if (rest !== "" && !OPAQUE_SCHEMES.has(scheme) && !HIERARCHICAL_SCHEMES.has(scheme)) {
    return false;
  }
  if (rest === "") return false;
  // Both opaque (mailto:) and hierarchical forms must parse: the
  // WHATWG parser rejects, among others, unterminated IPv6 literals
  // and out-of-range ports in either form.
  try {
    const u = new URL(addr);
    if (OPAQUE_SCHEMES.has(scheme)) return u.protocol === scheme + ":";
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

// WHATWG special schemes also treat a backslash as an authority
// terminator; non-special schemes (ftps) do not.
function isSpecialScheme(scheme: string): boolean {
  return scheme === "http" || scheme === "https" || scheme === "ftp";
}

function rewriteAuthority(s: string, prefix: string, start: number, special: boolean): string {
  const rel = s.slice(start).search(special ? /[\/\\?#]/ : /[\/?#]/);
  const end = rel === -1 ? s.length : start + rel;
  const authority = s.slice(start, end);
  const tail = s.slice(end);
  // Userinfo (user:password@) is case-sensitive: only the host and
  // port that follow it are folded.
  const at = authority.lastIndexOf("@");
  const head = at === -1 ? "" : authority.slice(0, at + 1);
  const host = at === -1 ? authority : authority.slice(at + 1);
  return prefix + head + host.toLowerCase() + (tail === "/" ? "" : tail);
}

export function normalizeUrl(addr: string): string {
  const s = stripControl(addr).trim();
  if (s.startsWith("//")) {
    return rewriteAuthority(s, "//", 2, true);
  }
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:)(\/\/)?/s.exec(s);
  if (!m) return s;
  if (!m[2]) {
    // Opaque URI (mailto:...): only the scheme folds.
    return m[1].toLowerCase() + s.slice(m[0].length);
  }
  const scheme = m[1].slice(0, -1).toLowerCase();
  return rewriteAuthority(s, m[1].toLowerCase() + "//", m[0].length, isSpecialScheme(scheme));
}

function parseUrlLike(addr: string): URL | null {
  try {
    return addr.startsWith("//") ? new URL(addr, "http://addrcheck.invalid") : new URL(addr);
  } catch {
    return null;
  }
}

// True when the normalized form still points at the same destination:
// same scheme, credentials, and host. The host comparison is
// case-insensitive (RFC 3986 6.2.2.1) but still catches divergent IDNA
// mappings, e.g. a Greek capital sigma at the end of a label that raw
// Unicode lowercasing would turn into final sigma.
function sameDestination(original: string, normalized: string): boolean {
  const a = parseUrlLike(original);
  if (!a) return true;
  const b = parseUrlLike(normalized);
  if (!b) return false;
  return (
    a.protocol === b.protocol &&
    a.username === b.username &&
    a.password === b.password &&
    a.host.toLowerCase() === b.host.toLowerCase()
  );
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
  // (e.g. İ becomes "i" + U+0307, doubling the local-part length) or,
  // for URLs, map a host to a different IDNA destination (e.g. final
  // sigma). Never print a normalized form that the validator itself
  // would reject or that points somewhere else.
  const stillValid =
    kind === "url"
      ? isUrl(normalized) && sameDestination(trimmed, normalized)
      : isEmail(normalized);
  return { verdict, normalized: stillValid ? normalized : null };
}
