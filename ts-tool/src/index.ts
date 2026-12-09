import { readFileSync, writeFileSync } from "node:fs";
import { markdownToHtml } from "./markdown";

interface CliArgs {
  input: string | null;
  output: string | null;
}

export function parseArgs(argv: string[]): CliArgs {
  let input: string | null = null;
  let output: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--input") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error("Missing value for --input");
      }
      input = value;
      i++;
    } else if (arg.startsWith("--input=")) {
      input = arg.slice("--input=".length);
    } else if (arg === "--output") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error("Missing value for --output");
      }
      output = value;
      i++;
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(
        "USAGE",
      );
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if ((input !== null && input === "") || (output !== null && output === "")) {
    throw new Error("Empty value for --input/--output");
  }
  return { input, output };
}

const USAGE = "Usage: node dist/src/index.js [--input <md>] [--output <html>]\n";

function readStdin(): string {
  return readFileSync(0, "utf-8");
}

export function run(argv: string[]): number {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "USAGE") {
      process.stdout.write(USAGE);
      return 0;
    }
    process.stderr.write(`Error: ${message}\n${USAGE}`);
    return 1;
  }

  try {
    const markdown =
      args.input !== null ? readFileSync(args.input, "utf-8") : readStdin();
    const html = markdownToHtml(markdown);
    if (args.output !== null) {
      writeFileSync(args.output, html, "utf-8");
    } else {
      process.stdout.write(html);
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}
