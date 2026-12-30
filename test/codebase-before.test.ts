/** The older side of a change, made from the newer side and the patch that a forge sends, and never read again. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { sourceBefore } from "../shared/codebase/before.js";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { createMemorySource, type RepoChange, type RepoDiffFile, type RepoSource } from "../shared/codebase/source.js";
import { NOTES, NOTES_NEXT } from "./fixtures/codebase/notes-repository.js";
import { patchOf, withBreaks } from "./fixtures/codebase/patch.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

type Files = Readonly<Record<string, string>>;
const NAME = "jotter";
const [FROM, TO] = ["a".repeat(40), "b".repeat(40)];

/** What a forge says of one file that differs. */
function differs(path: string, before: string | undefined, after: string | undefined, previousPath?: string): RepoDiffFile {
  const [old, fresh] = [withBreaks(before ?? ""), withBreaks(after ?? "")];
  const patch = patchOf(before ?? "", after ?? "");
  const signs = [...patch.matchAll(/^([+-])/gm)].map(([sign]) => sign);
  // A line of the text can begin with a sign as well, and then the line of the patch has two of them.
  const count = (sign: string) => signs.filter((one) => one === sign).length;
  return {
    path, ...(previousPath ? { previousPath } : {}), status: previousPath ? "renamed" : before === undefined ? "added" : after === undefined ? "removed" : "modified",
    additions: before === undefined ? fresh.length : count("+"), deletions: after === undefined ? old.length : count("-"), ...(patch ? { patch } : {}),
  };
}
const changeOf = (before: Files, after: Files, moves: Readonly<Record<string, string>> = {}): RepoChange => ({
  kind: "commit", number: null, title: "Change it", body: null, author: null, date: null, url: "https://example.org", state: null, from: FROM, to: TO,
  files: [
    ...Object.entries(moves).map(([from, to]) => differs(to, before[from], after[to], from)),
    ...[...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path] && !(path in moves) && !Object.values(moves).includes(path)).map((path) => differs(path, before[path], after[path])),
  ],
});

/** Both ways to the older side: made from the newer one, and read. `asked` are the files that had to be read for the first. */
async function both(before: Files, after: Files, change = changeOf(before, after), older: Partial<RepoSource> = {}) {
  const newer = await buildCodebaseIndex(createMemorySource({ files: after, name: NAME, sha: TO }));
  const whole = createMemorySource({ files: before, name: NAME, sha: FROM });
  const asked: string[] = [];
  const watched: RepoSource = { ...whole, ...older, readText: (path) => { asked.push(path); return whole.readText(path); } };
  const source = sourceBefore(change, newer, watched);
  const [made, read] = [await buildCodebaseIndex(source), await buildCodebaseIndex(whole)];
  return { made, read, asked, isRead: source === watched };
}

