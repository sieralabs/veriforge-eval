import * as fs from "fs";
import { isatty } from "node:tty";
import { buildUrl, CASE_NAMES, CaseName, convertCase } from "./case";

export interface RunOptions {
  /** Returns piped stdin text, or undefined when no stdin is available. */
  stdin?: () => string | undefined;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function readStdin(): string | undefined {
  // Check the file descriptor directly; touching process.stdin would
  // initialize the stream handle and can make a synchronous read of a
  // still-open pipe fail with EAGAIN.
  if (isatty(0)) {
    return undefined;
  }
  return fs.readFileSync(0, "utf8");
}

function fail(message: string): RunResult {
  return { code: 1, stdout: "", stderr: message + "\n" };
}

/**
 * Runs the CLI against the given arguments. Returns the exit code and the
 * captured stdout/stderr instead of writing to the process streams, so the
 * behavior is testable.
 */
export function run(argv: string[], options: RunOptions = {}): RunResult {
  const readInput = options.stdin ?? readStdin;

  let caseName: CaseName | undefined;
  let urlBase: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--case") {
      const value = argv[++i];
      if (value === undefined) {
        return fail(
          `error: --case requires a value (${CASE_NAMES.join(", ")})`
        );
      }
      caseName = value as CaseName;
    } else if (arg.startsWith("--case=")) {
      caseName = arg.slice("--case=".length) as CaseName;
    } else if (arg === "--url") {
      const value = argv[++i];
      if (value === undefined) {
        return fail("error: --url requires a value");
      }
      urlBase = value;
    } else if (arg.startsWith("--url=")) {
      urlBase = arg.slice("--url=".length);
    } else if (arg.startsWith("--")) {
      return fail(`error: unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (caseName !== undefined && !CASE_NAMES.includes(caseName)) {
    return fail(
      `error: unknown case "${caseName}" (expected one of: ${CASE_NAMES.join(", ")})`
    );
  }

  const input = positional.length > 0 ? positional.join(" ") : readInput();
  if (input === undefined || input.trim() === "") {
    return fail(
      "error: no input given; pass text as an argument or pipe it via stdin"
    );
  }

  const text = input.trim();
  const slug = convertCase(text, caseName ?? "kebab");
  if (slug === "") {
    return fail("error: input contains no convertible words");
  }
  const output = urlBase !== undefined ? buildUrl(urlBase, slug) : slug;
  return { code: 0, stdout: output + "\n", stderr: "" };
}
