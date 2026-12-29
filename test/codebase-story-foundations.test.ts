/** The papers, standards and articles a repository refers to: found in comments and documents, with their titles and the lines they stand on. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex, checkCitation, createMemorySource, type StoryFoundation } from "../shared/codebase/index.js";
import { readFoundations } from "../shared/codebase/story/foundations.js";
import { cleanWords } from "../shared/codebase/plain.js";

const read = async (files: Record<string, string>): Promise<StoryFoundation[]> => {
  const { index, files: texts } = await buildCodebaseIndex(createMemorySource({ name: "harbour", files }));
  const found = readFoundations(index, texts);
  expect(new Set(found.map(({ id }) => id)).size).toBe(found.length);
  expect(found.length).toBeLessThanOrEqual(24);
  for (const { url, title, words, citations } of found) {
    expect(url).toStartWith("https://");
    expect(title === null || (title.length > 0 && title.length <= 200)).toBe(true);
    expect(words.length).toBeLessThanOrEqual(400);
    expect(cleanWords(`${title} ${words}`)).toBe(`${title} ${words}`);
    expect(citations.length).toBeGreaterThan(0);
    expect(citations.length).toBeLessThanOrEqual(6);
    for (const citation of citations) expect(checkCitation(index, citation, texts.get(citation.path))).toEqual({ ok: true, excerptChecked: true });
  }
  return found;
};
/** Foundations of one file of code whose comment is given. */
const inComment = (comment: string, more: Record<string, string> = {}) => read({ "src/tide.ts": `${comment}\nexport const tide = 1;\n`, ...more });
const only = async (found: Promise<StoryFoundation[]>) => { const list = await found; expect(list).toHaveLength(1); return list[0]!; };

describe("standards", () => {
  test("are found by number and by address, once, with the title the publisher gives", async () => {
    const one = await only(inComment("/**\n * Reads a date as RFC 3339 describes it.\n * See https://tools.ietf.org/html/rfc3339#section-5.6 for the grammar.\n */"));
    expect(one).toMatchObject({ id: "rfc:3339", kind: "standard", title: "Date and Time on the Internet: Timestamps", url: "https://www.rfc-editor.org/rfc/rfc3339", words: "Reads a date as RFC 3339 describes it." });
    expect(one.citations.map(({ startLine, endLine }) => [startLine, endLine])).toEqual([[2, 2], [3, 3]]);
  });

  test("of every publisher have an address and an id of their own", async () => {
    const comments = ["Follows PEP 517 for builds of wheels.", "Escapes follow ECMA-48 to the letter.", "Parses hosts as https://url.spec.whatwg.org/#host-parsing says.", "Splits words as UAX #29 describes it.", "Colours as in https://www.w3.org/TR/css-color-4/#lab-colors are kept.", "Follows https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis-15 closely."];
    const found = await read(Object.fromEntries(comments.map((text, at) => [`src/part${at}.ts`, `// ${text}\nexport const part${at} = 1;\n`])));
    expect(Object.fromEntries(found.map(({ id, title }) => [id, title]))).toEqual({
      "pep:517": "A build-system independent format for source trees", "ecma:48": "Control functions for coded character sets", "https://url.spec.whatwg.org/": "URL Standard",
      "https://www.unicode.org/reports/tr29/": "Unicode Text Segmentation", "https://www.w3.org/TR/css-color-4/": null, "rfc:6265": "HTTP State Management Mechanism",
    });
  });

  test("leave out how to write, and what another project calls an RFC", async () => {
    expect(await inComment("// Written after PEP 8. The key words are used as RFC 2119 says.\n// This is Rust RFC 2115 in small.")).toEqual([]);
    expect(await inComment("// Decided in RFC 1042.", { "rfcs/1042-tides.md": "# Tides\n\nWe want tides.\n" })).toEqual([]);
  });
});