describe("the older side of a change", () => {
  test("is what reading it would have given, without a question", async () => {
    const { made, read, asked, isRead } = await both(NOTES, NOTES_NEXT);
    expect(isRead).toBe(false);
    expect(asked).toEqual([]);
    expect(made.index).toEqual(read.index);
    expect([...made.files].sort()).toEqual([...read.files].sort());
  });

  test("is so for any two versions", async () => {
    await fc.assert(fc.asyncProperty(randomRepository, randomRepository, fc.constantFrom("\n", ""), async (before, others, end) => {
      const names = Object.keys(before);
      // Some files stay, some change, some go and some are new.
      const after = Object.fromEntries([...names.flatMap((path, at) => at % 4 === 3 ? [] : [[path, at % 4 === 1 ? `${before[path]}\nadded${end}` : at % 4 === 2 ? before[path]!.split("\n").slice(1).join("\n") : before[path]!]]), ...Object.entries(others)]);
      const { made, read } = await both(before, after);
      expect(made.index).toEqual(read.index);
      expect([...made.files].sort()).toEqual([...read.files].sort());
    }), { numRuns: 150 });
  }, 120_000);

  test("knows a file under the name it had", async () => {
    const before = { "a.ts": "export const one = 1;\nexport const two = 2;\nexport const three = 3;\n", "b.ts": 'import { one } from "./a.js";\nexport const all = one;\n', "same.ts": "export const same = 1;\n" };
    const after = { "lib/a.ts": "export const one = 1;\nexport const two = 22;\nexport const three = 3;\n", "b.ts": 'import { one } from "./lib/a.js";\nexport const all = one;\n', "lib/same.ts": before["same.ts"] };
    const { made, read, asked } = await both(before, after, changeOf(before, after, { "a.ts": "lib/a.ts", "same.ts": "lib/same.ts" }));
    expect(asked).toEqual([]);
    expect(made.index).toEqual(read.index);
  });

  test("asks for one file where its patch is missing, cut short or made for another text", async () => {
    const whole = changeOf(NOTES, NOTES_NEXT);
    const at = whole.files.findIndex(({ status, patch, path }) => status === "modified" && patch && path.endsWith(".ts"));
    const { path, patch, ...file } = whole.files[at]!;
    for (const [what, bad] of [["missing", undefined], ["cut short", patch!.split("\n").slice(0, -1).join("\n")], ["of another text", patch!.replace(/^ .*$/m, " something else")]] as const) {
      const change = { ...whole, files: whole.files.with(at, { ...file, path, ...(bad === undefined ? {} : { patch: bad }) }) };
      const { made, read, asked } = await both(NOTES, NOTES_NEXT, change);
      expect(asked, what).toEqual([path]);
      expect([...made.files].sort(), what).toEqual([...read.files].sort());
      expect(made.index, what).toEqual(read.index);
    }
  });

  test("is read after all when the forge listed only a part, or one download brings more than many questions", async () => {
    const change = changeOf(NOTES, NOTES_NEXT);
    expect((await both(NOTES, NOTES_NEXT, { ...change, incomplete: true })).isRead).toBe(true);
    // The list and the commit do not belong together.
    expect((await both(NOTES, NOTES_NEXT, { ...change, files: [...change.files, { path: "src/elsewhere.ts", status: "modified", additions: 1, deletions: 1 }] })).isRead).toBe(true);
    const many = Object.fromEntries(Array.from({ length: 8 }, (_, at) => [`src/part-${at}.ts`, `export const part = ${at};\n`]));
    const next = Object.fromEntries(Object.entries(many).map(([path, text]) => [path, `${text}export const more = 1;\n`]));
    const bare = changeOf(many, next);
    const silent = { ...bare, files: bare.files.map(({ patch, ...file }) => file) };
    expect((await both(many, next, silent, { bringsText: true })).isRead).toBe(true);
    const { isRead, asked, made, read } = await both(many, next, silent);
    expect(isRead).toBe(false);
    expect(asked.sort()).toEqual(Object.keys(many));
    expect(made.index).toEqual(read.index);
  });

  test("does not take a link that is gone for a file", async () => {
    const after = { "AGENTS.md": "# How to work here\n", "main.ts": "export const one = 1;\n" };
    const gone = (path: string, patch: string): RepoDiffFile => ({ path, status: "removed", additions: 0, deletions: 1, patch });
    const change = {
      ...changeOf(after, after),
      files: [gone("CLAUDE.md", "@@ -1 +0,0 @@\n-AGENTS.md\n\\ No newline at end of file"), gone("vendor/thing", `@@ -1 +0,0 @@\n-Subproject commit ${"c".repeat(40)}`), gone("VERSION.md", "@@ -1 +0,0 @@\n-one\n\\ No newline at end of file")],
    };
    const { made } = await both({ ...after, "VERSION.md": "one" }, after, change);
    expect([...made.files.keys()].sort()).toEqual(["AGENTS.md", "VERSION.md", "main.ts"]);
    expect(made.index.skipped).toEqual([{ reason: "link", count: 2, bytes: expect.any(Number), paths: ["CLAUDE.md", "vendor/thing"] }]);
  });
});
