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

test("normalizeTarget accepts http and https URLs", () => {
  assert.equal(normalizeTarget("http://example.com/a").href, "http://example.com/a");
  assert.equal(normalizeTarget("https://example.com/a").protocol, "https:");
});

test("normalizeTarget rejects strings that are not URLs", () => {
  assert.throws(() => normalizeTarget("not a url"), UsageError);
  assert.throws(() => normalizeTarget("example.com/file"), UsageError);
  assert.throws(() => normalizeTarget("http"), UsageError);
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

test("follows redirects up to the limit on the same host", async () => {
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

test("exits 2 on usage errors", async () => {
  const noArgs = await runCli([]);
  assert.equal(noArgs.code, 2);
  assert.ok(noArgs.stderr.includes("usage:"), noArgs.stderr);

  const badFlag = await runCli(["http://example.com/", "--output", "o", "--wat"]);
  assert.equal(badFlag.code, 2);

  const badUrl = await runCli(["not a url", "--output", "o"]);
  assert.equal(badUrl.code, 2);
  assert.ok(badUrl.stderr.includes("invalid URL"), badUrl.stderr);
});
