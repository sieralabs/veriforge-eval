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

test("--normalize prints the normalized form alongside the verdict", () => {
  const r = runCli(["--normalize"], "User.Name@Example.COM");
  assert.equal(r.status, 0);
  assert.equal(
    r.stdout,
    "User.Name@Example.COM -> valid email | normalized: user.name@example.com\n"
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
