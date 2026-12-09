import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, markdownToHtml, parseInline } from "../src/markdown";
import { parseArgs } from "../src/index";

describe("headings", () => {
  test("h1 heading", () => {
    assert.equal(markdownToHtml("# Hello\n"), "<h1>Hello</h1>\n");
  });
  test("all heading levels h1-h6", () => {
    assert.equal(markdownToHtml("## H2\n"), "<h2>H2</h2>\n");
    assert.equal(markdownToHtml("### H3\n"), "<h3>H3</h3>\n");
    assert.equal(markdownToHtml("#### H4\n"), "<h4>H4</h4>\n");
    assert.equal(markdownToHtml("##### H5\n"), "<h5>H5</h5>\n");
    assert.equal(markdownToHtml("###### H6\n"), "<h6>H6</h6>\n");
  });
  test("seven hashes is not a heading", () => {
    assert.equal(markdownToHtml("####### Nope\n"), "<p>####### Nope</p>\n");
  });
  test("heading without space is a paragraph", () => {
    assert.equal(markdownToHtml("#Nope\n"), "<p>#Nope</p>\n");
  });
  test("heading with inline formatting", () => {
    assert.equal(
      markdownToHtml("# A **bold** title\n"),
      "<h1>A <strong>bold</strong> title</h1>\n",
    );
  });
  test("heading closing hashes are stripped", () => {
    assert.equal(markdownToHtml("## Title ##\n"), "<h2>Title</h2>\n");
  });
  test("empty heading", () => {
    assert.equal(markdownToHtml("#\n"), "<h1></h1>\n");
  });
});

describe("paragraphs", () => {
  test("simple paragraph", () => {
    assert.equal(markdownToHtml("Hello world\n"), "<p>Hello world</p>\n");
  });
  test("multi-line paragraph joins with space", () => {
    assert.equal(
      markdownToHtml("line one\nline two\n"),
      "<p>line one line two</p>\n",
    );
  });
  test("blank line separates paragraphs", () => {
    assert.equal(
      markdownToHtml("first\n\nsecond\n"),
      "<p>first</p>\n<p>second</p>\n",
    );
  });
  test("empty input produces empty output", () => {
    assert.equal(markdownToHtml(""), "");
    assert.equal(markdownToHtml("\n\n"), "");
  });
});

describe("inline formatting", () => {
  test("bold", () => {
    assert.equal(markdownToHtml("a **bold** b\n"), "<p>a <strong>bold</strong> b</p>\n");
  });
  test("italic", () => {
    assert.equal(markdownToHtml("a *italic* b\n"), "<p>a <em>italic</em> b</p>\n");
  });
  test("inline code", () => {
    assert.equal(
      markdownToHtml("run `npm test` now\n"),
      "<p>run <code>npm test</code> now</p>\n",
    );
  });
  test("link", () => {
    assert.equal(
      markdownToHtml("[text](https://example.com)\n"),
      '<p><a href="https://example.com">text</a></p>\n',
    );
  });
  test("link with bold text", () => {
    assert.equal(
      markdownToHtml("[**bold**](https://example.com)\n"),
      '<p><a href="https://example.com"><strong>bold</strong></a></p>\n',
    );
  });
  test("bold containing italic", () => {
    assert.equal(
      markdownToHtml("**bold and *italic* inside**\n"),
      "<p><strong>bold and <em>italic</em> inside</strong></p>\n",
    );
  });
  test("italic inside bold via triple star", () => {
    assert.equal(
      markdownToHtml("***both***\n"),
      "<p><strong><em>both</em></strong></p>\n",
    );
  });
  test("inline code content is not parsed for formatting", () => {
    assert.equal(
      markdownToHtml("`**not bold**`\n"),
      "<p><code>**not bold**</code></p>\n",
    );
  });
  test("unterminated bold is literal", () => {
    assert.equal(markdownToHtml("a **b\n"), "<p>a **b</p>\n");
  });
  test("spaced asterisks are not emphasis", () => {
    assert.equal(markdownToHtml("2 * 3 * 4\n"), "<p>2 * 3 * 4</p>\n");
  });
  test("link url with parentheses", () => {
    assert.equal(
      markdownToHtml("[wiki](https://example.com/Foo_(bar))\n"),
      '<p><a href="https://example.com/Foo_(bar)">wiki</a></p>\n',
    );
  });
  test("link url is attribute-escaped", () => {
    assert.equal(
      markdownToHtml('[x](https://example.com/?a="b")\n'),
      '<p><a href="https://example.com/?a=&quot;b&quot;">x</a></p>\n',
    );
  });
});

