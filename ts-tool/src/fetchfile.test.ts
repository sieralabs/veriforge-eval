import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
import { spawn } from "node:child_process";

import {
  parseArgs,
  normalizeTarget,
  redactUrl,
  resolveDestination,
  createPartStream,
  UsageError,
  DEFAULT_TIMEOUT_MS,
  MAX_REDIRECTS,
} from "./fetchfile";

const CLI = path.join(__dirname, "fetchfile.js");

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

async function withServer(
  handler: Handler,
  fn: (base: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no server address");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function tmpFile(name: string): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-test-")), name);
}

test("parseArgs requires a url and --output", () => {
  assert.throws(() => parseArgs([]), UsageError);
  assert.throws(() => parseArgs(["http://example.com/f"]), UsageError);
  assert.throws(() => parseArgs(["--output", "out.bin"]), UsageError);
});

test("parseArgs parses flags and applies defaults", () => {
  const opts = parseArgs([
    "http://example.com/f",
    "--output",
    "out.bin",
    "--timeout",
    "5000",
    "--max-bytes",
    "1024",
  ]);
  assert.equal(opts.url, "http://example.com/f");
  assert.equal(opts.output, "out.bin");
  assert.equal(opts.timeoutMs, 5000);
  assert.equal(opts.maxBytes, 1024);

  const defaults = parseArgs(["http://example.com/f", "--output", "-"]);
  assert.equal(defaults.timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(defaults.maxBytes, undefined);
});

test("parseArgs rejects malformed flag values", () => {
  assert.throws(() => parseArgs(["http://e/f", "--output", "o", "--timeout", "abc"]), UsageError);
  assert.throws(() => parseArgs(["http://e/f", "--output", "o", "--timeout", "-5"]), UsageError);
  assert.throws(() => parseArgs(["http://e/f", "--output", "o", "--max-bytes", "0"]), UsageError);
  assert.throws(() => parseArgs(["http://e/f", "--output"]), UsageError);
  assert.throws(() => parseArgs(["http://e/f", "--output", "o", "--nope"]), UsageError);
});

test("parseArgs rejects timeouts beyond the Node timer limit", () => {
  assert.throws(
    () => parseArgs(["http://e/f", "--output", "o", "--timeout", "2147483648"]),
    UsageError
  );
  assert.doesNotThrow(() =>
    parseArgs(["http://e/f", "--output", "o", "--timeout", "2147483647"])
  );
});

test("normalizeTarget accepts http and https URLs", () => {
  assert.equal(normalizeTarget("http://example.com/a").href, "http://example.com/a");
  assert.equal(normalizeTarget("https://user:pass@example.com/a").protocol, "https:");
});

test("normalizeTarget rejects strings that are not URLs", () => {
  assert.throws(() => normalizeTarget("not a url"), UsageError);
  assert.throws(() => normalizeTarget("example.com/file"), UsageError);
  assert.throws(() => normalizeTarget("http"), UsageError);
  assert.throws(() => normalizeTarget("//example.com/x"), UsageError);
});

test("normalizeTarget rejects non-http(s) schemes", () => {
  assert.throws(() => normalizeTarget("file:///etc/passwd"), UsageError);
  assert.throws(() => normalizeTarget("javascript:alert(1)"), UsageError);
  assert.throws(() => normalizeTarget("ftp://example.com/f"), UsageError);
});

test("normalizeTarget rejects credentials over plain http", () => {
  assert.throws(() => normalizeTarget("http://user:pass@example.com/f"), UsageError);
  assert.throws(() => normalizeTarget("http://user@example.com/f"), UsageError);
  assert.doesNotThrow(() => normalizeTarget("https://user:pass@example.com/f"));
});

test("resolveDestination canonicalizes and rejects bad paths", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-dest-"));
  const rel = path.join(dir, "sub", "..", "out.txt");
  assert.equal(resolveDestination(rel), path.join(dir, "out.txt"));
  assert.throws(() => resolveDestination(""), UsageError);
  assert.throws(() => resolveDestination("a\0b"), UsageError);
  assert.throws(() => resolveDestination(dir), UsageError);
  const target = path.join(dir, "real.txt");
  fs.writeFileSync(target, "target");
  fs.symlinkSync(target, path.join(dir, "link.txt"));
  assert.throws(() => resolveDestination(path.join(dir, "link.txt")), UsageError);
});

