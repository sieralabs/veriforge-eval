import { readFileSync } from "fs";
import { Format, checkAddress } from "./address";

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

export function run(argv: string[]): number {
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
  let raw: string;
  try {
    raw = opts.input ? readFileSync(opts.input, "utf8") : readFileSync(0, "utf8");
  } catch (e) {
    process.stderr.write(`addrcheck: cannot read input: ${(e as Error).message}\n`);
    return 1;
  }
  // One verdict per input line. Split on LF or CRLF so Windows-style
  // terminators do not leave a stray carriage return in the record,
  // and drop only the element after the final terminator so blank
  // records at the boundaries are preserved.
  const lines = raw.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const r = checkAddress(line, opts.format, opts.normalize);
    process.stdout.write(`${line} -> ${r.verdict}`);
    if (r.normalized !== null) process.stdout.write(` | normalized: ${r.normalized}`);
    process.stdout.write("\n");
  }
  return 0;
}