describe("html escaping", () => {
  test("escapeHtml escapes all five characters", () => {
    assert.equal(
      escapeHtml(`<a href="x">&'`),
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;",
    );
  });
  test("angle brackets in text are escaped", () => {
    assert.equal(
      markdownToHtml("<script>alert(1)</script>\n"),
      "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n",
    );
  });
  test("ampersand and quotes in text are escaped", () => {
    assert.equal(
      markdownToHtml(`a & "b" 'c'\n`),
      "<p>a &amp; &quot;b&quot; &#39;c&#39;</p>\n",
    );
  });
  test("inline code escapes html", () => {
    assert.equal(
      markdownToHtml("`<b>&` \n"),
      "<p><code>&lt;b&gt;&amp;</code></p>\n",
    );
  });
});

describe("lists", () => {
  test("unordered list", () => {
    assert.equal(
      markdownToHtml("- one\n- two\n"),
      "<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n",
    );
  });
  test("unordered list with star marker is not required but dash works", () => {
    assert.equal(
      markdownToHtml("- a\n\npara\n"),
      "<ul>\n<li>a</li>\n</ul>\n<p>para</p>\n",
    );
  });
  test("ordered list", () => {
    assert.equal(
      markdownToHtml("1. one\n2. two\n"),
      "<ol>\n<li>one</li>\n<li>two</li>\n</ol>\n",
    );
  });
  test("ordered list starting at 3 keeps start attr", () => {
    assert.equal(
      markdownToHtml("3. three\n4. four\n"),
      '<ol start="3">\n<li>three</li>\n<li>four</li>\n</ol>\n',
    );
  });
  test("bold inside a list item (nested inline formatting)", () => {
    assert.equal(
      markdownToHtml("- **important** item\n"),
      "<ul>\n<li><strong>important</strong> item</li>\n</ul>\n",
    );
  });
  test("italic and code and link inside list items", () => {
    assert.equal(
      markdownToHtml("- *it* and `code` and [x](https://e.com)\n"),
      '<ul>\n<li><em>it</em> and <code>code</code> and <a href="https://e.com">x</a></li>\n</ul>\n',
    );
  });
  test("html escaping inside list item", () => {
    assert.equal(
      markdownToHtml("- <b>not bold html</b>\n"),
      "<ul>\n<li>&lt;b&gt;not bold html&lt;/b&gt;</li>\n</ul>\n",
    );
  });
});

describe("fenced code blocks", () => {
  test("basic fenced block", () => {
    assert.equal(
      markdownToHtml("```\ncode line\n```\n"),
      "<pre><code>code line\n</code></pre>\n",
    );
  });
  test("fenced block escapes html and keeps inner markup literal", () => {
    assert.equal(
      markdownToHtml("```\n<b>**x**</b>\n```\n"),
      "<pre><code>&lt;b&gt;**x**&lt;/b&gt;\n</code></pre>\n",
    );
  });
  test("fenced block with info string", () => {
    assert.equal(
      markdownToHtml("```ts\nconst x = 1;\n```\n"),
      "<pre><code>const x = 1;\n</code></pre>\n",
    );
  });
  test("unterminated fenced block runs to EOF", () => {
    assert.equal(
      markdownToHtml("```\ncode\n"),
      "<pre><code>code\n</code></pre>\n",
    );
  });
  test("empty fenced block", () => {
    assert.equal(markdownToHtml("```\n```\n"), "<pre><code></code></pre>\n");
  });
});

describe("edge and document cases", () => {
  test("javascript: link url is neutralised", () => {
    assert.equal(
      markdownToHtml("[click](javascript:alert(1))\n"),
      '<p><a href="#">click</a></p>\n',
    );
  });
  test("javascript: with mixed case is neutralised", () => {
    assert.equal(
      markdownToHtml("[click](JaVaScRiPt:alert(1))\n"),
      '<p><a href="#">click</a></p>\n',
    );
  });
  test("data: link url is neutralised", () => {
    assert.equal(
      markdownToHtml("[x](data:text/html;base64,abcd)\n"),
      '<p><a href="#">x</a></p>\n',
    );
  });
  test("relative link is preserved", () => {
    assert.equal(
      markdownToHtml("[x](/docs/page)\n"),
      '<p><a href="/docs/page">x</a></p>\n',
    );
  });
  test("crlf line endings are handled", () => {
    assert.equal(
      markdownToHtml("# Hi\r\n\r\npara\r\n"),
      "<h1>Hi</h1>\n<p>para</p>\n",
    );
  });
  test("full document", () => {
    const md = [
      "# Title",
      "",
      "Some **bold** and *italic* text with `code`.",
      "",
      "- item one",
      "- item **two**",
      "",
      "1. first",
      "2. second",
      "",
      "```",
      "x < y",
      "```",
      "",
    ].join("\n");
    const expected = [
      "<h1>Title</h1>",
      "<p>Some <strong>bold</strong> and <em>italic</em> text with <code>code</code>.</p>",
      "<ul>",
      "<li>item one</li>",
      "<li>item <strong>two</strong></li>",
      "</ul>",
      "<ol>",
      "<li>first</li>",
      "<li>second</li>",
      "</ol>",
      "<pre><code>x &lt; y",
      "</code></pre>",
      "",
    ].join("\n");
    assert.equal(markdownToHtml(md), expected);
  });
  test("parseInline standalone", () => {
    assert.equal(parseInline("**a** *b* `c`"), "<strong>a</strong> <em>b</em> <code>c</code>");
  });
});