test("refuses to write through a symlink destination", async () => {
  const body = "payload";
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-symlink-"));
      const target = path.join(dir, "real.txt");
      fs.writeFileSync(target, "target");
      const link = path.join(dir, "link.txt");
      fs.symlinkSync(target, link);
      const r = await runCli([`${base}/file`, "--output", link]);
      assert.equal(r.code, 2);
      assert.ok(r.stderr.includes("symlink"), r.stderr);
      assert.equal(fs.readFileSync(target, "utf8"), "target");
      fs.rmSync(dir, { recursive: true, force: true });
    }
  );
});

test("downloads a file to the output path", async () => {
  const body = "hello fetchfile";
  const out = tmpFile("out.txt");
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(body);
    },
    async (base) => {
      const r = await runCli([`${base}/file`, "--output", out]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), body);
      assert.ok(r.stdout.includes(`${body.length} bytes`), r.stdout);
      assert.ok(r.stdout.includes(`${base}/file`), r.stdout);
    }
  );
});

test("--output - writes the body to stdout and the summary to stderr", async () => {
  const body = "stream me";
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const r = await runCli([`${base}/file`, "--output", "-"]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, body);
      assert.ok(r.stderr.includes("wrote"), r.stderr);
      assert.ok(r.stderr.includes(`${base}/file`), r.stderr);
    }
  );
});

test("follows redirects that stay on the same origin", async () => {
  const body = "final destination";
  await withServer(
    (req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { location: "/middle" });
        res.end();
      } else if (req.url === "/middle") {
        res.writeHead(307, { location: "/final" });
        res.end();
      } else {
        res.writeHead(200);
        res.end(body);
      }
    },
    async (base) => {
      const out = tmpFile("redirected.txt");
      const r = await runCli([`${base}/start`, "--output", out]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), body);
      assert.ok(r.stdout.includes(`${base}/final`), r.stdout);
    }
  );
  assert.equal(MAX_REDIRECTS, 5);
});

test("rejects redirects that leave the original origin", async () => {
  const body = "should not arrive";
  await withServer(
    (req, res) => {
      if (req.url === "/start") {
        // Same server, different hostname: origin mismatch.
        const port = req.socket.localPort as number;
        res.writeHead(302, { location: `http://localhost:${port}/evil` });
        res.end();
      } else {
        res.writeHead(200);
        res.end(body);
      }
    },
    async (base) => {
      const out = tmpFile("cross-origin.txt");
      const r = await runCli([`${base}/start`, "--output", out]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("not allowed"), r.stderr);
      assert.equal(fs.existsSync(out), false);
    }
  );
});

test("rejects redirects to non-http(s) schemes", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { location: "file:///etc/passwd" });
        res.end();
      } else {
        res.writeHead(200);
        res.end("nope");
      }
    },
    async (base) => {
      const out = tmpFile("scheme-redirect.txt");
      const r = await runCli([`${base}/start`, "--output", out]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("unsupported URL scheme"), r.stderr);
      assert.equal(fs.existsSync(out), false);
    }
  );
});

test("fails when the redirect chain exceeds the limit", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/final") {
        res.writeHead(200);
        res.end("done");
      } else {
        const n = Number(req.url?.slice("/hop".length) ?? "0");
        res.writeHead(302, { location: `/hop${n + 1}` });
        res.end();
      }
    },
    async (base) => {
      const out = tmpFile("loop.txt");
      const r = await runCli([`${base}/hop0`, "--output", out]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("too many redirects"), r.stderr);
    }
  );
});

