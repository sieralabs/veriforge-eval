import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAddress,
  isEmail,
  isUrl,
  normalizeEmail,
  normalizeUrl,
} from "./address";

test("valid emails pass", () => {
  const valid = [
    "user@example.com",
    "first.last+tag@sub.example.co.uk",
    "user+folder@example.museum",
    "1234567890@example.io",
    "a.b-c_d%e+f@example.travel",
    "café@example.com",
    "usér@sub.example.fr",
    "例え@example.jp",
  ];
  for (const addr of valid) {
    assert.equal(isEmail(addr), true, addr);
    assert.equal(checkAddress(addr).verdict, "valid email", addr);
  }
});

test("invalid emails fail", () => {
  const invalid = [
    "plainaddress",
    "user@",
    "@example.com",
    "user@@example.com",
    "user@example..com",
    "user name@example.com",
    "user@example.com.",
    "user@example",
    "user..name@example.com",
    ".user@example.com",
    "user.@example.com",
    "user@example.com/path",
    "user@example.com?q=1",
    "user@exa%mple.com",
  ];
  for (const addr of invalid) {
    assert.equal(isEmail(addr), false, addr);
    assert.equal(checkAddress(addr, "email").verdict, "invalid", addr);
  }
});

test("email length limits are measured in UTF-8 octets", () => {
  // 33 "é" characters are 33 UTF-16 units but 66 UTF-8 octets, over
  // the 64-octet local-part limit of RFC 5321.
  assert.equal(isEmail("é".repeat(33) + "@example.com"), false);
  assert.equal(isEmail("é".repeat(32) + "@example.com"), true);
});

test("domain labels are limited in their IDNA ASCII form", () => {
  // 32 "é" characters encode to a 37-ASCII-character A-label, well
  // under the 63-octet DNS limit, so the Unicode label is valid
  // even though its raw UTF-8 form is 64 octets.
  assert.equal(isEmail("user@" + "é".repeat(32) + ".com"), true);
  assert.equal(isEmail("user@" + "a".repeat(64) + ".com"), false);
  assert.equal(isEmail("user@" + "a".repeat(63) + ".com"), true);
});

test("punycode domains validate like their decoded forms", () => {
  assert.equal(isEmail("user@пример.рф"), true);
  assert.equal(isEmail("user@xn--e1afmkfd.xn--p1ai"), true);
  assert.equal(checkAddress("user@xn--e1afmkfd.xn--p1ai").verdict, "valid email");
});

test("idna-legal contextual characters stay accepted in domains", () => {
  // U+00B7 is allowed between two letters by the IDNA rules.
  assert.equal(isEmail("user@l·l.cat"), true);
  assert.equal(isEmail("user@xn--ll-0ea.cat"), true);
});

test("empty and blank lines get a clean verdict instead of throwing", () => {
  for (const blank of ["", " ", "\t"]) {
    assert.equal(checkAddress(blank, "auto").verdict, "invalid (empty)", JSON.stringify(blank));
    assert.equal(checkAddress(blank, "email").verdict, "invalid (empty)", JSON.stringify(blank));
    assert.equal(checkAddress(blank, "url").verdict, "invalid (empty)", JSON.stringify(blank));
    const r = checkAddress(blank, "auto", true);
    assert.equal(r.normalized, null);
  }
  assert.equal(isEmail(""), false);
  assert.equal(isUrl(""), false);
});

test("valid urls pass", () => {
  const valid = [
    "https://example.com",
    "http://example.com/path?q=1#frag",
    "https://sub.example.co.uk:8443/a/b",
    "ftp://files.example.org/pub",
    "http://localhost:3000/",
    "https://192.168.1.10:8080/admin",
    "https://[::1]/",
    "//example.com/x",
    "mailto:user@example.com",
    "https://münchen.de/",
    "HTTPS://Example.COM",
  ];
  for (const addr of valid) {
    assert.equal(isUrl(addr), true, addr);
    assert.equal(checkAddress(addr, "url").verdict, "valid url", addr);
  }
});

test("invalid urls fail, including disallowed schemes", () => {
  const invalid = [
    "example.com",
    "https://",
    "https:",
    "https://ex ample.com/",
    "https://example.com:99999/",
    "just some text",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "tel:+15551234567",
    "//ex ample.com/x",
    "mailto:",
    "mailto://[::1",
    "mailto://example.com:99999",
  ];
  for (const addr of invalid) {
    assert.equal(isUrl(addr), false, addr);
    assert.equal(checkAddress(addr, "url").verdict, "invalid", addr);
  }
});

