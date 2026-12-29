/** Comparing two versions: of a text line by line, and of a repository by its two indexes. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex, type BuildIndexOptions } from "../shared/codebase/build.js";
import { diffIndexes } from "../shared/codebase/diff.js";
import { diffLines, undoPatch } from "../shared/codebase/lines.js";
import { createMemorySource } from "../shared/codebase/source.js";
import type { CodebaseIndex, IndexDiff } from "../shared/codebase/types.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

type Files = Readonly<Record<string, string>>;
const read = async (files: Files, limits: BuildIndexOptions["limits"] = {}) => (await buildCodebaseIndex(createMemorySource({ files, name: "jotter" }), { limits })).index;
const compare = async (before: Files, after: Files) => diffIndexes(await read(before), await read(after));

/** The lines of a text, each with its line break. */
const withBreaks = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** A unified diff of two texts, as git writes one. */
function patchOf(before: string, after: string, context: number): string {
  const [old, fresh] = [withBreaks(before), withBreaks(after)];
  const hunks = diffLines(old, fresh);
  const rows: string[] = [];
  const put = (sign: string, line: string) => { rows.push(`${sign}${line.replace(/\n$/, "")}`); if (!line.endsWith("\n")) rows.push("\\ No newline at end of file"); };
  for (let at = 0; at < hunks.length;) {
    let end = at;
    while (end + 1 < hunks.length && hunks[end + 1]!.from - hunks[end]!.to <= 2 * context) end += 1;
    const [from, to] = [Math.max(0, hunks[at]!.from - context), Math.min(old.length, hunks[end]!.to + context)];
    const [newFrom, newTo] = [hunks[at]!.newFrom - (hunks[at]!.from - from), hunks[end]!.newTo + (to - hunks[end]!.to)];
    rows.push(`@@ -${to > from ? from + 1 : from},${to - from} +${newTo > newFrom ? newFrom + 1 : newFrom},${newTo - newFrom} @@ somewhere`);
    let line = from;
    for (const hunk of hunks.slice(at, end + 1)) {
      while (line < hunk.from) put(" ", old[line++]!);
      while (line < hunk.to) put("-", old[line++]!);
      for (let added = hunk.newFrom; added < hunk.newTo; added += 1) put("+", fresh[added]!);
    }
    while (line < to) put(" ", old[line++]!);
    at = end + 1;
  }
  return rows.join("\n");
}

const line = fc.constantFrom("a", "b", "}", "", "x = 1", "foo()", "\\ odd", "@@ -1 +1 @@", "- minus", "+ plus");
const lines = fc.array(line, { maxLength: 30 });
/** A text and an edited copy of it, so that the two have long stretches in common. */
const edited = fc.tuple(lines, fc.array(fc.tuple(fc.nat(30), fc.nat(4), fc.array(line, { maxLength: 4 })), { maxLength: 4 })).map(([before, edits]) => {
  const after = [...before];
  for (const [at, drop, put] of edits) after.splice(Math.min(at, after.length), drop, ...put);
  return [before, after] as const;
});