test("times out when the server never responds", async () => {
  await withServer(
    (_req, _res) => {
      // Swallow the request; never write a response.
    },
    async (base) => {
      const out = tmpFile("slow.txt");
      const r = await runCli([`${base}/hang`, "--output", out, "--timeout", "400"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("timed out"), r.stderr);
    }
  );
});

test("a failed download never truncates an existing destination", async () => {
  const body = "x".repeat(1000);
  const out = tmpFile("existing.txt");
  fs.writeFileSync(out, "original content");
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const r = await runCli([`${base}/file`, "--output", out, "--max-bytes", "50"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("--max-bytes"), r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), "original content");
      const leftovers = fs
        .readdirSync(path.dirname(out))
        .filter((f) => f.includes(".part") || f.endsWith(".d"));
      assert.deepEqual(leftovers, []);
    }
  );
});

test("enforces --max-bytes and fails when the body is larger", async () => {
  const body = "x".repeat(1000);
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const out = tmpFile("big.txt");
      const r = await runCli([`${base}/file`, "--output", out, "--max-bytes", "50"]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("--max-bytes"), r.stderr);
      assert.equal(fs.existsSync(out), false);
    }
  );
});

test("allows bodies under --max-bytes", async () => {
  const body = "x".repeat(10);
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const out = tmpFile("small.txt");
      const r = await runCli([`${base}/file`, "--output", out, "--max-bytes", "100"]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), body);
    }
  );
});

test("exits 1 on HTTP error statuses", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(404);
      res.end("nope");
    },
    async (base) => {
      const out = tmpFile("missing.txt");
      const r = await runCli([`${base}/missing`, "--output", out]);
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("HTTP 404"), r.stderr);
    }
  );
});

test("redactUrl strips userinfo from URLs used in output", () => {
  assert.equal(
    redactUrl(new URL("https://user:pass@example.com/f?q=1#frag")).href,
    "https://example.com/f?q=1#frag"
  );
  assert.equal(redactUrl(new URL("http://example.com/f")).href, "http://example.com/f");
});

test("createPartStream stages inside a private directory and skips occupied names", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-stage-"));
  const dest = path.join(dir, "out.bin");
  // Occupy the first predictable staging directory name.
  fs.mkdirSync(path.join(dir, `.out.bin.fetchfile-${process.pid}-0.d`));
  const { out, part, stageDir } = createPartStream(dest);
  assert.ok(stageDir.endsWith(`fetchfile-${process.pid}-1.d`), stageDir);
  assert.equal(path.dirname(part), stageDir);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(stageDir).mode & 0o777, 0o700);
  } else {
    assert.ok(fs.existsSync(stageDir));
  }
  await new Promise<void>((resolve) => out.end(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("createPartStream stages privately and preserves destination modes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-stage-"));
  const dest = path.join(dir, "out.bin");
  // No destination yet: staging defaults to owner-only.
  const first = createPartStream(dest);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(first.part).mode & 0o777, 0o600);
  } else {
    assert.ok(fs.existsSync(first.part));
  }
  await new Promise<void>((resolve) => first.out.end(() => resolve()));
  // Existing destination with stricter bits: staging inherits them.
  fs.writeFileSync(dest, "existing");
  fs.chmodSync(dest, 0o400);
  const second = createPartStream(dest);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(second.part).mode & 0o777, 0o400);
  } else {
    assert.ok(fs.existsSync(second.part));
  }
  await new Promise<void>((resolve) => second.out.end(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("permission tightening during a download is not undone by publication", async () => {
  const out = tmpFile("tighten.txt");
  fs.writeFileSync(out, "old");
  if (process.platform !== "win32") fs.chmodSync(out, 0o644);
  // Hold the response open until the test has observed the staged bytes.
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.write("part ");
      void gate.then(() => res.end("done"));
    },
    async (base) => {
      const run = runCli([`${base}/file`, "--output", out]);
      const dir = path.dirname(out);
      const deadline = Date.now() + 5000;
      let staged = false;
      while (Date.now() < deadline) {
        const entries = fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".d") && fs.existsSync(path.join(dir, f, "data.part")));
        if (entries.length > 0) {
          for (const e of entries) {
            if (fs.statSync(path.join(dir, e, "data.part")).size > 0) staged = true;
          }
        }
        if (staged) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(staged, "staging file never became non-empty");
      // Tighten the destination while the body is still in flight.
      if (process.platform !== "win32") fs.chmodSync(out, 0o600);
      release?.();
      const r = await run;
      assert.equal(r.code, 0, r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), "part done");
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(out).mode & 0o777, 0o600);
      }
    }
  );
});