test("emails win over urls in auto mode when there is no scheme", () => {
  assert.equal(checkAddress("user@example.com", "auto").verdict, "valid email");
  assert.equal(checkAddress("https://example.com", "auto").verdict, "valid url");
  assert.equal(checkAddress("not an address", "auto").verdict, "invalid");
});

test("format filtering: email mode rejects urls and url mode rejects emails", () => {
  assert.equal(checkAddress("https://example.com", "email").verdict, "invalid");
  assert.equal(checkAddress("user@example.com", "email").verdict, "valid email");
  assert.equal(checkAddress("user@example.com", "url").verdict, "invalid");
  assert.equal(checkAddress("https://example.com", "url").verdict, "valid url");
});

test("email normalization lowercases and trims, keeping unicode letters", () => {
  assert.equal(normalizeEmail("  User.Name@Example.COM  "), "user.name@example.com");
  assert.equal(normalizeEmail("  Café@Example.COM  "), "café@example.com");
  const r = checkAddress("Café@Example.COM", "auto", true);
  assert.equal(r.verdict, "valid email");
  assert.equal(r.normalized, "café@example.com");
});

test("normalized addresses stay valid: unicode lowercasing round-trips", () => {
  // İ lowercases to "i" + U+0307 (combining dot above).
  const r = checkAddress("İ@example.com", "auto", true);
  assert.equal(r.verdict, "valid email");
  assert.equal(isEmail(r.normalized as string), true);
  assert.equal(normalizeEmail("İ@BÜYÜK.example"), "i̇@büyük.example");
});

test("normalized forms that would exceed the length limits are omitted", () => {
  // 30 İ characters fit the 64-octet local part, but their
  // lowercased form (i + combining dot each) needs 90 octets and is
  // no longer a valid email.
  const addr = "İ".repeat(30) + "@example.com";
  assert.equal(isEmail(addr), true);
  const r = checkAddress(addr, "auto", true);
  assert.equal(r.verdict, "valid email");
  assert.equal(r.normalized, null);
});

test("url normalization keeps path, query, and fragment case", () => {
  assert.equal(normalizeUrl("HTTPS://Example.COM/"), "https://example.com");
  assert.equal(
    normalizeUrl("HTTPS://Example.COM/Case?Key=AbC#Section"),
    "https://example.com/Case?Key=AbC#Section"
  );
  assert.equal(normalizeUrl("https://example.com/a/"), "https://example.com/a/");
  assert.equal(normalizeUrl("//Example.COM/X"), "//example.com/X");
  assert.equal(normalizeUrl("mailto:User@Example.com"), "mailto:User@Example.com");
});

test("url normalization treats a backslash as a path separator", () => {
  // WHATWG URL parsing: "https://Example.com\Case" has path "/Case".
  assert.equal(isUrl("https://Example.com\\Case"), true);
  assert.equal(normalizeUrl("https://Example.com\\Case"), "https://example.com\\Case");
  assert.equal(normalizeUrl("https://Example.com\\Case?Q=1"), "https://example.com\\Case?Q=1");
});

test("url normalization preserves userinfo case, folds only the host", () => {
  assert.equal(isUrl("https://User:Pass@Example.COM/Case"), true);
  assert.equal(
    normalizeUrl("https://User:Pass@Example.COM/Case"),
    "https://User:Pass@example.com/Case"
  );
  assert.equal(normalizeUrl("//User@Example.COM/X"), "//User@example.com/X");
});

test("non-special schemes do not treat a backslash as an authority end", () => {
  // For ftps (not a WHATWG special scheme) the backslash is part of
  // the userinfo, so credentials keep their case.
  assert.equal(isUrl("ftps://User\\Name@Example.com/x"), true);
  assert.equal(
    normalizeUrl("ftps://User\\Name@Example.com/x"),
    "ftps://User\\Name@example.com/x"
  );
});

test("normalized urls that would map to a different host are omitted", () => {
  // Raw Unicode lowercasing turns a capital sigma at the end of the
  // host into final sigma, which the IDNA parser maps to a different
  // host: the normalized form is omitted.
  const r = checkAddress("http://ΟΔΟΣ", "auto", true);
  assert.equal(r.verdict, "valid url");
  assert.equal(r.normalized, null);
  // When the sigma is followed by another label, lowercasing agrees
  // with the parser and the normalized form is kept.
  const ok = checkAddress("https://ΟΔΟΣ.com/Case", "auto", true);
  assert.equal(ok.verdict, "valid url");
  assert.equal(ok.normalized, "https://οδοσ.com/Case");
});
