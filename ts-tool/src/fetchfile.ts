#!/usr/bin/env node
// fetchfile — download a file from a URL to a local path (or stdout).
//
// Usage: fetchfile <url> --output <path> [--timeout <ms>] [--max-bytes <n>]
// Exit codes: 0 success, 1 download/HTTP error, 2 bad flags/usage.

import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";

export class UsageError extends Error {}
export class DownloadError extends Error {}

export interface Options {
  url: string;
  output: string;
  timeoutMs: number;
  maxBytes?: number;
}

export interface DownloadResult {
  bytes: number;
  finalUrl: string;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_REDIRECTS = 5;

const USAGE =
  "usage: fetchfile <url> --output <path> [--timeout <ms>] [--max-bytes <n>]";

function parsePositiveInt(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new UsageError(`${flag} expects a positive integer, got "${raw}"`);
  }
  return n;
}

export function parseArgs(argv: string[]): Options {
  let url: string | undefined;
  let output: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let maxBytes: number | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--output") {
      const value = argv[++i];
      if (value === undefined) throw new UsageError("--output expects a value");
      output = value;
    } else if (arg === "--timeout") {
      const value = argv[++i];
      if (value === undefined) throw new UsageError("--timeout expects a value");
      timeoutMs = parsePositiveInt("--timeout", value);
    } else if (arg === "--max-bytes") {
      const value = argv[++i];
      if (value === undefined) {
        throw new UsageError("--max-bytes expects a value");
      }
      maxBytes = parsePositiveInt("--max-bytes", value);
    } else if (arg.startsWith("--")) {
      throw new UsageError(`unknown flag: ${arg}`);
    } else if (url === undefined) {
      url = arg;
    } else {
      throw new UsageError(`unexpected argument: ${arg}`);
    }
  }

  if (url === undefined) throw new UsageError(USAGE);
  if (output === undefined) {
    throw new UsageError(`${USAGE}\n--output is required`);
  }
  return { url, output, timeoutMs, maxBytes };
}

// Accept anything URL-shaped. The protocol-relative form "//host/path" is
// completed with an "http:" prefix so the request layer can parse it.
export function normalizeTarget(raw: string): URL {
  if (!raw.includes("://") && !raw.startsWith("//")) {
    throw new UsageError(`invalid URL: "${raw}"`);
  }
  try {
    return new URL(raw);
  } catch {
    if (raw.startsWith("//")) return new URL(`http:${raw}`);
    throw new UsageError(`invalid URL: "${raw}"`);
  }
}

function isRedirect(status: number): boolean {
  return (
    status === 301 || status === 302 || status === 303 || status === 307 || status === 308
  );
}

function openStream(target: URL, deadline: number): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new DownloadError("request timed out"));
      return;
    }
    // https for https:, http for everything else.
    const lib = target.protocol === "https:" ? https : http;
    let req: http.ClientRequest | undefined;
    let settled = false;
    const timer = setTimeout(() => {
      req?.destroy(new DownloadError("request timed out"));
    }, remaining);
    const done = (err: Error | null, res?: http.IncomingMessage): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err !== null || res === undefined) reject(err ?? new DownloadError("request failed"));
      else resolve(res);
    };
    try {
      req = lib.request(
        target,
        {
          method: "GET",
          agent: false,
          headers: { "user-agent": "fetchfile/1.0" },
        },
        (res) => done(null, res)
      );
    } catch (err) {
      done(new DownloadError(`cannot fetch ${target.href}: ${(err as Error).message}`));
      return;
    }
    req.on("error", (err) => {
      done(err instanceof DownloadError ? err : new DownloadError(err.message));
    });
    req.end();
  });
}

function consumeBody(
  res: http.IncomingMessage,
  finalUrl: string,
  opts: Options,
  deadline: number
): Promise<DownloadResult> {
  return new Promise((resolve, reject) => {
    const maxBytes = opts.maxBytes;
    const toStdout = opts.output === "-";
    const out: NodeJS.WritableStream = toStdout
      ? process.stdout
      : fs.createWriteStream(opts.output);
    let bytes = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.destroy();
      if (!toStdout) (out as fs.WriteStream).destroy();
      reject(err);
    };

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      fail(new DownloadError("request timed out"));
      return;
    }
    const timer = setTimeout(() => fail(new DownloadError("request timed out")), remaining);

    if (!toStdout) {
      (out as fs.WriteStream).on("error", (err) =>
        fail(new DownloadError(`cannot write ${opts.output}: ${err.message}`))
      );
    }

    res.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (maxBytes !== undefined && bytes > maxBytes) {
        fail(new DownloadError(`response exceeds --max-bytes limit of ${maxBytes} bytes`));
        return;
      }
      if (!out.write(chunk)) {
        res.pause();
        out.once("drain", () => res.resume());
      }
    });
    res.on("end", () => {
      if (settled) return;
      if (toStdout) {
        settled = true;
        clearTimeout(timer);
        resolve({ bytes, finalUrl });
      } else {
        (out as fs.WriteStream).end(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ bytes, finalUrl });
        });
      }
    });
    res.on("error", (err) => fail(new DownloadError(err.message)));
  });
}

export async function download(opts: Options): Promise<DownloadResult> {
  const deadline = Date.now() + opts.timeoutMs;
  let target = normalizeTarget(opts.url);

  for (let hops = 0; ; hops++) {
    const res = await openStream(target, deadline);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;

    if (isRedirect(status)) {
      if (location === undefined) {
        res.destroy();
        throw new DownloadError(`HTTP ${status} redirect without Location header`);
      }
      if (hops >= MAX_REDIRECTS) {
        res.destroy();
        throw new DownloadError(`too many redirects (max ${MAX_REDIRECTS})`);
      }
      // Resolve the next hop relative to the current URL and continue.
      const next = new URL(location, target);
      res.resume();
      target = next;
      continue;
    }

    if (status < 200 || status >= 300) {
      res.resume();
      throw new DownloadError(`HTTP ${status}`);
    }

    return await consumeBody(res, target.href, opts, deadline);
  }
}

export async function main(argv: string[]): Promise<number> {
  let opts: Options;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`fetchfile: ${err.message}\n`);
      return 2;
    }
    throw err;
  }

  try {
    const { bytes, finalUrl } = await download(opts);
    const dest = opts.output === "-" ? "stdout" : opts.output;
    const line = `wrote ${bytes} bytes to ${dest} from ${finalUrl}\n`;
    if (opts.output === "-") process.stderr.write(line);
    else process.stdout.write(line);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`fetchfile: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`fetchfile: ${msg}\n`);
    return 1;
  }
}

if (typeof require !== "undefined" && require.main === module) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
