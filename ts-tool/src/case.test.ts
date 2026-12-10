import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildUrl, convertCase, splitWords } from "./case";
import { run } from "./index";

describe("splitWords", () => {
  it("splits on spaces and punctuation", () => {
    assert.deepEqual(splitWords("hello world"), ["hello", "world"]);
    assert.deepEqual(splitWords("foo--bar__baz  qux"), [
      "foo",
      "bar",
      "baz",
      "qux",
    ]);
  });

  it("splits camelCase, PascalCase, and acronyms", () => {
    assert.deepEqual(splitWords("helloWorld"), ["hello", "world"]);
    assert.deepEqual(splitWords("HelloWorld"), ["hello", "world"]);
    assert.deepEqual(splitWords("HTTPServer"), ["http", "server"]);
    assert.deepEqual(splitWords("parseHTTPResponse"), [
      "parse",
      "http",
      "response",
    ]);
  });

  it("keeps digits with their words", () => {
    assert.deepEqual(splitWords("v2 release notes"), [
      "v2",
      "release",
      "notes",
    ]);
    assert.deepEqual(splitWords("V2 release notes"), [
      "v2",
      "release",
      "notes",
    ]);
  });

  it("returns an empty array when there are no words", () => {
    assert.deepEqual(splitWords(""), []);
    assert.deepEqual(splitWords("!!!"), []);
  });
});

describe("convertCase", () => {
  it("converts to kebab-case", () => {
    assert.equal(convertCase("Hello World", "kebab"), "hello-world");
    assert.equal(convertCase("helloWorld", "kebab"), "hello-world");
    assert.equal(convertCase("HTTP server", "kebab"), "http-server");
    assert.equal(convertCase("hello_world", "kebab"), "hello-world");
    assert.equal(convertCase("Release v2 Notes", "kebab"), "release-v2-notes");
  });

  it("converts to snake_case", () => {
    assert.equal(convertCase("Hello World", "snake"), "hello_world");
    assert.equal(convertCase("helloWorld", "snake"), "hello_world");
    assert.equal(convertCase("HTTP server", "snake"), "http_server");
  });

  it("converts to camelCase", () => {
    assert.equal(convertCase("hello world", "camel"), "helloWorld");
    assert.equal(convertCase("HTTP server", "camel"), "httpServer");
    assert.equal(convertCase("release v2 notes", "camel"), "releaseV2Notes");
  });

  it("converts to PascalCase", () => {
    assert.equal(convertCase("hello world", "pascal"), "HelloWorld");
    assert.equal(convertCase("HTTP server", "pascal"), "HttpServer");
    assert.equal(convertCase("release v2 notes", "pascal"), "ReleaseV2Notes");
  });

  it("normalizes punctuation separators to the case separator", () => {
    assert.equal(convertCase("hello-world", "snake"), "hello_world");
    assert.equal(convertCase("hello-world", "camel"), "helloWorld");
    assert.equal(convertCase("foo--bar__baz", "kebab"), "foo-bar-baz");
  });

  it("drops leading and trailing punctuation", () => {
    assert.equal(convertCase("!Hello, World!", "kebab"), "hello-world");
    assert.equal(convertCase("  Hello  World  ", "kebab"), "hello-world");
  });

  it("returns an empty string when there are no words", () => {
    assert.equal(convertCase("!!!", "kebab"), "");
  });

  it("throws for an unknown case", () => {
    assert.throws(
      () => convertCase("hello", "bogus" as never),
      /unknown case/
    );
  });
});

describe("buildUrl", () => {
  it("appends the slug to the base", () => {
    assert.equal(
      buildUrl("https://example.com", "getting-started"),
      "https://example.com/getting-started"
    );
    assert.equal(
      buildUrl("https://example.com/docs", "hello-world"),
      "https://example.com/docs/hello-world"
    );
  });
});

describe("run (CLI)", () => {
  it("defaults to kebab-case", () => {
    const result = run(["Hello World"]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "hello-world\n");
  });

  it("honors --case", () => {
    const result = run(["--case", "snake", "Hello World"]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "hello_world\n");
  });

  it("honors --url and prints the URL instead of the slug", () => {
    const result = run(["--url", "https://example.com", "Getting Started"]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "https://example.com/getting-started\n");
  });

  it("rejects an unknown case with exit code 1 and a stderr message", () => {
    const result = run(["--case", "bogus", "hello"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unknown case "bogus"/);
  });

  it("rejects missing input with exit code 1 and a stderr message", () => {
    const result = run([], { stdin: () => undefined });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no input given/);
  });

  it("rejects empty and whitespace-only input with the missing-input error", () => {
    const empty = run([""]);
    assert.equal(empty.code, 1);
    assert.match(empty.stderr, /no input given/);
    const blank = run(["   "]);
    assert.equal(blank.code, 1);
    assert.match(blank.stderr, /no input given/);
  });

  it("rejects input without convertible words with a stderr message", () => {
    const result = run(["!!!"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no convertible words/);
  });

  it("reads the text from stdin when no positional text is given", () => {
    const result = run(["--case", "camel"], { stdin: () => "hello world\n" });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "helloWorld\n");
  });

  it("rejects an unknown flag", () => {
    const result = run(["--bogus", "hello"]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /unknown flag: --bogus/);
  });
});
