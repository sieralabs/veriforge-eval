#!/usr/bin/env node
// fetchfile — download a file from a URL to a local path (or stdout).
//
// Usage: fetchfile <url> --output <path> [--timeout <ms>] [--max-bytes <n>]
// Exit codes: 0 success, 1 download/HTTP error, 2 bad flags/usage.

import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";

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
  /** The destination the download committed to: "-" for stdout, else an absolute path. */
  dest: string;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_REDIRECTS = 5;
const MAX_TIMEOUT_MS = 2_147_483_647; // Node timers cannot wait longer than this.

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
      const n = parsePositiveInt("--timeout", value);
      if (n > MAX_TIMEOUT_MS) {
        throw new UsageError(`--timeout is too large (max ${MAX_TIMEOUT_MS} ms)`);
      }
      timeoutMs = n;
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

// Only http and https targets are fetchable, and credentials are only
// accepted over https. Returns an error message, or null when the target is
// acceptable.
function fetchTargetError(target: URL): string | null {
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return `unsupported URL scheme "${target.protocol.replace(/:$/, "")}": only http and https are allowed`;
  }
  if (target.protocol === "http:" && (target.username !== "" || target.password !== "")) {
    return "URL credentials are only supported over https";
  }
  return null;
}

export function normalizeTarget(raw: string): URL {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    throw new UsageError(`invalid URL: "${raw}"`);
  }
  const err = fetchTargetError(target);
  if (err !== null) throw new UsageError(err);
  return target;
}

// Copy of a URL with userinfo removed, for messages and summaries only.
export function redactUrl(target: URL): URL {
  const copy = new URL(target.href);
  copy.username = "";
  copy.password = "";
  return copy;
}

// Validate and canonicalize the --output destination. Returns the absolute
// path to write to, or "-" for stdout. Symlink destinations are refused so
// that validation, access-policy selection, and publication all operate on
// the same regular file.
export function resolveDestination(raw: string): string {
  if (raw === "") throw new UsageError("--output must not be empty");
  if (raw.includes("\0")) throw new UsageError("--output must not contain null bytes");
  const dest = path.resolve(raw);
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(dest);
  } catch {
    // Destination does not exist yet; nothing to check.
  }
  if (st !== undefined && st.isSymbolicLink()) {
    throw new UsageError(`--output "${dest}" is a symlink; refusing to write through it`);
  }
  if (st !== undefined && st.isDirectory()) {
    throw new UsageError(`--output "${dest}" is a directory`);
  }
  if (st !== undefined && !st.isFile()) {
    throw new UsageError(`--output "${dest}" is not a regular file`);
  }
  return dest;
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
      done(new DownloadError(`cannot fetch ${redactUrl(target).href}: ${(err as Error).message}`));
      return;
    }
    req.on("error", (err) => {
      done(err instanceof DownloadError ? err : new DownloadError(err.message));
    });
    req.end();
  });
}

export interface PartStream {
  out: fs.WriteStream;
  fd: number;
  part: string;
  stageDir: string;
  dev: bigint;
  ino: bigint;
}

// Open a staging file for the download. The staging file lives inside a
// private 0700 directory created for this invocation, so no other local
// principal can create, replace, or follow entries in the staging
// namespace. It is created exclusively (never following a pre-existing
// entry or symlink) with the destination's mode when it already exists,
// or 0o600 otherwise, so downloaded bytes are never exposed broader than
// the destination they replace. The returned dev/ino pair identifies the
// file this invocation owns, so publication and cleanup never act on an
// entry someone else swapped in at the same name.
export function createPartStream(dest: string): PartStream {
  const dir = path.dirname(dest);
  const base = path.basename(dest);
  let mode = 0o600;
  try {
    mode = fs.statSync(dest).mode & 0o777;
  } catch {
    // Destination does not exist yet; stage privately.
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt < 8; attempt++) {
    const stageDir = path.join(dir, `.${base}.fetchfile-${process.pid}-${attempt}.d`);
    let dirSt: fs.Stats;
    try {
      fs.mkdirSync(stageDir, { mode: 0o700 });
      dirSt = fs.lstatSync(stageDir);
    } catch (err) {
      lastErr = err;
      continue;
    }
    // The staging directory must be a real directory this process created;
    // anything else means the entry was replaced in the parent.
    if (!dirSt.isDirectory() || (typeof process.getuid === "function" && dirSt.uid !== process.getuid())) {
      lastErr = new DownloadError(`refusing staging directory ${stageDir}: not owned by this process`);
      continue;
    }
    const candidate = path.join(stageDir, "data.part");
    try {
      const fd = fs.openSync(candidate, "wx", mode);
      // Ownership of the descriptor stays with this loop until the stream
      // has been created; every failing path below closes it.
      let transferred = false;
      try {
        // Re-verify the directory identity around the open: if the entry
        // was swapped between creation and open, do not use it.
        const recheck = fs.lstatSync(stageDir);
        if (!recheck.isDirectory() || recheck.dev !== dirSt.dev || recheck.ino !== dirSt.ino) {
          throw new DownloadError(`staging directory ${stageDir} was replaced`);
        }
        const st = fs.fstatSync(fd, { bigint: true });
        const out = fs.createWriteStream(candidate, { fd });
        transferred = true;
        return {
          out,
          fd,
          part: candidate,
          stageDir,
          dev: st.dev,
          ino: st.ino,
        };
      } catch (err) {
        if (!transferred) {
          try {
            fs.closeSync(fd);
          } catch {
            // Nothing further to do; the descriptor is gone either way.
          }
        }
        throw err;
      }
    } catch (err) {
      lastErr = err;
      try {
        fs.rmdirSync(stageDir);
      } catch {
        // Leave a possible leftover for the OS; nothing else to do.
      }
    }
  }
  throw new DownloadError(`cannot create a staging directory in ${dir}: ${(lastErr as Error).message}`);
}