describe("lines", () => {
  test("replacing what differs turns one text into the other", () => {
    fc.assert(fc.property(edited, ([before, after]) => {
      const built: string[] = [];
      let at = 0;
      for (const { from, to, newFrom, newTo } of diffLines(before, after)) {
        expect(to > from || newTo > newFrom).toBe(true);
        built.push(...before.slice(at, from));
        expect(built.length).toBe(newFrom);
        built.push(...after.slice(newFrom, newTo));
        at = to;
      }
      expect([...built, ...before.slice(at)]).toEqual([...after]);
    }), { numRuns: 1000 });
  });

  test("a long text with a few changes keeps all its other lines", () => {
    const before = Array.from({ length: 6000 }, (_, at) => at % 5 ? `line ${at}` : "}");
    const after = [...before.slice(0, 900), "new", ...before.slice(900, 3001), ...before.slice(3010, 5000).map((text, at) => at === 700 ? "changed" : text), ...before.slice(5000)];
    expect(diffLines(before, after)).toEqual([
      { from: 900, to: 900, newFrom: 900, newTo: 901 },
      { from: 3001, to: 3010, newFrom: 3002, newTo: 3002 },
      { from: 3710, to: 3711, newFrom: 3702, newTo: 3703 },
    ]);
  });

  test("a patch is undone, whatever its context and however the text ends", () => {
    const ending = fc.constantFrom("\n", "");
    fc.assert(fc.property(edited, ending, ending, fc.nat(3), ([before, after], end, newEnd, context) => {
      const [old, fresh] = [before.length ? before.join("\n") + end : "", after.length ? after.join("\n") + newEnd : ""];
      const patch = patchOf(old, fresh, context);
      if (old !== fresh) expect(undoPatch(fresh, patch)).toBe(old);
    }), { numRuns: 1000 });
  });

  test("a patch made for another text is refused", () => {
    const patch = "@@ -1,3 +1,3 @@\n one\n-two\n+2\n three";
    expect(undoPatch("one\n2\nthree\n", patch)).toBe("one\ntwo\nthree\n");
    expect(undoPatch("one\n2\nfour\n", patch)).toBeNull();
    expect(undoPatch("one\n2\n", patch)).toBeNull();
    expect(undoPatch("one\n2\nthree\n", "@@ -9,2 +9,2 @@\n nine\n-ten\n+10")).toBeNull();
    // Git's own headers are passed over, and Windows line ends are kept.
    expect(undoPatch("one\r\n2\r\n", "diff --git a/n b/n\nindex 1..2 100644\n--- a/n\n+++ b/n\n@@ -1,2 +1,2 @@\n one\r\n-two\r\n+2\r\n")).toBe("one\r\ntwo\r\n");
  });
});

describe("two versions of a small project", () => {
  test("differ in just these ways", async () => {
    expect(await compare(NOTES, NOTES_NEXT)).toEqual({
      from: (await read(NOTES)).repo.sha, to: (await read(NOTES_NEXT)).repo.sha,
      files: {
        added: ["src/terminal/list.ts"], removed: [],
        modified: ["src/cli.ts", "src/notebook.ts", "src/options.ts", "src/search/rank.ts", "src/search/words.ts", "test/rank.test.ts", "test/words.test.ts"],
        moved: [{ from: "src/format.ts", to: "src/terminal/format.ts" }],
      },
      symbols: {
        added: [{ path: "src/notebook.ts", name: "all", kind: "method", parent: "Notebook" }, { path: "src/terminal/list.ts", name: "listNotes", kind: "function" }],
        removed: [{ path: "src/search/words.ts", name: "STOP_WORDS", kind: "constant" }],
        moved: [],
        signatureChanged: [{
          path: "src/search/rank.ts", name: "rankNotes", kind: "function",
          before: "function rankNotes(notes: Note[], query: string[], now = Date.now()): Note[]", after: "function rankNotes(notes: Note[], query: string[], least = 1, now = Date.now()): Note[]",
        }],
      },
      edges: { added: [{ from: "src/cli.ts", to: "src/terminal/list.ts" }, { from: "src/terminal/list.ts", to: "src/terminal/format.ts" }, { from: "src/terminal/list.ts", to: "src/types.ts" }], removed: [] },
      entryPoints: { added: [], removed: [] },
      dependencies: { added: [], removed: [] },
      modules: ["src", "src/search", "src/terminal", "test"],
    });
  });

  test("a new command, a new package and a lost file are named", async () => {
    const { "test/words.test.ts": _, ...rest } = NOTES;
    const diff = await compare(NOTES, {
      ...rest,
      "package.json": NOTES["package.json"]!.replace(`"jot": "src/cli.ts"`, `"jot": "src/cli.ts", "jot-serve": "src/serve.ts"`),
      "src/serve.ts": `import express from "express";\nimport { Notebook } from "./notebook.js";\n\nexport function serve(port: number) {\n  return express().listen(port);\n}\n\nserve(80);\n`,
    });
    expect(diff.entryPoints).toEqual({ added: ["jot-serve"], removed: [] });
    expect(diff.dependencies).toEqual({ added: ["express"], removed: [] });
    expect(diff.files.removed).toEqual(["test/words.test.ts"]);
    expect(diff.edges.removed).toEqual([{ from: "test/words.test.ts", to: "src/search/words.ts" }]);
  });

  test("a class that moves to another file takes its methods along", async () => {
    const shape = `export class Circle {\n  constructor(readonly radius: number) {}\n\n  area(): number {\n    return 3 * this.radius * this.radius;\n  }\n\n  grow(by: number): Circle {\n    return new Circle(this.radius + by);\n  }\n}\n`;
    const rest = `\nexport function perimeter(sides: number[]): number {\n  return sides.reduce((sum, side) => sum + side, 0);\n}\n\nexport function isClosed(sides: number[]): boolean {\n  return sides.length > 2;\n}\n`;
    const diff = await compare({ "src/shapes.ts": shape + rest, "src/sizes.ts": "export const UNIT = 1;\n" }, { "src/shapes.ts": rest, "src/sizes.ts": `export const UNIT = 1;\n\n${shape.replace("grow(by: number)", "grow(by = 1)")}` });
    expect(diff.symbols.moved).toEqual([{ name: "Circle", kind: "class", from: "src/shapes.ts", to: "src/sizes.ts" }]);
    expect(diff.symbols.added).toEqual([]);
    expect(diff.symbols.removed).toEqual([]);
    expect(diff.symbols.signatureChanged.map(({ parent, name }) => `${parent}.${name}`)).toEqual(["Circle.grow"]);
  });

  test("an index that ran out of room claims nothing that is not so", async () => {
    const [before, after] = [await read(NOTES), await read(NOTES_NEXT)];
    const [had, has] = [before, after].map(({ files }) => files.flatMap(({ path, imports }) => imports.map(({ to }) => ({ from: path, to: files[to]!.path })))) as [Array<{ from: string; to: string }>, Array<{ from: string; to: string }>];
    const without = (all: typeof had, others: typeof had) => all.filter((one) => !others.some((other) => other.from === one.from && other.to === one.to));
    const within = <T>(some: readonly T[], all: readonly T[]) => { for (const one of some) expect(all).toContainEqual(one); };
    for (const [maxFiles, others] of [[4, 100], [9, 100], [100, 4], [100, 9], [7, 7], [12, 14]] as const) {
      const [older, newer] = [await read(NOTES, { maxFiles }), await read(NOTES_NEXT, { maxFiles: others })];
      const diff = diffIndexes(older, newer);
      within(diff.files.added, ["src/terminal/list.ts", "src/terminal/format.ts"]);
      within(diff.files.removed, ["src/format.ts"]);
      within(diff.files.modified, diffIndexes(before, after).files.modified);
      within(diff.edges.added, without(has, had));
      within(diff.edges.removed, without(had, has));
      expect([diff.entryPoints, diff.dependencies]).toEqual([{ added: [], removed: [] }, { added: [], removed: [] }]);
    }
  });
});

