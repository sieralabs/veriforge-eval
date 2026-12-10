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
  ];
  for (const addr of valid) {
    assert.equal(isEmail(addr), true, addr);
    assert.equal(checkAddress(addr).verdict, "valid email", addr);
  }
});

test("invalid emails fail", () => {
  const invalid = [
    "",
    "plainaddress",
    "user@",
    "@example.com",
    "user@@example.com",
    "user@example..com",
    "user name@example.com",
    "user@example.com.",
    "user@example",
  ];
  for (const addr of invalid) {
    assert.equal(isEmail(addr), false, addr);
    assert.equal(checkAddress(addr, "email").verdict, "invalid", addr);
  }
});

test("valid urls pass", () => {
  const valid = [
    "https://example.com",
    "http://example.com/path?q=1#frag",
    "https://sub.example.co.uk:8443/a/b",
    "ftp://files.example.org/pub",
    "http://localhost:3000/",
    "https://192.168.1.10:8080/admin",
    "//example.com/x",
    "mailto:user@example.com",
  ];
  for (const addr of valid) {
    assert.equal(isUrl(addr), true, addr);
    assert.equal(checkAddress(addr, "url").verdict, "valid url", addr);
  }
});

test("invalid urls fail", () => {
  const invalid = [
    "example.com",
    "https://",
    "https://ex ample.com/",
    "http://ex_ample.com/",
    "just some text",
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

test("normalization lowercases and trims", () => {
  assert.equal(normalizeEmail("  User.Name@Example.COM  "), "user.name@example.com");
  assert.equal(normalizeUrl("HTTPS://Example.COM/"), "https://example.com");
  assert.equal(normalizeUrl("https://example.com/a/"), "https://example.com/a/");
  const r = checkAddress("User.Name@Example.COM", "auto", true);
  assert.equal(r.verdict, "valid email");
  assert.equal(r.normalized, "user.name@example.com");
});

test("whitespace-only input is invalid, not a crash", () => {
  assert.equal(checkAddress("   ", "email").verdict, "invalid");
  assert.equal(checkAddress("   ", "url").verdict, "invalid");
});