describe("cli args", () => {
  test("parseArgs defaults to stdin/stdout", () => {
    assert.deepEqual(parseArgs([]), { input: null, output: null });
  });
  test("parseArgs reads --input and --output", () => {
    assert.deepEqual(parseArgs(["--input", "a.md", "--output", "b.html"]), {
      input: "a.md",
      output: "b.html",
    });
  });
  test("parseArgs supports --flag=value form", () => {
    assert.deepEqual(parseArgs(["--input=a.md"]), { input: "a.md", output: null });
  });
  test("parseArgs rejects unknown argument", () => {
    assert.throws(() => parseArgs(["--bogus"]));
    assert.throws(() => parseArgs(["file.md"]));
  });
  test("parseArgs rejects missing value", () => {
    assert.throws(() => parseArgs(["--input"]));
  });
});

describe("review regressions", () => {
  test("fenced block keeps a backtick line with trailing text inside a triple-backtick block", () => {
    assert.equal(
      markdownToHtml("```\n```ts\nconst x = 1;\n```\nAfter.\n"),
      "<pre><code>```ts\nconst x = 1;\n</code></pre>\n<p>After.</p>\n",
    );
  });
  test("four-backtick opener keeps a triple-backtick line and following code literal", () => {
    assert.equal(
      markdownToHtml("````\n```\n# literal\n````\nAfter\n"),
      "<pre><code>```\n# literal\n</code></pre>\n<p>After</p>\n",
    );
  });
  test("closing fence longer than the opener still closes", () => {
    assert.equal(
      markdownToHtml("```\ncode\n````\nAfter\n"),
      "<pre><code>code\n</code></pre>\n<p>After</p>\n",
    );
  });
  test("asterisks inside an inline code span do not close bold", () => {
    assert.equal(
      markdownToHtml("**a `**` b**\n"),
      "<p><strong>a <code>**</code> b</strong></p>\n",
    );
    assert.equal(
      markdownToHtml("**Use `**` here**\n"),
      "<p><strong>Use <code>**</code> here</strong></p>\n",
    );
  });
  test("italic containing nested bold keeps the bold intact", () => {
    assert.equal(
      markdownToHtml("*a **b** c*\n"),
      "<p><em>a <strong>b</strong> c</em></p>\n",
    );
    assert.equal(
      markdownToHtml("*read **this** first*\n"),
      "<p><em>read <strong>this</strong> first</em></p>\n",
    );
  });
  test("asterisk in a link destination does not close surrounding emphasis", () => {
    assert.equal(
      markdownToHtml("**a [x](https://e.com/*) b**\n"),
      '<p><strong>a <a href="https://e.com/*">x</a> b</strong></p>\n',
    );
  });
  test("link label with a code span containing a bracket", () => {
    assert.equal(
      markdownToHtml("[Use `arr[0]`](/docs)\n"),
      '<p><a href="/docs">Use <code>arr[0]</code></a></p>\n',
    );
  });
  test("link label with nested brackets", () => {
    assert.equal(
      markdownToHtml("[API [v2]](/docs)\n"),
      '<p><a href="/docs">API [v2]</a></p>\n',
    );
  });
  test("failed link attempts in a long whitespace-free run stay literal and finish quickly", () => {
    const input = "[x](".repeat(5000);
    const started = Date.now();
    const html = markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
    assert.equal(html, `<p>${input}</p>\n`);
  });
  test("incomplete link still renders as literal text", () => {
    assert.equal(markdownToHtml("[x](\n"), "<p>[x](</p>\n");
    assert.equal(markdownToHtml("[x](https://e.com\n"), "<p>[x](https://e.com</p>\n");
  });
});