test("every file of two random repositories is accounted for once, and going back undoes it", async () => {
  const byPath = ({ files }: CodebaseIndex) => new Map(files.map(({ path, hash }) => [path, hash]));
  const nothing = (diff: IndexDiff) => ({ ...diff, from: "", to: "" });
  await fc.assert(fc.asyncProperty(randomRepository, randomRepository, async (before, after) => {
    const [older, newer] = [await read(before), await read({ ...before, ...after })];
    const third = await read(after);
    for (const [one, other] of [[older, newer], [newer, older], [older, third]] as const) {
      const { files, symbols, edges } = diffIndexes(one, other);
      const [had, has] = [byPath(one), byPath(other)];
      expect([...files.added, ...files.moved.map(({ to }) => to)].sort()).toEqual([...has.keys()].filter((path) => !had.has(path)).sort());
      expect([...files.removed, ...files.moved.map(({ from }) => from)].sort()).toEqual([...had.keys()].filter((path) => !has.has(path)).sort());
      expect(files.modified).toEqual([...has.keys()].filter((path) => had.has(path) && had.get(path) !== has.get(path)));
      for (const { before: old, after: fresh } of symbols.signatureChanged) expect(old).not.toBe(fresh);
      const back = diffIndexes(other, one);
      expect([back.files.modified, back.edges.added, back.edges.removed]).toEqual([files.modified, edges.removed, edges.added]);
      expect(nothing(diffIndexes(one, one))).toEqual({ from: "", to: "", files: { added: [], removed: [], modified: [], moved: [] }, symbols: { added: [], removed: [], moved: [], signatureChanged: [] }, edges: { added: [], removed: [] }, entryPoints: { added: [], removed: [] }, dependencies: { added: [], removed: [] }, modules: [] });
    }
  }), { numRuns: 100 });
}, 60_000);