describe("papers", () => {
  test("keep the title of a link, of quotation marks, of a list of papers and of BibTeX", async () => {
    const found = await read({
      "src/queue.ts": "/**\n * Michael and Scott.  Simple, Fast, and Practical Non-Blocking and Blocking Concurrent Queue\n * Algorithms.  PODC 1996.  <http://dl.acm.org/citation.cfm?id=248106>\n */\nexport const queue = 1;\n",
      "src/pad.ts": "// - \"Partial Convolution based Padding\" arXiv:1811.11718\nexport const pad = 1;\n",
      "src/attend.ts": "// Attends as [Attention Is All You Need](https://arxiv.org/pdf/1706.03762v5) describes, without the mask.\nexport const attend = 1;\n",
      "README.md": "# Harbour\n\nA <a href=\"https://arxiv.org/abs/2012.12877\">recent paper</a> has shown that small ships learn from large ones.\n\n## Citing\n\n```bibtex\n@article{touvron2020,\n  title = {Training data-efficient image {T}ransformers},\n  eprint = {2012.12877},\n  archivePrefix = {arXiv}\n}\n```\n",
    });
    expect(Object.fromEntries(found.map(({ id, title }) => [id, title]))).toEqual({
      "https://dl.acm.org/citation.cfm?id=248106": "Simple, Fast, and Practical Non-Blocking and Blocking Concurrent Queue Algorithms", "arxiv:1811.11718": "Partial Convolution based Padding", "arxiv:1706.03762": "Attention Is All You Need",
      "arxiv:2012.12877": "Training data-efficient image Transformers",
    });
    expect(found.find(({ id }) => id === "arxiv:2012.12877")).toMatchObject({ kind: "paper", url: "https://arxiv.org/abs/2012.12877", words: "A recent paper has shown that small ships learn from large ones.", citations: [{ path: "README.md", startLine: 3 }, { path: "README.md", startLine: 8, endLine: 12 }] });
    expect(found.find(({ id }) => id.includes("248106"))!.words).toStartWith("Michael and Scott. Simple, Fast");
  });

  test("are cited where a link by reference is used, not where its address stands", async () => {
    const one = await only(inComment("/// The deque of the pool.\n///\n/// It is based on [Dynamic circular work-stealing deque][chase-lev], with fixes for weak memory.\n///\n/// [chase-lev]: https://doi.org/10.1145/1073970.1073974"));
    expect(one).toMatchObject({ id: "doi:10.1145/1073970.1073974", title: "Dynamic circular work-stealing deque", words: "It is based on Dynamic circular work-stealing deque, with fixes for weak memory.", citations: [{ startLine: 3, endLine: 3 }] });
  });

  test("without a name of their own get none, and a link alone under a heading is what the section is about", async () => {
    expect(await only(inComment("// The variance follows the formula in https://arxiv.org/abs/2010.02502 step by step."))).toMatchObject({ title: null, words: "The variance follows the formula in arXiv 2010.02502 step by step." });
    const one = await only(read({ "README.md": "# Harbour\n\nShips.\n\n### Augmenting Self-attention with Persistent Memory\n\nhttps://arxiv.org/abs/1907.01470\n\nProposes to add learned memory before attention. It worked well.\n" }));
    expect(one).toMatchObject({ title: "Augmenting Self-attention with Persistent Memory", words: "Proposes to add learned memory before attention." });
  });
});

describe("articles", () => {
  test("count when a comment gives them as the reason for something", async () => {
    const found = await inComment("// The trick with the mask is explained at https://blog.example-harbour.net/2019/03/masks.html because nobody finds it alone.\n\n// See https://en.wikipedia.org/wiki/Tide_table for the algorithm.\n\n// Try https://status.harbour.net/uptime/today when it is down.");
    expect(found.map(({ id, kind, title }) => [id, kind, title])).toEqual([["https://en.wikipedia.org/wiki/Tide_table", "article", "Tide table"], ["https://blog.example-harbour.net/2019/03/masks.html", "article", null]]);
  });

  test("leave out licences, badges, packages, forges, manuals and addresses that a program is given", async () => {
    expect(await read({
      "README.md": "# Harbour\n\n[![DOI](https://zenodo.org/badge/1.svg)](https://doi.org/10.5281/zenodo.1234567) [![npm](https://img.shields.io/npm/v/harbour)](https://www.npmjs.com/package/harbour)\n\nOpen a paper with `https://arxiv.org/abs/1706.03762`.\n",
      "src/a.ts": "// Licensed as described at https://www.apache.org/licenses/LICENSE-2.0 and explained at https://opensource.org/licenses/MIT\n// The reason is in https://github.com/acme/harbour/issues/12 and the method in https://docs.python.org/3/library/re.html\n// open(\"https://arxiv.org/abs/1706.03762\") and `arxiv:1706.03762` are examples of papers.\nexport const link = \"https://arxiv.org/abs/1810.04805\";\n",
      "test/a.test.ts": "// As RFC 9110 describes.\nexport const x = 1;\n",
    })).toEqual([]);
  });
});