test("refuses to replace a non-regular destination such as a FIFO", async () => {
  if (process.platform === "win32") return;
  const body = "payload";
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.end(body);
    },
    async (base) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetchfile-fifo-"));
      const fifo = path.join(dir, "pipe");
      const { execSync } = await import("node:child_process");
      execSync(`mkfifo ${JSON.stringify(fifo)}`);
      const r = await runCli([`${base}/file`, "--output", fifo]);
      assert.equal(r.code, 2);
      assert.ok(r.stderr.includes("not a regular file"), r.stderr);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  );
});

test("a destination swapped to a FIFO mid-download is not replaced", async () => {
  if (process.platform === "win32") return;
  const { execSync } = await import("node:child_process");
  const out = tmpFile("swap-fifo.txt");
  fs.writeFileSync(out, "old");
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.write("part ");
      void gate.then(() => res.end("done"));
    },
    async (base) => {
      const run = runCli([`${base}/file`, "--output", out]);
      const dir = path.dirname(out);
      const deadline = Date.now() + 5000;
      let staged = false;
      while (Date.now() < deadline) {
        const entries = fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".d") && fs.existsSync(path.join(dir, f, "data.part")));
        if (entries.length > 0) staged = true;
        if (staged) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(staged, "staging directory never appeared");
      // Replace the regular destination with a FIFO while the body is open.
      fs.unlinkSync(out);
      execSync(`mkfifo ${JSON.stringify(out)}`);
      release?.();
      const r = await run;
      assert.equal(r.code, 1);
      assert.ok(r.stderr.includes("not a regular file"), r.stderr);
      assert.ok(fs.statSync(out).isFIFO(), "the FIFO was replaced");
      fs.rmSync(dir, { recursive: true, force: true });
    }
  );
});

test("a destination removed mid-download is published as a fresh private file", async () => {
  const out = tmpFile("vanishing.txt");
  fs.writeFileSync(out, "old");
  if (process.platform !== "win32") fs.chmodSync(out, 0o644);
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await withServer(
    (_req, res) => {
      res.writeHead(200);
      res.write("part ");
      void gate.then(() => res.end("done"));
    },
    async (base) => {
      const run = runCli([`${base}/file`, "--output", out]);
      const dir = path.dirname(out);
      const deadline = Date.now() + 5000;
      let staged = false;
      while (Date.now() < deadline) {
        const entries = fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".d") && fs.existsSync(path.join(dir, f, "data.part")));
        if (entries.length > 0) staged = true;
        if (staged) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(staged, "staging directory never appeared");
      // Remove the destination while the body is still in flight.
      fs.unlinkSync(out);
      release?.();
      const r = await run;
      assert.equal(r.code, 0, r.stderr);
      assert.equal(fs.readFileSync(out, "utf8"), "part done");
      if (process.platform !== "win32") {
        // Fresh private creation, not the old file's group-readable mode.
        assert.equal(fs.statSync(out).mode & 0o777, 0o600);
      }
    }
  );
});

test("exits 2 on usage errors", async () => {
  const noArgs = await runCli([]);
  assert.equal(noArgs.code, 2);
  assert.ok(noArgs.stderr.includes("usage:"), noArgs.stderr);

  const badFlag = await runCli(["http://example.com/", "--output", "o", "--wat"]);
  assert.equal(badFlag.code, 2);

  const badUrl = await runCli(["not a url", "--output", "o"]);
  assert.equal(badUrl.code, 2);
  assert.ok(badUrl.stderr.includes("invalid URL"), badUrl.stderr);

  const badScheme = await runCli(["file:///etc/passwd", "--output", "o"]);
  assert.equal(badScheme.code, 2);
  assert.ok(badScheme.stderr.includes("unsupported URL scheme"), badScheme.stderr);
});
