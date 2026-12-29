/** Citations: what is cited can be checked, and nothing else passes. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { checkCitation, citeLines, verifyQuote } from "../shared/codebase/cite.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";

const { index, files } = await buildCodebaseIndex(createMemorySource({ files: NOTES, name: "jotter" }));
const reason = (citation: unknown, text?: string) => { const check = checkCitation(index, citation, text); return check.ok ? check : check.reason; };
const range = fc.constantFrom(...index.files).chain((file) => fc.tuple(fc.integer({ min: 1, max: file.lines }), fc.integer({ min: 1, max: file.lines })).map(([a, b]) => ({ file, startLine: Math.min(a, b), endLine: Math.max(a, b) })));

describe("checkCitation", () => {
  test("accepts every citation made from the indexed text, and only at the place it was made", () => {
    fc.assert(fc.property(range, ({ file, startLine, endLine }) => {
      const text = files.get(file.path)!;
      const cited = citeLines(index, file.path, text, startLine, endLine);
      expect(checkCitation(index, cited, text)).toEqual({ ok: true, excerptChecked: true });
      expect(checkCitation(index, cited, text.replaceAll("\n", "\r\n"))).toEqual({ ok: true, excerptChecked: true });
      expect(checkCitation(index, cited)).toEqual({ ok: true, excerptChecked: false });
      expect(reason({ ...cited, endLine: file.lines + 1 })).toBe("out_of_range");
      expect(reason({ ...cited, sha: "0".repeat(40) })).toBe("other_commit");
      expect(reason({ ...cited, path: `${file.path}.old` })).toBe("unknown_path");
      expect(reason(cited, `${text} `)).toBe("stale_text");
      expect(reason({ ...cited, excerptHash: "0".repeat(16) }, text)).toBe("excerpt_mismatch");
      if (startLine > 1) expect(reason({ ...cited, startLine: startLine - 1 }, text)).toBe("excerpt_mismatch");
    }));
  });

  test("takes what a model may leave out, and compares what it writes", () => {
    const bare = { path: "src/cli.ts", startLine: 7, endLine: 9 };
    expect(reason(bare)).toEqual({ ok: true, excerptChecked: false });
    expect(reason({ ...bare, sha: index.repo.sha.slice(0, 7) })).toEqual({ ok: true, excerptChecked: false });
    const owned = { ...index, repo: { ...index.repo, owner: "octo" } };
    expect(checkCitation(owned, { ...bare, repo: "Octo/Jotter" }).ok).toBe(true);
    expect(checkCitation(owned, { ...bare, repo: "octo/other" })).toEqual({ ok: false, reason: "other_repository", message: "This index is of octo/jotter, not of octo/other." });
    expect(checkCitation(index, { ...bare, endLine: 900 })).toEqual({ ok: false, reason: "out_of_range", message: "`src/cli.ts` has 21 lines, so line 900 does not exist." });
  });

  test("calls anything else malformed", () => {
    for (const value of [null, "src/cli.ts:3", {}, { path: "src/cli.ts" }, { path: "../cli.ts", startLine: 1, endLine: 1 }, { path: "/src/cli.ts", startLine: 1, endLine: 1 },
      { path: "src/cli.ts", startLine: 3, endLine: 2 }, { path: "src/cli.ts", startLine: 0, endLine: 2 }, { path: "src/cli.ts", startLine: 1.5, endLine: 2 },
      { path: "src/cli.ts", startLine: "1", endLine: "2" }, { path: "src/cli.ts", startLine: 1, endLine: 2, sha: "HEAD" }, { path: "src/cli.ts", startLine: 1, endLine: 2, excerptHash: 7 }]) expect(reason(value)).toBe("malformed");
    fc.assert(fc.property(fc.anything(), (value) => { expect(checkCitation(index, value).ok).toBe(false); }));
  });

  test("refuses to cite lines that are not there", () => {
    for (const [from, to] of [[0, 1], [2, 1], [1, 22], [1.5, 2]] as const) expect(() => citeLines(index, "src/cli.ts", files.get("src/cli.ts")!, from, to)).toThrow(RangeError);
  });
});

describe("verifyQuote", () => {
  const text = files.get("src/search/rank.ts")!;

  test("finds code whatever its indentation and line breaks", () => {
    expect(verifyQuote(text, "if (words.has(word)) hits += 1;")).toEqual({ startLine: 11, endLine: 11 });
    expect(verifyQuote(text, "for (const word of query) { if (words.has(word)) hits += 1; }")).toEqual({ startLine: 10, endLine: 12 });
    expect(verifyQuote(text, "\r\n\tfor ( const word of query )\r\n\t{\r\n")).toEqual({ startLine: 10, endLine: 10 });
  });

  test("does not let anything but whitespace differ", () => {
    for (const quote of ["", "  \n ", "if (words.has(word)) hits += 2;", "If (words.has(word))", "constwords", "ret urn hits", "for (const word of query) { ... }"]) expect(verifyQuote(text, quote)).toBeNull();
  });

  test("prefers the match nearest to a line when there are several", () => {
    const repeated = "a();\nb();\na();\nb();\na();\n";
    expect(verifyQuote(repeated, "a();")).toEqual({ startLine: 1, endLine: 1 });
    expect([1, 2, 3, 4, 5, 90].map((near) => verifyQuote(repeated, "a();", { near })!.startLine)).toEqual([1, 1, 3, 3, 5, 5]);
  });

  test("finds any run of lines again after it was reformatted", () => {
    fc.assert(fc.property(range, fc.constantFrom("\n", "\n    ", "\r\n\t", "   \n"), ({ file, startLine, endLine }, glue) => {
      const lines = files.get(file.path)!.split("\n").slice(startLine - 1, endLine);
      const quote = lines.map((line) => line.trim()).join(glue);
      const found = verifyQuote(files.get(file.path)!, quote, { near: startLine });
      if (!quote.trim()) return void expect(found).toBeNull();
      const first = lines.findIndex((line) => line.trim());
      const last = lines.length - 1 - [...lines].reverse().findIndex((line) => line.trim());
      expect(found).toEqual({ startLine: startLine + first, endLine: startLine + last });
    }));
  });
});