test("the place that says most comes first, and code comes before documents", async () => {
  const one = await only(read({ "README.md": "# Harbour\n\nHarbour is a full implementation of RFC 9110 for ships.\n", "docs/notes.md": "# Notes\n\nSome notes on RFC 9110 and its history.\n", "src/a.ts": "// RFC 9110\nexport const a = 1;\n", "CHANGELOG.md": "# Changelog\n\n- Mention RFC 9110 and RFC 7230 in the log\n" }));
  expect(one.words).toBe("Harbour is a full implementation of RFC 9110 for ships.");
  expect(one.citations.map(({ path }) => path)).toEqual(["README.md", "src/a.ts", "docs/notes.md", "CHANGELOG.md"]);
});

test("whatever stands in comments and documents, what comes out is bounded, clean and true to its lines", async () => {
  const bit = fc.constantFrom("RFC 9110", "https://arxiv.org/abs/1706.03762", "(https://doi.org/10.1145/3368089)", "[A Long Title of Work][x]", "\n[x]: https://arxiv.org/abs/1810.04805\n", "`a <https://www.rfc-editor.org/rfc/rfc7230>`_", "mira@example.com", "ghp_aBcD1234eFgH5678iJkL9012mNoP3456", "\n\n", "\n# Heading of the part\n", "\n- ", "because", "the method of", "\"Quoted Title of Things\"", "(", ")", "[", "]", "`", "<!--", "-->", "\u202e", "@article{a, title={One {B} Two}, eprint={1234.56789}}", "```\n", ". ", "Knuth and Morris.", "1977.", "https://a.net/" + "x".repeat(600));
  await fc.assert(fc.asyncProperty(fc.array(fc.oneof(bit, fc.string({ maxLength: 12 })), { maxLength: 40 }), async (bits) => {
    const text = bits.join(" ");
    await read({ "README.md": text, "src/a.ts": `/*\n${text.replaceAll("*/", "")}\n*/\nexport const a = 1;\n`, "src/b.py": `"""${text.replaceAll('"""', "")}"""\n` });
  }), { numRuns: 60 });
}, 60_000);

test("a hostile document costs no more time than another", async () => {
  const long = 200_000;
  for (const text of ["RFC 9110 ".repeat(long / 9), "[".repeat(long), "[a](".repeat(long / 4), "https://arxiv.org/abs/1706.03762 ".repeat(long / 33), "`a <https://arxiv.org/abs/1706.03762>`_ ".repeat(long / 40), "A and ".repeat(long / 6) + "https://arxiv.org/abs/1706.03762", "\"".repeat(long) + " arXiv:1706.03762", "[a]: https://arxiv.org/abs/1706.03762\n".repeat(long / 38), "@article{a, title={".repeat(long / 19), "(".repeat(long) + "https://arxiv.org/abs/1706.03762"]) {
    const { index, files } = await buildCodebaseIndex(createMemorySource({ name: "harbour", files: { "README.md": text, "src/a.ts": `// ${text.replaceAll("\n", " ").slice(0, 20_000)}\nexport const a = 1;\n` } }));
    const took = () => { const start = performance.now(); readFoundations(index, files); return performance.now() - start; };
    expect([1, 2, 3].some(() => took() < 2000)).toBe(true);
  }
}, 60_000);