describe("second review regressions", () => {
  test("unmatched backtick run stays literal instead of retrying inside the run", () => {
    assert.equal(parseInline("``a`"), "``a`");
    assert.equal(markdownToHtml("``a`\n"), "<p>``a`</p>\n");
  });
  test("matched double-backtick code span still works", () => {
    assert.equal(markdownToHtml("``code ` tick``\n"), "<p><code>code ` tick</code></p>\n");
  });
  test("nested link inside a link label is rendered as literal text", () => {
    assert.equal(
      markdownToHtml("[outer [inner](/i)](/o)\n"),
      '<p><a href="/o">outer [inner](/i)</a></p>\n',
    );
  });
  test("nested link inside bold inside a link label stays literal", () => {
    assert.equal(
      markdownToHtml("[outer **[inner](/i)**](/o)\n"),
      '<p><a href="/o">outer <strong>[inner](/i)</strong></a></p>\n',
    );
  });
  test("deeply nested brackets do not overflow the stack", () => {
    const input = "[x".repeat(5000) + "z" + "](/u)".repeat(5000) + "\n";
    const html = markdownToHtml(input);
    assert.ok(html.startsWith("<p>"));
    assert.ok(!html.includes("Maximum call stack"));
  });
  test("UTF-8 BOM before a fence does not truncate the block at a blank line", () => {
    assert.equal(
      markdownToHtml("\uFEFF```\nfirst\n\n# literal\n```\n"),
      "<pre><code>first\n\n# literal\n</code></pre>\n",
    );
  });
  test("emphasis search over many failed link attempts stays fast", () => {
    const input = "**" + "[x](".repeat(8000);
    const started = Date.now();
    markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
  });
  test("many unmatched bracket openers stay fast", () => {
    const input = "[x".repeat(20000);
    const started = Date.now();
    const html = markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
    assert.equal(html, `<p>${input}</p>\n`);
  });
});

describe("third review regressions", () => {
  test("many unmatched emphasis openers stay fast and literal", () => {
    const input = "*a ".repeat(20000);
    const started = Date.now();
    const html = markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
    assert.equal(html, `<p>${input.trimEnd()}</p>\n`);
  });
  test("many unmatched bold openers stay fast", () => {
    const input = "**a ".repeat(10000);
    const started = Date.now();
    markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
  });
  test("bracket runs with unmatched backtick runs stay fast", () => {
    let input = "";
    for (let k = 0; k < 20; k++) {
      input += "[".repeat(1000) + "`".repeat((k % 200) + 1) + "x";
    }
    const started = Date.now();
    markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
  });
  test("short label with a matched code span still renders as a link", () => {
    assert.equal(
      markdownToHtml("[Use `arr[0]`](/docs)\n"),
      '<p><a href="/docs">Use <code>arr[0]</code></a></p>\n',
    );
  });
});

describe("fourth review regressions", () => {
  test("code span beyond the label scan budget does not produce a link", () => {
    const input = "[" + "`" + "](/u)" + "x".repeat(2100) + "`" + "\n";
    const html = markdownToHtml(input);
    assert.ok(!html.includes("<a "), `expected no anchor, got: ${html.slice(0, 120)}`);
    assert.ok(html.includes("<code>"), "expected the code span to be preserved as code");
    assert.ok(html.includes("](/u)"), "expected the span content to be preserved");
  });
  test("emphasis search with unmatched backtick runs stays fast", () => {
    const input =
      "*a ".repeat(600) +
      Array.from({ length: 60 }, (_, k) => "`".repeat(k + 1) + "x").join("") +
      "x".repeat(20000);
    const started = Date.now();
    markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
  });
});

describe("fifth review regressions", () => {
  test("short link with an unmatched backtick and long suffix still renders", () => {
    const html = markdownToHtml("[a `b](/u)" + "x".repeat(2100) + "\n");
    assert.ok(html.startsWith('<p><a href="/u">a `b</a>'), html.slice(0, 120));
  });
  test("short emphasis with an unmatched backtick and long suffix still renders", () => {
    const html = markdownToHtml("**a `b**" + "x".repeat(2100) + "\n");
    assert.ok(html.startsWith("<p><strong>a `b</strong>"), html.slice(0, 120));
  });
  test("bracket lookahead inside emphasis searches stays fast", () => {
    const input = "*a [ ".repeat(20000);
    const started = Date.now();
    markdownToHtml(input);
    assert.ok(Date.now() - started < 5000, "conversion took too long");
  });
});

describe("sixth review regressions", () => {
  test("code spans inside sliced emphasis render with correct content", () => {
    assert.equal(parseInline("`a`*`bcd`*"), "<code>a</code><em><code>bcd</code></em>");
  });
  test("long matched code span renders as code and is not a link", () => {
    const input = "[" + "`" + "](/u)" + "x".repeat(2100) + "`" + "\n";
    const html = markdownToHtml(input);
    assert.ok(!html.includes("<a "));
    assert.ok(html.includes("<code>](/u)"));
  });
});

describe("seventh review regressions", () => {
  test("backtick run truncated by the scan limit is not accepted as a closer", () => {
    const input = "[" + "`" + "x".repeat(1997) + "``";
    const html = parseInline(input);
    assert.ok(!html.includes("<code>"), "truncated run must not produce a code element");
    assert.equal(parseInline("`x``"), "`x``");
    assert.equal(parseInline("`x`"), "<code>x</code>");
  });
});
