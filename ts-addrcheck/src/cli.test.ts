import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, UsageError } from "./cli";

const entry = join(__dirname, "index.js");

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, [entry, ...args], {
    input: input ?? "",
    encoding: "utf8",
  });
}

function tmpFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "addrcheck-"));
  const p = join(dir, "input.txt");
  writeFileSync(p, content, "utf8");
  return p;
}

test("file input: verdicts for a mixed batch", () => {
  const p = tmpFile("user@example.com\nhttps://example.com\nnot an address\n");
  const r = runCli(["--input", p]);
  assert.equal(r.status, 0);
  assert.deepEqual(r.stdout.split("\n"), [
    "user@example.com -> valid email",
    "https://example.com -> valid url",
    "not an address -> invalid",
    "",
  ]);
  rmSync(join(p, ".."), { recursive: true });
});

test("stdin input works without --input", () => {
  const r = runCli([], "https://example.com");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "https://example.com -> valid url\n");
});

test("blank lines get one verdict each and never crash the run", () => {
  const r = runCli([], "\nuser@example.com\n\n");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    " -> invalid (empty)\nuser@example.com -> valid email\n -> invalid (empty)\n"
  );
});

test("empty input produces no output and exits 0", () => {
  const empty = runCli([], "");
  assert.equal(empty.status, 0);
  assert.equal(empty.stdout, "");
  const p = tmpFile("");
  const r = runCli(["--input", p]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  rmSync(join(p, ".."), { recursive: true });
});

test("dangerous schemes are rejected, protocol-relative urls validated", () => {
  const r = runCli([], "javascript:alert(1)\ndata:text/html,<b>x</b>\n//evil.com/x\n//ex ample.com/x\n");
  assert.equal(r.status, 0);
  assert.deepEqual(r.stdout.split("\n"), [
    "javascript:alert(1) -> invalid",
    "data:text/html,<b>x</b> -> invalid",
    "//evil.com/x -> valid url",
    "//ex ample.com/x -> invalid",
    "",
  ]);
});

test("crlf input lines do not leave a carriage return in the output", () => {
  const r = runCli([], "user@example.com\r\nhttps://example.com\r\n");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    "user@example.com -> valid email\nhttps://example.com -> valid url\n"
  );
});

test("an oversized record fails with a controlled error, not exhaustion", () => {
  // Unterminated and terminated oversized records both fail.
  for (const bomb of ["x".repeat(70000), "x".repeat(70000) + "\n", "é".repeat(35000)]) {
    const r = runCli([], bomb);
    assert.equal(r.status, 1, JSON.stringify(bomb.slice(0, 20)));
    assert.match(r.stderr, /exceeds the 65536-byte limit/);
  }
  // A CRLF terminator does not count toward the payload limit.
  const edge = "x".repeat(65536) + "\r\n";
  const edgeOk = runCli([], edge);
  assert.equal(edgeOk.status, 0);
  // ... including a CR that is still pending at end of input.
  const edgeCr = runCli([], "x".repeat(65536) + "\r");
  assert.equal(edgeCr.status, 0);
  // A large batch of normal records still streams through fine.
  const big = "user@example.com\n".repeat(20000);
  const ok = runCli([], big);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.split("\n").length, 20001);
});

test("--normalize prints the normalized form alongside the verdict", () => {
  const r = runCli(["--normalize"], "User.Name@Example.COM");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    "User.Name@Example.COM -> valid email | normalized: user.name@example.com\n"
  );
});

test("--normalize keeps url path case", () => {
  const r = runCli(["--normalize"], "HTTPS://Example.COM/Case");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    "HTTPS://Example.COM/Case -> valid url | normalized: https://example.com/Case\n"
  );
});

test("--format email checks every line as an email only", () => {
  const r = runCli(["--format", "email"], "https://example.com");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "https://example.com -> invalid\n");
});

test("unknown option exits 2 with a message on stderr", () => {
  const r = runCli(["--bogus"], "");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown option '--bogus'/);
});

test("bad --format value exits 2", () => {
  const r = runCli(["--format", "sftp"], "");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown format 'sftp'/);
});

test("empty --input operand exits 2", () => {
  for (const args of [["--input="], ["--input", ""]]) {
    const r = runCli(args, "");
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /nonempty path/);
  }
});

test("missing input file exits 1 with a message on stderr", () => {
  const r = runCli(["--input", "/nonexistent/addresses.txt"], "");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read input/);
});

test("--help exits 0 and prints usage", () => {
  const r = runCli(["--help"], "");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: addrcheck/);
});

test("parseArgs supports --flag=value spelling", () => {
  const opts = parseArgs(["--format=email", "--normalize"]);
  assert.equal(opts.format, "email");
  assert.equal(opts.normalize, true);
});

test("parseArgs rejects a missing --input value", () => {
  assert.throws(() => parseArgs(["--input"]), UsageError);
});
