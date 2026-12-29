/** Searching an indexed repository: by name, by word, by what a comment says and by the text itself. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { searchCodebase } from "../shared/codebase/search.js";
import { createMemorySource } from "../shared/codebase/source.js";
import type { CodebaseIndex, FileTexts, SearchResult } from "../shared/codebase/types.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

const build = (files: Readonly<Record<string, string>>) => buildCodebaseIndex(createMemorySource({ files, name: "jotter" }));
const notes = await build(NOTES);
const find = (query: string, limit?: number) => searchCodebase(notes.index, query, { files: notes.files, ...(limit !== undefined && { limit }) });
const where = ({ path, symbol }: SearchResult) => symbol ? `${path} ${symbol}` : path;

/** What must hold of any list of results. */
function check(index: CodebaseIndex, results: readonly SearchResult[], files?: FileTexts): void {
  const seen = new Set<string>();
  results.forEach((result, at) => {
    const file = index.files.find(({ path }) => path === result.path)!;
    expect(result.startLine).toBeGreaterThanOrEqual(1);
    expect(result.endLine).toBeGreaterThanOrEqual(result.startLine);
    expect(result.endLine).toBeLessThanOrEqual(file.lines);
    expect(result.score).toBeGreaterThan(0);
    if (at) expect(result.score).toBeLessThanOrEqual(results[at - 1]!.score);
    expect(result.preview).not.toMatch(/[\n\r]|undefined|\[object/);
    expect(result.preview.length).toBeLessThanOrEqual(400);
    const key = JSON.stringify([result.path, result.startLine, result.endLine, result.symbol]);
    expect(seen.has(key)).toBe(false);
    seen.add(key);
  });
  if (files) for (const { path } of results) expect(files.has(path)).toBe(true);
}

describe("finding by name", () => {
  test("puts the declaration of an exact name first, with its whole range", () => {
    const [first, ...rest] = find("rankNotes");
    expect(first).toEqual({ path: "src/search/rank.ts", symbol: "rankNotes", startLine: expect.any(Number), endLine: expect.any(Number), score: expect.any(Number), preview: "function rankNotes(notes: Note[], query: string[], now = Date.now()): Note[]" });
    const lines = NOTES["src/search/rank.ts"]!.split("\n");
    expect(lines[first!.startLine - 1]).toStartWith("export function rankNotes(");
    expect(lines[first!.endLine - 1]).toBe("}");
    // Then the places that use it.
    expect(rest.slice(0, 2).map(where)).toContain("src/notebook.ts Notebook.find");
  });

  test("does not mind how a name is written", () => {
    for (const query of ["rank notes", "rank_notes", "RankNotes", "rank-notes", "ranked note", "rankNotes()", "`rankNotes`"]) expect([query, where(find(query)[0]!)]).toEqual([query, "src/search/rank.ts rankNotes"]);
    for (const query of ["Notebook.open", "Notebook::open", "Notebook#open"]) expect([query, where(find(query)[0]!)]).toEqual([query, "src/notebook.ts Notebook.open"]);
    expect(where(find("notebook")[0]!)).toBe("src/notebook.ts Notebook");
  });

  test("finds a file by its path or its name", () => {
    for (const query of ["src/search/rank.ts", "rank.ts", "./src/search/rank.ts"]) expect(find(query)[0]).toMatchObject({ path: "src/search/rank.ts", startLine: 1 });
    expect(find("format.md")[0]).toMatchObject({ path: "docs/format.md", startLine: 1 });
  });

  test("still leads to a declaration that a trimmed index left out", () => {
    const trimmed: CodebaseIndex = { ...notes.index, files: notes.index.files.map((file) => ({ ...file, symbols: file.symbols.filter(({ name }) => name !== "scoreNote") })) };
    const line = NOTES["src/search/rank.ts"]!.split("\n").findIndex((text) => text.includes("function scoreNote")) + 1;
    const [first] = searchCodebase(trimmed, "scoreNote", { files: notes.files });
    expect(first).toMatchObject({ path: "src/search/rank.ts", preview: NOTES["src/search/rank.ts"]!.split("\n")[line - 1]!.trim() });
    expect(first!.startLine).toBeLessThanOrEqual(line);
    expect(first!.endLine).toBeGreaterThanOrEqual(line);
  });
});

describe("finding by words", () => {
  test("reads a question in whole words", () => {
    expect(where(find("how are notes written to disk")[0]!)).toBe("src/store/file.ts writeNotes");
    expect(find("where does it read the command line").slice(0, 2).map(where)).toContain("src/options.ts readOptions");
  });

  test("finds what a comment says and shows the comment", () => {
    const [first] = find("exit code");
    expect(first).toMatchObject({ path: "src/cli.ts", symbol: "main", preview: "Run one command and return the exit code." });
  });

  test("finds a message by its text and shows its line", () => {
    const [first] = find("This note is too long.");
    expect(first).toMatchObject({ path: "src/notebook.ts", symbol: "Notebook.add", preview: "if (text.length > MAX_LENGTH) throw new Error(\"This note is too long.\");" });
  });

  test("knows the endings and the short forms of a word, and does not take one word for another", async () => {
    const { index, files } = await build({
      "src/a.ts": "export function checkAuth(cfg: string) {\n  return cfg;\n}\n",
      "src/b.ts": "export function parseQueries(text: string) {\n  return text;\n}\n",
      "src/c.ts": "/** Name of the author. */\nexport const author = 1;\n",
      "src/d.ts": "export function isNot(value: boolean) {\n  return !value;\n}\n",
      "src/e.ts": "export const filename = 'x';\n",
    });
    const paths = (query: string) => searchCodebase(index, query, { files }).map(({ path }) => path);
    expect(paths("authentication")).toEqual(["src/a.ts"]);
    expect(paths("configuration")).toEqual(["src/a.ts"]);
    expect(paths("parser for a query")[0]).toBe("src/b.ts");
    expect(paths("parsed query")[0]).toBe("src/b.ts");
    expect(paths("notes")).toEqual([]);
    expect(paths("file name")[0]).toBe("src/e.ts");
  });

  test("ranks a use above the import that makes it possible, and code above its tests", () => {
    const results = find("splitWords", 40);
    expect(where(results[0]!)).toBe("src/search/words.ts splitWords");
    const imports = results.findIndex(({ preview }) => preview.startsWith("import"));
    const use = results.findIndex((result) => where(result) === "src/notebook.ts Notebook.find");
    expect(use).toBeGreaterThan(0);
    expect(imports === -1 || imports > use).toBe(true);
  });

  test("works from names and comments alone when no text is at hand", () => {
    const bare = (query: string) => searchCodebase(notes.index, query);
    expect(bare("rankNotes")[0]).toEqual(expect.objectContaining({ path: "src/search/rank.ts", symbol: "rankNotes" }));
    expect(where(bare("exit code")[0]!)).toBe("src/cli.ts main");
    expect(bare("This note is too long.").every(({ preview }) => !preview.includes("throw"))).toBe(true);
    for (const query of ["rankNotes", "notes", "a file on disk"]) check(notes.index, bare(query));
  });

  test("answers nothing to a question that says nothing", () => {
    for (const query of ["", "   ", "\n\t", "zzyzx", "\u{1F680}"]) expect(find(query)).toEqual([]);
    expect(find("note", 0)).toEqual([]);
    expect(find("note", Number.NaN)).toEqual([]);
    expect(find("note", 1)).toHaveLength(1);
  });

  test("finds signs and scripts that have no words to split", async () => {
    const { index, files } = await build({ "a.ts": "export const next = (n: number) => n + 1;\n", "b.md": "# 笔记\n\n保存会话状态。\n", "c.py": "x = 1\n" });
    expect(searchCodebase(index, "=>", { files }).map(({ path }) => path)).toEqual(["a.ts"]);
    expect(searchCodebase(index, "会话", { files })[0]).toMatchObject({ path: "b.md", preview: "保存会话状态。" });
  });
});

describe("any repository and any question", () => {
  const question = fc.oneof(
    fc.string({ maxLength: 60 }), fc.string({ maxLength: 60, unit: "binary" }), fc.constantFrom("__proto__", "constructor", "toString", "[", "\\", "*", "$&", "a", "İ", "ß", "main.main", "return a", "import { alpha }", "x".repeat(3000)),
    fc.array(fc.constantFrom("alpha", "store", "Main", "util", "thing", "limit", "the", "index.ts", "src/", "core/alpha.py", "betaGamma", "delta_store"), { minLength: 1, maxLength: 6 }).map((words) => words.join(" ")),
  );

  test("gives a valid, ordered and repeatable list, and a shorter one is its beginning", async () => {
    await fc.assert(fc.asyncProperty(randomRepository, fc.array(question, { minLength: 1, maxLength: 5 }), async (files, questions) => {
      const built = await build(files);
      const before = JSON.stringify(built.index);
      for (const asked of questions) {
        const all = searchCodebase(built.index, asked, { files: built.files, limit: 1000 });
        check(built.index, all, built.files);
        expect(searchCodebase(built.index, asked, { files: new Map(built.files), limit: 1000 })).toEqual(all);
        expect(searchCodebase(built.index, asked, { files: built.files, limit: 3 })).toEqual(all.slice(0, 3));
        check(built.index, searchCodebase(built.index, asked));
      }
      expect(JSON.stringify(built.index)).toBe(before);
    }), { numRuns: 60 });
  }, 60_000);

  test("names a place once when the file's name and its text both answer", async () => {
    const built = await build({ "alpha.md": `{ "name": "alpha", "main": "./alpha.js", "bin": "alpha.ts" }`, "alpha.ts": "" });
    const results = searchCodebase(built.index, "alpha", { files: built.files });
    check(built.index, results, built.files);
    expect(results.map(where)).toEqual(["alpha.ts", "alpha.md"]);
  });

  test("finds every declaration by its own name", async () => {
    await fc.assert(fc.asyncProperty(randomRepository, async (files) => {
      const { index, files: texts } = await build(files);
      for (const { path, symbols } of index.files) for (const { name, line, kind } of symbols) {
        if (kind === "heading" || !/^\w+$/.test(name)) continue;
        const results = searchCodebase(index, name, { files: texts, limit: 1000 });
        expect(results.some((result) => result.path === path && result.startLine <= line && result.endLine >= line)).toBe(true);
      }
    }), { numRuns: 40 });
  }, 60_000);
});
