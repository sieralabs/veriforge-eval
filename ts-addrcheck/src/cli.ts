import { closeSync, openSync, readSync } from "fs";
import { Format, checkAddress } from "./address";

// A single record larger than this is rejected instead of being
// buffered; addresses are at most 254 bytes, so this is generous.
export const MAX_RECORD_BYTES = 64 * 1024;

export class RecordLimitError extends Error {}

// Stream records (one per line, LF or CRLF terminated) through a
// fixed-size buffer. Framing happens on raw bytes, so the record
// limit is exact for CRLF and multibyte input, and decoding cannot
// make the accounting drift between records. A record longer than
// MAX_RECORD_BYTES fails with a controlled error rather than
// exhausting memory.
function* readRecords(fd: number): Generator<string> {
  const chunk = Buffer.alloc(64 * 1024);
  let pending = Buffer.alloc(0);
  for (;;) {
    const n = readSync(fd, chunk, 0, chunk.length, null);
    if (n === 0) break;
    pending = Buffer.concat([pending, chunk.subarray(0, n)]);
    let nl = pending.indexOf(0x0a);
    while (nl !== -1) {
      // A CR belongs to the terminator, not the payload, so an
      // exactly-64-KiB record passes with either spelling.
      let end = nl;
      if (end > 0 && pending[end - 1] === 0x0d) end -= 1;
      if (end > MAX_RECORD_BYTES) {
        throw new RecordLimitError(
          `a single record exceeds the ${MAX_RECORD_BYTES}-byte limit`
        );
      }
      const line = pending.subarray(0, end).toString("utf8");
      pending = pending.subarray(nl + 1);
      yield line;
      nl = pending.indexOf(0x0a);
    }
    // A pending CR belongs to the eventual terminator, not the
    // payload, so it does not count toward the record limit either.
    let pendingLen = pending.length;
    if (pendingLen > 0 && pending[pendingLen - 1] === 0x0d) pendingLen -= 1;
    if (pendingLen > MAX_RECORD_BYTES) {
      throw new RecordLimitError(
        `a single record exceeds the ${MAX_RECORD_BYTES}-byte limit`
      );
    }
  }
  let tailLen = pending.length;
  if (tailLen > 0 && pending[tailLen - 1] === 0x0d) tailLen -= 1;
  if (tailLen > MAX_RECORD_BYTES) {
    throw new RecordLimitError(
      `a single record exceeds the ${MAX_RECORD_BYTES}-byte limit`
    );
  }
  if (pending.length > 0) {
    const tail = pending.toString("utf8");
    yield tail.endsWith("\r") ? tail.slice(0, -1) : tail;
  }
}

export interface Options {
  input: string | null;
  format: Format;
  normalize: boolean;
  help: boolean;
}

export class UsageError extends Error {}

export function usage(out: NodeJS.WriteStream): void {
  out.write(
    [
      "usage: addrcheck [--input <path>] [--format <email|url|auto>] [--normalize]",
      "",
      "Reads addresses one per line from --input (default: stdin) and",
      "prints a verdict for each: valid email, valid url, or invalid.",
      "",
      "options:",
      "  --input <path>     read addresses from a file instead of stdin",
      "  --format <format>  check every line as email or url only, or auto (default)",
      "  --normalize        also print the normalized form of each address",
      "  -h, --help         show this help",
      "",
      "exit codes: 0 all lines processed, 1 input read failure, 2 usage error",
      ""
    ].join("\n")
  );
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = {
    input: null,
    format: "auto",
    normalize: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    let name = argv[i];
    let value: string | undefined;
    if (name.includes("=")) {
      const eq = name.indexOf("=");
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
    }
    switch (name) {
      case "--input":
        if (value === undefined) {
          if (i + 1 >= argv.length) throw new UsageError("--input requires a path");
          value = argv[++i];
        }
        if (value === "") throw new UsageError("--input requires a nonempty path");
        opts.input = value;
        break;
      case "--format": {
        if (value === undefined) {
          if (i + 1 >= argv.length) throw new UsageError("--format requires a value");
          value = argv[++i];
        }
        if (value !== "email" && value !== "url" && value !== "auto") {
          throw new UsageError(`unknown format '${value}' (expected email, url, or auto)`);
        }
        opts.format = value;
        break;
      }
      case "--normalize":
        if (value !== undefined) throw new UsageError("--normalize does not take a value");
        opts.normalize = true;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        throw new UsageError(`unknown option '${argv[i]}'`);
    }
  }
  return opts;
}

export async function run(argv: string[]): Promise<number> {
  let opts: Options;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`addrcheck: ${e.message}\n`);
      usage(process.stderr);
      return 2;
    }
    throw e;
  }
  if (opts.help) {
    usage(process.stdout);
    return 0;
  }
  if (!opts.input && process.stdin.isTTY) {
    process.stderr.write("addrcheck: no input given and stdin is a terminal\n");
    usage(process.stderr);
    return 2;
  }
  let fd = 0;
  let opened = false;
  if (opts.input) {
    try {
      fd = openSync(opts.input, "r");
      opened = true;
    } catch (e) {
      process.stderr.write(`addrcheck: cannot read input: ${(e as Error).message}\n`);
      return 1;
    }
  }
  try {
    // One verdict per input line. Records stream through a fixed-size
    // buffer, so the batch size does not affect memory use, and reads
    // pause while the output pipe is full.
    for (const line of readRecords(fd)) {
      const r = checkAddress(line, opts.format, opts.normalize);
      let out = `${line} -> ${r.verdict}`;
      if (r.normalized !== null) out += ` | normalized: ${r.normalized}`;
      out += "\n";
      if (!process.stdout.write(out)) {
        await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
      }
    }
  } catch (e) {
    if (e instanceof RecordLimitError) {
      process.stderr.write(`addrcheck: ${e.message}\n`);
    } else {
      process.stderr.write(`addrcheck: cannot read input: ${(e as Error).message}\n`);
    }
    return 1;
  } finally {
    if (opened) closeSync(fd);
  }
  return 0;
}