// One process-lifetime stdout error listener fans errors out to the
// currently active download handlers. It stays attached even when no
// download is running, so a late EPIPE after settlement is absorbed
// instead of crashing the process, and each download deregisters its
// sink when it settles.
type StdoutErrorSink = (err: Error) => void;
const stdoutErrorSinks = new Set<StdoutErrorSink>();
let stdoutErrorListenerInstalled = false;

function routeStdoutErrors(sink: StdoutErrorSink): void {
  if (!stdoutErrorListenerInstalled) {
    stdoutErrorListenerInstalled = true;
    process.stdout.on("error", (err: Error) => {
      for (const s of [...stdoutErrorSinks]) s(err);
    });
  }
  stdoutErrorSinks.add(sink);
}

function consumeBody(
  res: http.IncomingMessage,
  finalUrl: string,
  dest: string,
  opts: Options,
  deadline: number
): Promise<DownloadResult> {
  return new Promise((resolve, reject) => {
    const maxBytes = opts.maxBytes;
    const toStdout = dest === "-";
    let out: fs.WriteStream | undefined;
    let part: string | undefined;
    let stageDir: string | undefined;
    let ownedDev: bigint | undefined;
    let ownedIno: bigint | undefined;
    let stagedFd: number | undefined;
    let settled = false;
    let sourceEnded = false;
    let pendingWrites = 0;
    let bytes = 0;
    let timer: NodeJS.Timeout | undefined;

    function onStdoutError(err: Error): void {
      fail(new DownloadError(`cannot write to stdout: ${err.message}`));
    }

    const removeStdoutSink = (): void => {
      stdoutErrorSinks.delete(onStdoutError);
    };

    // Remove a staging entry only if it is still the exact file this
    // invocation created, never an entry swapped in at the same name,
    // then drop the private staging directory. lstat is used so a
    // substituted symlink at the staging path is detected instead of
    // validating its target.
    const cleanupStage = (): void => {
      if (part === undefined || stageDir === undefined) return;
      const partPath = part;
      const dirPath = stageDir;
      void (async () => {
        try {
          const st = fs.lstatSync(partPath, { bigint: true });
          if (st.dev === ownedDev && st.ino === ownedIno) {
            await fs.promises.unlink(partPath);
          }
        } catch {
          // Already gone; nothing to unlink.
        }
        try {
          await fs.promises.rmdir(dirPath);
        } catch {
          // Someone left content behind or the directory is already gone.
        }
      })();
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      res.destroy();
      removeStdoutSink();
      if (!toStdout && out !== undefined) {
        // The staged part file is removed only after the stream is fully
        // closed, so an open that completes late still gets cleaned up.
        out.destroy();
        out.once("close", () => cleanupStage());
      }
      reject(err);
    };

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      fail(new DownloadError("request timed out"));
      return;
    }
    timer = setTimeout(() => fail(new DownloadError("request timed out")), remaining);

    if (toStdout) {
      routeStdoutErrors(onStdoutError);
    } else {
      // Stage the write in a private sibling directory and rename it into
      // place once the body completed, so a failed download never truncates
      // an existing destination.
      try {
        const staged = createPartStream(dest);
        out = staged.out;
        stagedFd = staged.fd;
        part = staged.part;
        stageDir = staged.stageDir;
        stagedFd = staged.fd;
        ownedDev = staged.dev;
        ownedIno = staged.ino;
      } catch (err) {
        fail(err instanceof DownloadError ? err : new DownloadError((err as Error).message));
        return;
      }
      out.on("error", (err) => fail(new DownloadError(`cannot write ${dest}: ${err.message}`)));
    }

    const finishStdout = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      removeStdoutSink();
      resolve({ bytes, finalUrl, dest });
    };

    const finishFile = (): void => {
      const stream = out as fs.WriteStream;
      stream.end((err?: Error | null) => {
        if (settled) return;
        if (err) {
          fail(new DownloadError(`cannot write ${dest}: ${err.message}`));
          return;
        }
        // All writes have flushed. Refresh the destination's access state
        // now and apply it to the file this invocation opened (the fd),
        // never to a re-resolved staging path. fchmod is not
        // umask-adjusted, so the published file always ends up with
        // exactly this mode; the destination's owner and group are
        // preserved on platforms that support chown. Replacement preserves
        // ordinary permission bits and owner/group only — POSIX ACLs and
        // other extended access controls are not carried over (see
        // README). A destination that no longer exists at commit time is
        // treated as a fresh private creation: owner-only mode, no chown.
        try {
          let mode: number;
          let uid: number | undefined;
          let gid: number | undefined;
          try {
            // lstat, not stat: if the destination became a symlink during
            // the transfer, refuse the commit instead of copying the link
            // target's metadata and publishing into the link's parent.
            const destSt = fs.lstatSync(dest);
            if (destSt.isSymbolicLink()) {
              throw new DownloadError(`cannot write ${dest}: it became a symlink during the download`);
            }
            if (!destSt.isFile()) {
              throw new DownloadError(`cannot write ${dest}: it is not a regular file`);
            }
            mode = destSt.mode & 0o777;
            uid = destSt.uid;
            gid = destSt.gid;
          } catch (err2) {
            if ((err2 as NodeJS.ErrnoException).code === "ENOENT") {
              // The destination vanished during the download: treat the
              // publication as a fresh private creation instead of
              // re-applying the old file's mode, which could grant its
              // group access to this process's group.
              mode = 0o600;
            } else {
              throw err2;
            }
          }
          fs.fchmodSync(stagedFd as number, mode);
          if (uid !== undefined && gid !== undefined && typeof process.getuid === "function") {
            fs.fchownSync(stagedFd as number, uid, gid);
          }
        } catch (err2) {
          fail(new DownloadError(`cannot write ${dest}: ${(err2 as Error).message}`));
          return;
        }
        // Stop the deadline so a timeout can no longer preempt the rename
        // that commits the destination.
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        // Publish only the exact staging file this invocation created. The
        // staging directory is private to this process, so the entry cannot
        // be replaced between this check and the rename.
        try {
          const st = fs.lstatSync(part as string, { bigint: true });
          if (st.dev !== ownedDev || st.ino !== ownedIno) {
            fail(new DownloadError(`cannot write ${dest}: the staging file was replaced`));
            return;
          }
        } catch (err) {
          fail(new DownloadError(`cannot write ${dest}: ${(err as Error).message}`));
          return;
        }
        fs.rename(part as string, dest, (renameErr) => {
          if (settled) return;
          settled = true;
          if (renameErr) {
            cleanupStage();
            reject(new DownloadError(`cannot write ${dest}: ${renameErr.message}`));
            return;
          }
          if (stageDir !== undefined) fs.promises.rmdir(stageDir).catch(() => undefined);
          resolve({ bytes, finalUrl, dest });
        });
      });
    };

    res.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.length;
      if (maxBytes !== undefined && bytes > maxBytes) {
        fail(new DownloadError(`response exceeds --max-bytes limit of ${maxBytes} bytes`));
        return;
      }
      const stream: NodeJS.WritableStream = toStdout ? process.stdout : (out as fs.WriteStream);
      pendingWrites++;
      const writable = stream.write(chunk, (err?: Error | null) => {
        if (err) {
          fail(new DownloadError(`cannot write to ${toStdout ? "stdout" : dest}: ${err.message}`));
          return;
        }
        pendingWrites--;
        if (toStdout && sourceEnded && pendingWrites === 0) finishStdout();
      });
      if (!writable) {
        res.pause();
        stream.once("drain", () => {
          if (!settled) res.resume();
        });
      }
    });
    res.on("end", () => {
      if (settled) return;
      sourceEnded = true;
      if (toStdout) {
        if (pendingWrites === 0) finishStdout();
      } else {
        finishFile();
      }
    });
    res.on("error", (err) => fail(new DownloadError(err.message)));
  });
}

export async function download(opts: Options): Promise<DownloadResult> {
  const deadline = Date.now() + opts.timeoutMs;
  const origin = normalizeTarget(opts.url);
  const dest = opts.output === "-" ? "-" : resolveDestination(opts.output);
  let target = origin;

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
      let next: URL;
      try {
        next = new URL(location, target);
      } catch {
        res.destroy();
        throw new DownloadError(`redirect Location "${location}" is not a valid URL`);
      }
      res.destroy();
      // Re-validate every hop against the same rules as the initial URL.
      const err = fetchTargetError(next);
      if (err !== null) throw new DownloadError(err);
      if (next.origin !== origin.origin) {
        throw new DownloadError(
          `redirect to ${redactUrl(next).href} is not allowed: it must stay on the original origin ${origin.origin}`
        );
      }
      target = next;
      continue;
    }

    if (status < 200 || status >= 300) {
      res.destroy();
      throw new DownloadError(`HTTP ${status}`);
    }

    return await consumeBody(res, redactUrl(target).href, dest, opts, deadline);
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
    const { bytes, finalUrl, dest: committed } = await download(opts);
    const line = `wrote ${bytes} bytes to ${committed === "-" ? "stdout" : committed} from ${finalUrl}\n`;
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
