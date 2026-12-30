/** The index of a whole repository: what is read, how files are connected, and that the same commit always gives the same bytes. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex } from "../shared/codebase/build.js";
import { carriedFrom, components, cyclesOf, distancesFrom, layersOf, pathsFrom, rankFiles, type Graph } from "../shared/codebase/graph.js";
import { shortHash, utf8Length } from "../shared/codebase/hash.js";
import { directoryNotes } from "../shared/codebase/modules.js";
import { createMemorySource, RepoSourceError, type RepoSource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import type { CodebaseIndex, IndexProgress } from "../shared/codebase/types.js";
import { validateCodebaseIndex } from "../shared/codebase/validate.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

const notes = () => createMemorySource({ files: NOTES, name: "jotter" });
const named = (index: CodebaseIndex, files: readonly number[]) => files.map((file) => index.files[file]!.path);
const file = (index: CodebaseIndex, path: string) => index.files.find((one) => one.path === path)!;
const skipped = (index: CodebaseIndex) => Object.fromEntries(index.skipped.map(({ reason, paths }) => [reason, paths]));

/** A source that also notes what was read from it. */
function watched(source: RepoSource, change: Partial<RepoSource> = {}) {
  const reads: string[] = [];
  const watching: RepoSource = {
    describe: (signal) => source.describe(signal), listFiles: (signal) => source.listFiles(signal),
    readText: (path, signal) => { reads.push(path); return source.readText(path, signal); }, ...change,
  };
  return { source: watching, reads };
}

describe("a small project", () => {
  test("is described the way a newcomer would want it", async () => {
    const { index } = await buildCodebaseIndex(notes());
    expect(validateCodebaseIndex(index)).toBe(true);
    expect(index.readme).toEqual({ path: "README.md", title: "Jotter", summary: "Jotter keeps short notes in one file and finds them again by word." });
    expect(index.license).toEqual({ path: "LICENSE", spdx: "MIT" });
    expect(index.dependencies).toEqual([{ name: "yaml", files: 1 }]);
    expect(index.entryPoints.map(({ file: at, kind, name, reason }) => [index.files[at]!.path, kind, name, reason])).toEqual([
      ["src/cli.ts", "bin", "jot", "`package.json` declares the `jot` command."],
      ["src/index.ts", "exports", "jotter", "Programs that depend on `jotter` import this file."],
    ]);
    expect(named(index, index.hotPaths[0]!.files)).toEqual(["src/cli.ts", "src/notebook.ts", "src/search/word-index.ts", "src/search/words.ts"]);
    expect(index.modules.map(({ path, name, kind, purpose }) => [path, name, kind, purpose])).toEqual([
      [".", "top level", "config", "What you see first in `jotter`: the README and project settings. The code itself is in `jotter`, `search` and `store`."],
      ["docs", "docs", "docs", "Documents such as “File format”."],
      ["src", "jotter", "source", "Short notes, kept in one file and found again by word."],
      ["src/search", "search", "source", "Finds notes by the words in them."],
      ["src/store", "store", "source", "Keeps notes on disk and in memory."],
      ["test", "test", "test", "3 test files, most of them exercising `src/search/words.ts`, `src/notebook.ts` and `src/search/rank.ts`."],
    ]);
    expect(named(index, file(index, "test/rank.test.ts").covers!)).toEqual(["src/search/rank.ts"]);
    expect(file(index, "src/search/words.ts").symbols.find(({ name }) => name === "splitWords")).toEqual({
      name: "splitWords", kind: "function", line: 6, endLine: 9, exported: true, uses: 4,
      signature: "function splitWords(text: string): string[]", doc: "Split text into the lower-case words worth indexing.",
    });
  });

  test("gives the same bytes whatever order files are listed and arrive in", async () => {
    const expected = JSON.stringify((await buildCodebaseIndex(notes())).index);
    await fc.assert(fc.asyncProperty(fc.shuffledSubarray(Object.keys(NOTES), { minLength: Object.keys(NOTES).length }), fc.infiniteStream(fc.nat(2)), async (order, delays) => {
      const source = notes();
      const { index } = await buildCodebaseIndex({
        describe: () => source.describe(),
        listFiles: async () => { const listed = await source.listFiles(); return order.map((path) => listed.find((entry) => entry.path === path)!); },
        readText: async (path) => { const wait = delays.next().value!; if (wait) await new Promise((resolve) => setTimeout(resolve, wait)); return source.readText(path); },
      });
      expect(JSON.stringify(index)).toBe(expected);
    }), { numRuns: 15 });
  });

  test("hands back the text with line endings normalised, and its blob ids", async () => {
    const source = createMemorySource({ files: { "a.ts": "export const a = 1;\r\nexport const b = 2;\r\n" }, name: "crlf" });
    const { index, files, blobs } = await buildCodebaseIndex({ ...source, describe: () => source.describe(), readText: (path) => source.readText(path), listFiles: async () => [{ path: "a.ts", size: 42, blob: "b".repeat(40) }] });
    expect(files.get("a.ts")).toBe("export const a = 1;\nexport const b = 2;\n");
    expect(file(index, "a.ts").hash).toBe(shortHash(files.get("a.ts")!));
    expect([...blobs]).toEqual([["a.ts", "b".repeat(40)]]);
  });
});

describe("reading", () => {
  test("does not fetch text that is already held", async () => {
    const plain = notes();
    const listed = (await plain.listFiles()).map((entry) => ({ ...entry, blob: shortHash(NOTES[entry.path]!) }));
    const first = watched(plain, { listFiles: async () => listed });
    const built = await buildCodebaseIndex(first.source);
    expect(first.reads).toHaveLength(built.index.files.length);

    const known = new Map([...built.blobs].map(([path, blob]) => [blob, built.files.get(path)!]));
    known.delete(built.blobs.get("src/cli.ts")!);
    const second = watched(plain, { listFiles: async () => listed });
    const again = await buildCodebaseIndex(second.source, { known });
    expect(second.reads).toEqual(["src/cli.ts"]);
    expect(JSON.stringify(again.index)).toBe(JSON.stringify(built.index));
    expect([...again.blobs]).toEqual([...built.blobs]);
  });

  test("reports its phases in order and never counts backwards", async () => {
    const seen: IndexProgress[] = [];
    const { index } = await buildCodebaseIndex(notes(), { onProgress: (progress) => seen.push(progress) });
    expect([...new Set(seen.map(({ phase }) => phase))]).toEqual(["resolving", "listing", "fetching", "analysing", "linking"]);
    seen.forEach((now, at) => {
      const before = seen[at - 1];
      if (before?.phase === now.phase) expect(now.filesDone).toBeGreaterThanOrEqual(before.filesDone);
      if (before) expect(now.bytesDone).toBeGreaterThanOrEqual(before.bytesDone);
      expect(now.filesDone).toBeLessThanOrEqual(now.filesTotal);
    });
    const last = seen.at(-1)!;
    expect(last).toEqual({ phase: "linking", filesDone: index.files.length, filesTotal: index.files.length, bytesDone: index.stats.analysedBytes, bytesTotal: index.stats.analysedBytes });
  });

  test("stops when it is cancelled, before and during the reading", async () => {
    await expect(buildCodebaseIndex(notes(), { signal: AbortSignal.abort(new Error("changed my mind")) })).rejects.toThrow("changed my mind");
    const cancel = new AbortController();
    const { source, reads } = watched(notes(), {});
    const work = buildCodebaseIndex(source, { signal: cancel.signal, onProgress: ({ filesDone }) => { if (filesDone === 2) cancel.abort(new Error("closed the page")); } });
    await expect(work).rejects.toThrow("closed the page");
    expect(reads.length).toBeLessThan(Object.keys(NOTES).length);
  });

  test("passes on a rate limit, and leaves out a single file that cannot be read", async () => {
    const limited = new RepoSourceError({ code: "rate_limited", resetAt: 1_798_545_600_000, authenticated: false }, "GitHub allows no more requests.");
    const reply = (error: Error, only?: string): RepoSource => { const source = notes(); return { describe: () => source.describe(), listFiles: () => source.listFiles(), readText: async (path) => { if (!only || path === only) throw error; return source.readText(path); } }; };
    await expect(buildCodebaseIndex(reply(limited, "src/cli.ts"))).rejects.toBe(limited);

    const gone = new RepoSourceError({ code: "not_found", what: "path" }, "No such file.");
    const { index, files } = await buildCodebaseIndex(reply(gone, "src/format.ts"));
    expect(skipped(index)).toEqual({ unreadable: ["src/format.ts"] });
    expect(files.has("src/format.ts")).toBe(false);
    expect(file(index, "src/cli.ts").unresolved).toEqual(["./format.js"]);
    expect(validateCodebaseIndex(index)).toBe(true);
    // When nothing at all can be read there is no index to make.
    await expect(buildCodebaseIndex(reply(gone))).rejects.toBe(gone);
  });

  test("says what it left out and why", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "odd", files: {
      "src/a.ts": "export const a = 1;\n", "logo.png": "x", "yarn.lock": "x", "vendor/lib.js": "x", "dist/app.min.js": "x",
      "src/huge.ts": `export const huge = "${"x".repeat(1000)}";\n`, "src/schema.ts": "// @generated by a tool. Do not edit.\nexport const s = 1;\n", "src/talk.ts": "/** Skips files marked @generated. */\nexport const t = 1;\n", "src/blob.json": "a\0b\0c",
    } }), { limits: { maxFileBytes: 500 } });
    expect(skipped(index)).toEqual({
      generated: ["dist/app.min.js", "src/schema.ts"], vendored: ["vendor/lib.js"], lockfile: ["yarn.lock"], binary: ["src/blob.json"], asset: ["logo.png"], "too-large": ["src/huge.ts"],
    });
    expect(index.files.map(({ path }) => path)).toEqual(["src/a.ts", "src/talk.ts"]);
    expect(index.stats).toMatchObject({ listedFiles: 9, analysedFiles: 2 });
  });

  test("a very long file is read when it holds the work of the project, and left out when it is a table, a test or data", async () => {
    const functions = (count: number) => Array.from({ length: count }, (_, at) => `/** Does step ${at} of the work. */\nexport function step${at}(text) {\n  const words = text.split(" ");\n  return words.length > ${at} ? words[${at}] : step${Math.max(0, at - 1)}(text);\n}\n`).join("\n");
    const work = functions(2400);
    const table = `export const rows = [\n${Array.from({ length: 24_000 }, (_, at) => `  [${at}, "row ${at}"],`).join("\n")}\n];\n`;
    expect(Math.min(work.length, table.length)).toBeGreaterThan(300_000);
    const files = { "package.json": `{ "name": "steps", "main": "steps.js" }`, "steps.js": work, "table.js": table, "test/steps.js": work, "rows.json": JSON.stringify(table), "gigantic.js": functions(9000) };
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "steps", files }));
    expect(index.files.map(({ path }) => path)).toEqual(["package.json", "steps.js"]);
    expect(skipped(index)["too-large"]).toEqual(["gigantic.js", "rows.json", "table.js", "test/steps.js"]);
    expect(index.entryPoints.map(({ file: at }) => index.files[at]!.path)).toEqual(["steps.js"]);
    // Whoever sets a limit of their own means it.
    expect((await buildCodebaseIndex(createMemorySource({ name: "steps", files }), { limits: { maxFileBytes: 200_000 } })).index.files.map(({ path }) => path)).toEqual(["package.json"]);
  });

  test("the code of others is not the project's, whatever its folder is called", async () => {
    const read = async (files: Record<string, string>, subpath = "") => { const { index } = await buildCodebaseIndex(createMemorySource({ name: "acme", files, subpath })); return index.files.filter(({ category }) => category === "source").map(({ path }) => path); };
    const own = { "LICENSE": "MIT\n", "src/run.c": "int run(int a) {\n  return a;\n}\n" };
    const zip = "int zip(int a) {\n  return a;\n}\n";
    expect(await read({ ...own, "deps/zip/COPYING": "BSD\n", "deps/zip/zip.c": zip, "deps/Makefile": "all:\n" })).toEqual(["src/run.c"]);
    expect(await read({ ...own, "src/external/zip/LICENSE.txt": "BSD\n", "src/external/zip/zip.c": zip })).toEqual(["src/run.c"]);
    // A project may keep a part of its own in such a folder, or a licence with each package.
    expect(await read({ ...own, "deps/find.c": zip })).toEqual(["deps/find.c", "src/run.c"]);
    expect(await read({ ...own, "libs/zip/LICENSE": "MIT\n", "libs/zip/zip.c": zip, "packages/deps/LICENSE": "MIT\n", "packages/deps/a/b.c": zip })).toEqual(["libs/zip/zip.c", "packages/deps/a/b.c", "src/run.c"]);
    expect(await read({ ...own, "deps/zip/COPYING": "BSD\n", "deps/zip/zip.c": zip }, "deps/zip")).toEqual(["deps/zip/zip.c"]);
    // What a tool writes to start an app on each system says nothing about the app.
    const shell = { "app/linux/main.cc": "int main() {\n  return 0;\n}\n", "app/windows/runner/win32_window.cpp": zip };
    expect(await read({ ...own, ...shell, "app/pubspec.yaml": "name: app\n" })).toEqual(["src/run.c"]);
    expect(await read({ ...own, ...shell })).toEqual(["app/linux/main.cc", "app/windows/runner/win32_window.cpp", "src/run.c"]);
  });

  test("a script that nothing but its first line gives away is read, and a picture marked as a program is not", async () => {
    const memory = createMemorySource({ name: "walk", files: { "walk": "#!/bin/sh\ngo() {\n  echo on\n}\ngo\n", "notes": "Buy bread.\n", "tests/lists the 0.2.x versions": "#!/bin/sh\necho ok\n" } });
    // Git says of the second that it can be run too, as an old computer marked everything.
    const { source, reads } = watched(memory, { listFiles: async (signal) => (await memory.listFiles(signal)).map((entry) => ({ ...entry, runs: true as const })) });
    const { index } = await buildCodebaseIndex(source);
    expect(index.files.map(({ path, language, category }) => `${category} ${language} ${path}`)).toEqual(["test shell tests/lists the 0.2.x versions", "source shell walk"]);
    expect(skipped(index)).toEqual({ asset: ["notes"] });
    expect(reads.sort()).toEqual(["notes", "tests/lists the 0.2.x versions", "walk"]);
  });

  test("the README is found where a project keeps it", async () => {
    const [code, readme] = ["export const a = 1;\n", "# rows\n\nReads tables of rows from any file.\n"];
    const found = async (files: Record<string, string>, links: string[] = []) => {
      const memory = createMemorySource({ name: "rows", files });
      const source = { ...memory, describe: (signal?: AbortSignal) => memory.describe(signal), readText: (path: string, signal?: AbortSignal) => memory.readText(path, signal), listFiles: async (signal?: AbortSignal) => [...await memory.listFiles(signal), ...links.map((path) => ({ path, size: 20, link: true as const }))] };
      return (await buildCodebaseIndex(source)).index.readme?.path;
    };
    expect(await found({ "src/a.ts": code, ".github/README.md": readme })).toBe(".github/README.md");
    expect(await found({ "src/a.ts": code, "docs/README.md": readme })).toBe("docs/README.md");
    // The one at the top may only lead to the one of the package that the project is.
    const packages = { "packages/rows/package.json": `{ "name": "rows" }`, "packages/rows/README.md": readme, "packages/rows/a.ts": code, "packages/tools/README.md": "# tools\n\nMends the rows of others.\n", "packages/tools/b.ts": code };
    expect(await found(packages, ["README.md"])).toBe("packages/rows/README.md");
    expect(await found(packages)).toBeUndefined();
  });

  test("a folder called like build output is read when somebody wrote what is in it", async () => {
    const read = async (files: Record<string, string>, subpath = "") => (await buildCodebaseIndex(createMemorySource({ name: "odd", files, subpath }))).index.files.map(({ path }) => path);
    expect(await read({ "coverage/__init__.py": "from .control import run\n", "coverage/control.py": "def run():\n    return 1\n" })).toEqual(["coverage/__init__.py", "coverage/control.py"]);
    expect(await read({ "src/a.ts": "export const a = 1;\n", "coverage/lcov-report/sorter.js": "var a;\n", "coverage/block.js": "var b;\n", "out/a.js": "var a = 1;\n", "target/debug/build.rs": "fn main() {}\n" })).toEqual(["src/a.ts"]);
    expect(await read({ "out/a.js": "var a = 1;\n", "src/a.ts": "export const a = 1;\n" }, "out")).toEqual(["out/a.js"]);
  });

  test("a folder of examples can be learned when it is asked for, or when it is all there is", async () => {
    const todo = { "README.md": "# Demo\n\nShows how it is done.\n", "examples/todo/index.ts": "import { add } from \"./store.js\";\nexport function run(x: number) {\n  return add(x);\n}\n", "examples/todo/store.ts": "/** Adds one to a number. */\nexport function add(count: number) {\n  return count + 1;\n}\n" };
    for (const input of [{ files: { ...todo, "src/lib.ts": "export const a = 1;\n" }, subpath: "examples/todo" }, { files: todo }]) {
      const { index, files } = await buildCodebaseIndex(createMemorySource({ name: "demo", ...input }));
      expect(index.entryPoints.map(({ file }) => index.files[file]!.path)).toEqual(["examples/todo/index.ts"]);
      expect(index.modules.filter(({ kind }) => kind === "source").map(({ path }) => path)).toEqual(["examples/todo"]);
      expect(buildTour(index, files).stops.map(({ path }) => path)).toContain("examples/todo/store.ts");
    }
    // Beside code of its own it shows that code.
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "demo", files: { ...todo, "src/lib.ts": "export const a = 1;\n" } }));
    expect(index.modules.map(({ kind, path }) => `${kind} ${path}`).sort()).toContain("example examples");
  });
});

describe("a repository larger than the budget", () => {
  /** An app whose start imports a chain, among many files nothing uses. */
  const large = (): Record<string, string> => ({
    "README.md": "# Big\n\nA project with far too many files in it.\n", "package.json": `{ "name": "big", "bin": { "big": "src/cli.ts" } }`,
    "src/cli.ts": `import { one } from "./deep/er/one.js";\none();\n`, "src/deep/er/one.ts": `import { two } from "../../far/away/from/here/two.js";\nexport const one = () => two();\n`,
    "src/far/away/from/here/two.ts": "export const two = () => 2;\n", "src/deep/README.md": "# Deep\n\nThe deep part of the project.\n",
    ...Object.fromEntries(Array.from({ length: 300 }, (_, at) => [`src/pages/page-${at}/view.ts`, `export const page${at} = ${at};\n`])),
    ...Object.fromEntries(Array.from({ length: 100 }, (_, at) => [`test/page-${at}.test.ts`, `import { page${at} } from "../src/pages/page-${at}/view.js";\npage${at};\n`])),
  });

  test("reads what matters first and follows imports to the rest", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ files: large(), name: "big" }), { limits: { maxFiles: 60 } });
    expect(validateCodebaseIndex(index)).toBe(true);
    expect(index.files).toHaveLength(60);
    for (const path of ["README.md", "package.json", "src/cli.ts", "src/deep/README.md", "src/deep/er/one.ts", "src/far/away/from/here/two.ts"]) expect(file(index, path)).toBeDefined();
    expect(index.files.filter(({ category }) => category === "test")).toHaveLength(9);
    expect(index.skipped).toEqual([expect.objectContaining({ reason: "over-file-budget", count: 406 - 60 })]);
    expect(index.skipped[0]!.paths).toHaveLength(40);
    expect(index.limits.maxFiles).toBe(60);
  });

  test("respects the byte budget and says so", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ files: large(), name: "big" }), { limits: { maxTotalBytes: 3000 } });
    expect(index.stats.analysedBytes).toBeLessThanOrEqual(3000);
    expect(index.skipped.map(({ reason }) => reason)).toEqual(["over-byte-budget"]);
    expect(file(index, "src/far/away/from/here/two.ts")).toBeDefined();
  });

  test("drops the least useful symbols to fit the size limit, details before names", async () => {
    const files = { ...large(), "src/core.ts": Array.from({ length: 200 }, (_, at) => `/** Helper number ${at} of many. */\n${at % 2 ? "export " : ""}function helper${at}(first: string, second: number): string { return first + second; }`).join("\n") };
    const whole = (await buildCodebaseIndex(createMemorySource({ files, name: "big" }))).index;
    const size = utf8Length(JSON.stringify(whole));
    const small = (await buildCodebaseIndex(createMemorySource({ files, name: "big" }), { limits: { maxIndexBytes: size - 15_000 } })).index;
    expect(validateCodebaseIndex(small)).toBe(true);
    expect(utf8Length(JSON.stringify(small))).toBeLessThanOrEqual(size - 15_000);
    const core = file(small, "src/core.ts");
    // Every exported helper is still there; what went is detail, and names nobody else can use.
    expect(core.symbols.filter(({ exported }) => exported)).toHaveLength(100);
    expect(core.symbolsOmitted ?? 0).toBeLessThan(100);
    expect(core.symbols.length + (core.symbolsOmitted ?? 0)).toBe(200);
    expect(core.symbols.some(({ exported, signature }) => !exported && signature)).toBe(false);
    expect(small.stats.symbols).toBe(whole.stats.symbols);
  });
});

describe("what files say about each other", () => {
  test("types, declarations and postponed imports do not make a circle", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "circles", files: {
      "a.ts": `import type { B } from "./b.js";\nexport class A { b?: B; }\n`, "b.ts": `import { A } from "./a.js";\nexport class B extends A {}\n`,
      "c.py": `def later():\n    from d import run\n    run()\n\ndef name():\n    return 1\n`, "d.py": `from c import name\n\ndef run():\n    return name()\n`,
      "x.js": `const y = require("./y");\nexports.x = () => y.y();\n`, "y.js": `const x = require("./x");\nexports.y = () => x.x();\n`,
    } }));
    expect(index.cycles.map((cycle) => named(index, cycle))).toEqual([["x.js", "y.js"]]);
    expect(file(index, "a.ts")).toMatchObject({ layer: 0, imports: [{ names: ["B"], loose: true }] });
    expect(file(index, "a.ts").imports[0]).not.toHaveProperty("late");
    expect(file(index, "b.ts").layer).toBe(1);
    expect(file(index, "c.py")).toMatchObject({ layer: 0, imports: [{ names: ["run"], loose: true, late: true }] });
    expect(file(index, "x.js").layer).toBe(file(index, "y.js").layer);
  });

  test("a program is followed into what it brings in only when it runs, but not into types", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "tides", files: {
      "tides/__init__.py": "", "tides/coast.py": `def high():\n    return 3\n`,
      "tides/show.py": `from tides.__main__ import WIDTH\nfrom tides.coast import high\n\ndef show():\n    print("~" * WIDTH * high())\n`,
      "tides/__main__.py": `WIDTH = 4\n\ndef main():\n    from tides.show import show\n    show()\n\nif __name__ == "__main__":\n    main()\n`,
    } }));
    expect(index.cycles).toEqual([]);
    expect(index.hotPaths.map((path) => named(index, path.files))).toEqual([["tides/__main__.py", "tides/show.py", "tides/coast.py"]]);
    const typed = await buildCodebaseIndex(createMemorySource({ name: "tides", files: {
      "package.json": `{ "name": "tides", "bin": "main.ts" }`, "main.ts": `#!/usr/bin/env node\nimport type { Coast } from "./coast.js";\nimport { show } from "./show.js";\nshow({ name: "north" } satisfies Coast);\n`,
      "coast.ts": `import { widest } from "./widest.js";\nexport interface Coast { name: string; }\nexport const all = () => widest();\n`, "widest.ts": `export const widest = () => 9;\n`, "show.ts": `export const show = (one: { name: string }) => console.log(one.name);\n`,
    } }));
    expect(typed.index.hotPaths.map((path) => named(typed.index, path.files))).toEqual([["main.ts", "show.ts"]]);
  });

  test("a barrel passes its importance on to the files behind it", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "barrel", files: {
      "src/index.ts": `export { work } from "./work.js";\n`, "src/work.ts": `export function work() { return 1; }\n`,
      ...Object.fromEntries(["a", "b", "c"].map((name) => [`app/${name}.ts`, `import { work } from "../src/index.js";\nwork();\n`])),
    } }));
    expect(file(index, "src/work.ts").rank).toBeGreaterThan(2 * file(index, "src/index.ts").rank);
  });

  test("programs, pages and frameworks are recognised as places to start", async () => {
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "many", files: {
      "web/index.html": `<html><script src="https://cdn.example.org/x.js"></script>\n<script type="module" src="/src/start.ts"></script></html>`, "web/src/start.ts": `import { go } from "./go.js";\ngo();\n`, "web/src/go.ts": "export const go = () => 1;\n",
      "tool/package.json": `{ "name": "tool", "bin": "bin/run.js" }`, "tool/bin/run.js": `#!/usr/bin/env node\nimport "../dist/src/main.js";\n`, "tool/src/main.ts": `export const main = () => 1;\nmain();\n`,
      "cmd/serve/main.go": `package main\n\nfunc main() {}\n`, "app/src/main/java/org/x/PetController.java": `package org.x;\n@Controller\npublic class PetController {}\n`,
      "job/__main__.py": `print("hi")\n`, "examples/demo.py": `if __name__ == "__main__":\n    print("hi")\n`,
    } }));
    const found = Object.fromEntries(index.entryPoints.map(({ file: at, kind, name }) => [index.files[at]!.path, `${kind} ${name}`]));
    expect(found).toEqual({
      "tool/bin/run.js": "bin tool", "web/src/start.ts": "convention index.html", "cmd/serve/main.go": "main-function serve",
      "app/src/main/java/org/x/PetController.java": "convention PetController", "job/__main__.py": "convention job",
    });
    // A page leads to its script, and a compiled command to its source.
    expect(named(index, file(index, "web/index.html").imports.map(({ to }) => to))).toEqual(["web/src/start.ts"]);
    expect(named(index, file(index, "tool/bin/run.js").imports.map(({ to }) => to))).toEqual(["tool/src/main.ts"]);
  });

  test("examples and type declarations are where to start only when there is nothing else", async () => {
    const entries = async (files: Record<string, string>) => { const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "pack" })); return index.entryPoints.map(({ file, kind }) => `${kind} ${index.files[file]!.path}`).sort(); };
    const example = { "examples/show.js": "#!/usr/bin/env node\nconst { pack } = require(\"../\");\nconsole.log(pack(\"ab\"));\n" };
    const types = { "typings/index.d.ts": "export function pack(text: string): string;\n" };
    const code = { "index.js": "exports.pack = (text) => text;\n" };
    expect(await entries({ ...example, ...types, ...code, "package.json": `{ "name": "pack", "main": "index.js", "types": "typings/index.d.ts" }` })).toEqual(["exports index.js"]);
    expect(await entries({ ...types, "package.json": `{ "name": "pack", "types": "typings/index.d.ts" }` })).toEqual(["exports typings/index.d.ts"]);
    expect(await entries(example)).toEqual(["main-function examples/show.js"]);
  });

  test("among several libraries the one named after the project comes first", async () => {
    const library = (name: string) => ({ [`${name}/${name}.gemspec`]: `Gem::Specification.new do |s|\n  s.name = "${name}"\n  s.version = "1.0"\nend\n`, [`${name}/lib/${name}.rb`]: `require "${name}/more"\n\nmodule ${name[0]!.toUpperCase()}${name.slice(1)}\n  def self.run(text)\n    text\n  end\nend\n`, [`${name}/lib/${name}/more.rb`]: "MORE = 1\n" });
    const entries = async (name: string) => { const { index } = await buildCodebaseIndex(createMemorySource({ files: { ...library("aides"), ...library("pattern") }, name })); return index.entryPoints.map((entry) => entry.name); };
    expect(await entries("pattern")).toEqual(["pattern", "aides"]);
    expect(await entries("aides")).toEqual(["aides", "pattern"]);
  });

  test("a C library without a folder for its headers is entered through the one named after it", async () => {
    const entries = async (files: Record<string, string>) => { const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "cKit" })); return index.entryPoints.map(({ file, kind, reason }) => `${kind} ${index.files[file]!.path}: ${reason}`).sort(); };
    const files = {
      "ckit.h": "#ifndef CKIT_H\n#define CKIT_H\nCKIT_PUBLIC(int) ckit_read(const char *text);\n#endif\n",
      "ckit.c": "#include \"ckit.h\"\n\nint ckit_read(const char *text) {\n  return text ? 1 : 0;\n}\n",
      "extra.h": "int extra(void);\n", "extra.c": "#include \"ckit.h\"\n#include \"extra.h\"\n\nint extra(void) {\n  return ckit_read(\"\");\n}\n",
      "fuzzing/run.c": "#include \"../ckit.h\"\n\nint main(void) {\n  return ckit_read(\"a\");\n}\n",
    };
    expect(await entries(files)).toEqual(["exports ckit.c: What `ckit.h` declares is written here.", "exports ckit.h: Programs that use this library write `#include \"ckit.h\"`."]);
    // A program that happens to have such a header starts where it starts.
    expect((await entries({ ...files, "start.c": "#include \"ckit.h\"\n\nint main(void) {\n  return ckit_read(\"a\");\n}\n" })).map((entry) => entry.split(":")[0])).toEqual(["main-function start.c"]);
  });

  test("of the files behind a C header, its users start in the one that they call", async () => {
    const work = (name: string) => `int ${name}(int a) {\n  int b = a;\n  b += 1;\n  b *= 2;\n  b -= 3;\n  b /= 4;\n  return b;\n}\n`;
    const files = {
      "include/pool.h": "int pool_open(int a);\nint pool_run(int a);\nint pool_first(int a);\nint pool_second(int a);\nint pool_third(int a);\n",
      // This system has none of it, and that one has all of it in one file.
      "src/none.c": `#include "pool.h"\n${["open", "run", "first", "second", "third"].map((name) => `int pool_${name}(int a) {\n  return -1;\n}\n`).join("\n")}`,
      "src/win/all.c": `#include "pool.h"\n${["open", "run", "first", "second", "third"].map((name) => work(`pool_${name}`)).join("\n")}`,
      "src/unix/files.c": `#include "pool.h"\n${["first", "second", "third"].map((name) => work(`pool_${name}`)).join("\n")}`,
      "src/unix/core.c": `#include "pool.h"\n${["open", "run"].map((name) => work(`pool_${name}`)).join("\n")}`,
      ...Object.fromEntries(["one", "two", "three"].map((name) => [`test/${name}.c`, `#include "pool.h"\n\nint test_${name}(void) {\n  return pool_run(pool_open(1));\n}\n`])),
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "libpool" }));
    expect(index.entryPoints.map(({ file: at, reason }) => `${index.files[at]!.path}: ${reason}`)).toEqual([
      "include/pool.h: Programs that use this library write `#include \"pool.h\"`.", "src/unix/core.c: `pool_open` and `pool_run`, which `pool.h` declares, are written here.",
    ]);
  });

  test("a header declares the functions of a namespace, and none that another file keeps to itself", async () => {
    const files = {
      "draw.h": "#pragma once\n\nnamespace Draw {\n  DRAW_API void Begin(int width);\n  DRAW_API void End();\n  DRAW_API void Note(const char* text);\n}\n",
      "notes.cpp": "#include \"draw.h\"\n\nstatic void Note(int kind, const char* text)\n{\n    if (kind > 0)\n        Write(text);\n    Flush();\n    Close();\n}\n\nvoid Draw::Note(const char* text)\n{\n    Note(1, text);\n}\n",
      "draw.cpp": "#include \"draw.h\"\n\nstruct Page { void End(); };\n\nvoid Page::End()\n{\n    Close();\n}\n\nvoid Draw::Begin(int width)\n{\n    Open(width);\n    if (width > 100)\n        Flush();\n    Clear();\n    Start();\n}\n\nvoid Draw::End()\n{\n    Flush();\n}\n",
      "examples/small.cpp": "#include \"../draw.h\"\n\nint main() {\n  Draw::Begin(20);\n  Draw::End();\n  return 0;\n}\n",
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "draw" }));
    expect(index.entryPoints.filter(({ kind }) => kind === "exports").map(({ file: at, reason, line }) => `${index.files[at]!.path}:${line ?? "-"} ${reason}`)).toEqual([
      "draw.h:- Programs that use this library write `#include \"draw.h\"`.", "draw.cpp:10 `Draw::Begin` and `Draw::End`, which `draw.h` declares, are written here.",
    ]);
  });

  test("a shelf of small C libraries is entered through the headers that its README lists", async () => {
    const library = (name: string) => `// ${name}.h: one file, to be put into any program.\nint ${name}_run(int a);\n#ifdef ${name.toUpperCase()}_TRY\nint main(void) {\n  return ${name}_run(1);\n}\n#endif\n`;
    const files = {
      "README.md": "# shelf\n\nSmall libraries of one file each for C.\n\n* [zip.h](zip.h)\n* [sort.h](sort.h)\n* [draw.h](draw.h)\n",
      "zip.h": library("zip"), "sort.h": library("sort"), "draw.h": library("draw"), "inner.h": library("inner"), "deprecated/shelf.h": library("shelf"),
      "tests/draw.c": "#include \"../draw.h\"\n\nint test(void) {\n  return draw_run(1);\n}\n", "deprecated/try.c": "#include \"shelf.h\"\n\nint main(void) {\n  return shelf_run(1);\n}\n",
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "shelf" }));
    expect(index.entryPoints.map(({ file: at, kind }) => `${kind} ${index.files[at]!.path}`)).toEqual(["exports draw.h", "exports sort.h", "exports zip.h"]);
  });

  test("a collection of scripts starts with the command that is named after it", async () => {
    const entries = async (files: Record<string, string>, name = "walk") => { const { index } = await buildCodebaseIndex(createMemorySource({ files, name })); return index.entryPoints.map(({ file: at, name: called, reason }) => `${called} ${index.files[at]!.path}: ${reason}`); };
    const script = "#!/bin/sh\ngo() {\n  echo on\n}\ngo\n";
    // Its first command runs the others by how their names begin.
    const files = { "libexec/walk": "#!/bin/sh\ncommand=\"$1\"\nexec \"walk-$command\" \"$@\"\n", "libexec/walk-down": script, "libexec/walk-up": script, "plugins/count/bin/walk-count": script };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "walk" }));
    expect(index.hotPaths[0]!.entry).toBe(0);
    expect(named(index, index.hotPaths[0]!.files)[0]).toBe("libexec/walk");
    expect(await entries(files)).toEqual(["walk libexec/walk: This file is the `walk` command.", "walk-count plugins/count/bin/walk-count: This file is the `walk-count` command."]);
    expect(await entries({ "walk.sh": script, "install.sh": script, "completions/walk": script })).toEqual(["walk walk.sh: The script named after the project is where it starts.", "install install.sh: `install.sh` is run by hand or by a container to set things up."]);
    // One without a name of its own is known by what the README does with it, unless that is a tool everybody has.
    const readme = "# hills\n\nWalks over hills of folders.\n\n```sh\nstroll up\npip install stroll\n```\n";
    expect(await entries({ "README.md": readme, "src/stroll": script, "src/pip": script }, "hills")).toEqual(["stroll src/stroll: The README runs this file as the `stroll` command."]);
  });

  test("a program that the README runs by its path is where to start, and preparing the project is not", async () => {
    const program = "import model\n\nfor step in range(9):\n    model.learn(step)\n";
    const files = { "README.md": "# tiny\n\nLearns to write from very little text.\n\n```sh\npython setup.py install\npython data/prepare.py\npython train.py --steps=9\npython train.py --steps=90\npython sample.py\n```\n", "train.py": program, "sample.py": program, "setup.py": "from setuptools import setup\nsetup(name=\"tiny\")\n", "model.py": "def learn(step):\n    return step\n", "data/prepare.py": "text = open(\"a.txt\").read()\n\nif __name__ == \"__main__\":\n    print(text)\n" };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "tiny" }));
    expect(index.entryPoints.slice(0, 2).map(({ file: at, kind, reason }) => `${kind} ${index.files[at]!.path}: ${reason}`)).toEqual([
      "main-function train.py: The README runs this file with `python train.py --steps=9`.", "main-function sample.py: The README runs this file with `python sample.py`.",
    ]);
  });

  test("among the programs of a project its server is the project, and its tools stand behind it", async () => {
    const program = (header: string) => `#include "${header}"\n\nint main(void) {\n  return serve(1);\n}\n`;
    const files = { "src/serve.h": "int serve(int a);\n", "src/serve.c": "#include \"serve.h\"\n\nint serve(int a) {\n  return a;\n}\n", "src/cli.c": program("serve.h"), "src/server.c": program("serve.h") };
    const first = async (readme: string) => { const { index } = await buildCodebaseIndex(createMemorySource({ files: { ...files, "README.md": `# rows\n\nKeeps rows of data in memory for others.\n\n${readme}` }, name: "rows" })); return index.entryPoints.map(({ name }) => name); };
    expect(await first("Start `rows-server`, then talk to it with `rows-cli`.\n")).toEqual(["rows-server", "rows-cli"]);
    expect(await first("```sh\n./rows-cli\n```\n\n```sh\n./src/rows-server rows.conf\n./src/rows-server all.conf\n```\n")).toEqual(["rows-server", "rows-cli"]);
  });

  test("a library with a command of its own starts where the README shows it first", async () => {
    const files = { "pyproject.toml": "[project]\nname = \"flagon\"\nversion = \"1.0\"\n\n[project.scripts]\nflagon = \"flagon.cli:main\"\n", "src/flagon/__init__.py": "from .app import Flagon as Flagon\n", "src/flagon/app.py": "class Flagon:\n    def pour(self):\n        return 1\n", "src/flagon/cli.py": "def main():\n    from .app import Flagon\n    return Flagon().pour()\n" };
    const first = async (examples: string) => { const { index } = await buildCodebaseIndex(createMemorySource({ files: { ...files, "README.md": `# flagon\n\nflagon is a small frame for pages.\n\n${examples}` }, name: "flagon" })); return index.files[index.entryPoints[0]!.file]!.path; };
    const [taken, run] = ["```python\nfrom flagon import Flagon\n```\n", "```sh\nflagon run\n```\n"];
    expect(await first(taken + run)).toBe("src/flagon/__init__.py");
    expect(await first(run + taken)).toBe("src/flagon/cli.py");
  });

  test("a library that names no start is entered through what its tests use most", async () => {
    const type = (name: string, more = "") => `namespace Acme.Rows\n{\n    public class ${name}\n    {\n        public static int Read(int row)\n        {\n            return ${more || "row"};\n        }\n    }\n}\n`;
    const files = {
      "Src/Acme.Rows/Table.cs": type("Table", "Column.Read(row) + Cell.Read(row)"), "Src/Acme.Rows/Column.cs": type("Column", "Cell.Read(row)"), "Src/Acme.Rows/Cell.cs": type("Cell"),
      ...Object.fromEntries(["One", "Two", "Three", "Four", "Five", "Six"].map((name) => [`Src/Acme.Rows.Tests/${name}.cs`, `using Acme.Rows;\n\nnamespace Acme.Rows.Tests\n{\n    public class ${name}\n    {\n        public int Reads()\n        {\n            return Column.Read(1);\n        }\n    }\n}\n`])),
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "Acme.Rows" }));
    expect(index.entryPoints.map(({ file: at, name, reason }) => `${name} ${index.files[at]!.path}: ${reason}`)).toEqual(["Column Src/Acme.Rows/Column.cs: More of the tests use this file than any other."]);
  });

  test("a package that is kept from the public stands behind the one that is for others", async () => {
    const member = (name: string, more: object = {}) => ({ [`packages/${name}/package.json`]: JSON.stringify({ name: `@rows/${name}`, main: "index.js", ...more }), [`packages/${name}/index.js`]: `export function ${name}(text) {\n  return text;\n}\n` });
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "table", files: { "package.json": `{ "name": "all", "private": true, "workspaces": ["packages/*"] }`, ...member("inner", { private: true, exports: "./index.js" }), ...member("reader") } }));
    expect(index.entryPoints.map(({ name }) => name)).toEqual(["@rows/reader", "@rows/inner"]);
  });

  test("a Rust file with a `fn main` is a program only where Cargo builds one", async () => {
    const main = "fn main() {\n    println!(\"on\");\n}\n";
    const entries = async (files: Record<string, string>) => { const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "punct" })); return index.entryPoints.map(({ file, kind }) => `${kind} ${index.files[file]!.path}`).sort(); };
    const crate = { "Cargo.toml": "[package]\nname = \"punct\"\nversion = \"0.1.0\"\n", "src/lib.rs": "/// Reads one sign.\npub fn read(text: &str) -> usize {\n    text.len()\n}\n" };
    expect(await entries({ ...crate, "try_new_things.rs": main, "src/bin/show.rs": main })).toEqual(["exports src/lib.rs", "main-function src/bin/show.rs"]);
    expect(await entries({ ...crate, "Cargo.toml": `${crate["Cargo.toml"]}\n[[bin]]\nname = \"tool\"\npath = \"tool/start.rs\"\n`, "tool/start.rs": main })).toEqual(["bin tool/start.rs", "exports src/lib.rs"]);
    // Without a manifest somebody hands the file to the compiler.
    expect(await entries({ "hello.rs": main })).toEqual(["main-function hello.rs"]);
  });

  test("what Electron runs is an app, and a package that only tests with it is still for others", async () => {
    const made = async (more: object) => {
      const manifest = { name: "notes-app", main: "dist/main.js", devDependencies: { electron: "40.0.0" }, ...more };
      const { index } = await buildCodebaseIndex(createMemorySource({ name: "notes-app", files: { "package.json": JSON.stringify(manifest), "src/main.ts": "export function open(path: string) {\n  return path.trim();\n}\n", "tsconfig.json": `{ "compilerOptions": { "rootDir": "src", "outDir": "dist" } }\n` } }));
      return index.entryPoints.map(({ kind, name, reason, file: at }) => [index.files[at]!.path, kind, name, reason]);
    };
    const app = [["src/main.ts", "main-function", "notes-app", "Electron starts the `notes-app` app with this file."]];
    for (const start of ["electron .", "tsc && NODE_ENV=production npx electron --inspect .", "electron-builder --linux deb"]) expect(await made({ scripts: { start } })).toEqual(app);
    expect(await made({ scripts: { test: "electron-mocha test" } })).toEqual([["src/main.ts", "exports", "notes-app", "Programs that depend on `notes-app` import this file."]]);
  });

  test("a compiled file named by a package leads to its source, where the compiler's settings say it is", async () => {
    const start = async (files: Record<string, string>) => {
      const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "pack" }));
      return index.entryPoints.map(({ kind, file }) => `${kind} ${index.files[file]!.path}`);
    };
    const [code, other] = ["export function pack(text) {\n  const parts = text.split(\"\");\n  return parts.join(\"-\");\n}\n", "export const other = 1;\n"];
    const manifest = (main: string) => `{ "name": "pack", "main": "${main}" }`;
    expect(await start({ "package.json": manifest("./made/index.js"), "tsconfig.dist.json": `{\n  // Only the library.\n  "compilerOptions": { "outDir": "./made", "rootDir": "code" },\n}\n`, "code/index.ts": code, "src/index.ts": other })).toEqual(["exports code/index.ts"]);
    // The one folder it reads says the same.
    expect(await start({ "package.json": manifest("made/index.js"), "tsconfig.json": `{ "compilerOptions": { "outDir": "made" }, "include": ["code/**/*"] }`, "code/index.ts": code, "src/index.ts": other })).toEqual(["exports code/index.ts"]);
    // Without settings the usual names are tried.
    expect(await start({ "package.json": manifest("distribution/index.js"), "source/index.ts": code })).toEqual(["exports source/index.ts"]);
  });

  test("the README says which of several programs comes first, and what a library without a manifest is for", async () => {
    const program = (name: string) => `export function ${name}(words) {\n  const said = words.join(" ");\n  console.log("${name}", said);\n  return said;\n}\n\n${name}(process.argv.slice(2));\n`;
    const files = { "package.json": `{ "name": "seeds", "bin": { "check": "./check.js", "sow": "./sow.js" } }`, "check.js": program("check"), "sow.js": program("sow") };
    const first = async (readme: string) => { const { index } = await buildCodebaseIndex(createMemorySource({ files: { ...files, "README.md": `# Seeds\n\nSows seeds in rows.\n\n${readme}` }, name: "seeds" })); return index.entryPoints.map(({ name }) => name); };
    expect(await first("")).toEqual(["check", "sow"]);
    expect(await first("```sh\nsow carrots\ncheck\n```\n")).toEqual(["sow", "check"]);

    const { index } = await buildCodebaseIndex(createMemorySource({ name: "tiny", files: {
      "README.md": "# tiny\n\nCounts with numbers that remember.\n\n```python\na = Value(2)\nb = Value(3)\nprint((a + b + Value(4)).data)\n```\n",
      "tiny/draw.py": "import tiny.engine\nimport tiny.colours\n\ndef picture(value):\n    return tiny.colours.paint(value.data)\n",
      "tiny/colours.py": "def paint(number):\n    return str(number)\n",
      "tiny/engine.py": "class Value:\n    def __init__(self, data):\n        self.data = data\n\n    def __add__(self, other):\n        return Value(self.data + other.data)\n",
    } }));
    expect(index.entryPoints[0]).toEqual({ kind: "exports", file: index.files.findIndex(({ path }) => path === "tiny/engine.py"), name: "engine", reason: "The README shows how to use `Value`, which this file declares.", line: 1 });
  });

  test("a program called readme is not one, and a description of the package file does not describe the project", async () => {
    const files = {
      "README.md": "# walk\n\nPrints every folder below the one it is given, deepest first.\n",
      "package.json": `{ "name": "walk", "description": "Needed for the linter only, see Cargo.toml", "bin": "src/walk.js" }`,
      "src/walk.js": "export function walk(root) {\n  return [root];\n}\n",
      "scripts/readme.ts": "/** Writes the table of options into the front page. */\nexport const write = () => 1;\n", "scripts/other.ts": "export const other = 1;\n",
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "walk", files }));
    expect(index.readme!.path).toBe("README.md");
    expect(JSON.stringify(index.modules)).not.toContain("linter");
    expect(index.modules.find(({ path }) => path === "scripts")!.purposeSource).toBe("derived");
    const { "README.md": _, ...unnamed } = files;
    expect((await buildCodebaseIndex(createMemorySource({ name: "walk", files: { ...unnamed, "readme.ts": files["scripts/readme.ts"] } }))).index.readme).toBeNull();
    // The same words do count when they are about what the README is about.
    const same = { ...files, "package.json": `{ "name": "walk", "description": "Every folder below another, deepest first", "bin": "src/walk.js" }` };
    expect((await buildCodebaseIndex(createMemorySource({ name: "walk", files: same }))).index.modules.find(({ path }) => path === "src")!.purpose).toBe("Every folder below another, deepest first.");
  });

  test("reads directory notes from lists, tables and drawn trees", () => {
    const text = [
      "- `src/api/`: talks to the server", "- `src/ui/` draws what the reader sees", "* **`lib/`** — shared helpers for both", "- `make test` runs everything",
      "", "| Path | What it is |", "| --- | --- |", "| `src/db/` | Tables and migrations of the app |", "| `test/` | root: `bun test` |",
      "", "├── tools/         # scripts for the release", "│   └── ci/        # what the build server runs", "└── web/", "    └── pages/     # one file per address",
    ].join("\n");
    expect(Object.fromEntries(directoryNotes([text]))).toEqual({
      "src/api": "Talks to the server", "src/ui": "Draws what the reader sees", lib: "Shared helpers for both", "src/db": "Tables and migrations of the app",
      tools: "Scripts for the release", "tools/ci": "What the build server runs", "web/pages": "One file per address",
    });
  });

  test("either licence may be chosen when a project offers two", async () => {
    const apache = "Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/\n\nTERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION\n";
    const { index } = await buildCodebaseIndex(createMemorySource({ name: "two", files: { "LICENSE-MIT": NOTES.LICENSE!, "LICENSE-APACHE": apache, "a.ts": "export const a = 1;\n" } }));
    expect(index.license?.spdx).toBe("Apache-2.0 OR MIT");
  });
});

describe("the validator accepts whatever the builder makes", () => {
  test("on repositories of random files", async () => {
    await fc.assert(fc.asyncProperty(randomRepository, fc.constantFrom(1, 3, 1500), fc.constantFrom(2000, 1_500_000), async (files, maxFiles, maxIndexBytes) => {
      const build = async () => (await buildCodebaseIndex(createMemorySource({ files, name: "random" }), { limits: { maxFiles, maxIndexBytes } })).index;
      const index = await build();
      expect(validateCodebaseIndex(index)).toBe(true);
      expect(validateCodebaseIndex(JSON.parse(JSON.stringify(index)))).toBe(true);
      expect(JSON.stringify(await build())).toBe(JSON.stringify(index));
    }), { numRuns: 150 });
  }, 60_000);
});

describe("characters nobody can see", () => {
  test("do not get from the files into the words of the index", async () => {
    const [low, high] = [String.fromCharCode(1), String.fromCharCode(127)];
    // A short file full of them would be taken for a binary one, and left out.
    const rest = Array.from({ length: 40 }, (_, line) => `const line${line} = "${line}";`).join("\n");
    const files = {
      "a.ts": `/** Reads ${low}the ${high}file and closes it. */\nexport function read(${low}path: string) {\n  return path;\n}\n${rest}\n`,
      "b.py": `def one():\n    """Does ${low}one thing well."""\n    return 1\n${rest}\n`,
      "c.java": `!${low}\nclass Main { int one(int a) { return a; } }\n// ${rest.replaceAll("\n", "\n// ")}\n`,
      "README.md": `# Title${low} here\n\nThis is ${high}what it does for you.\n\n${"It reads one file and then another. ".repeat(20)}\n`,
      "package.json": JSON.stringify({ name: `x${low}y`, description: `Does ${low}things`, bin: { [`x${low}`]: "./a.ts" } }),
    };
    const { index } = await buildCodebaseIndex(createMemorySource({ files, name: "unseen" }));
    expect(validateCodebaseIndex(index)).toBe(true);
    expect(JSON.stringify(index)).not.toMatch(/\\u00(?:01|7f)|\u007f/);
    expect(index.files.find(({ path }) => path === "a.ts")!.symbols[0]).toMatchObject({ signature: "function read(path: string)", doc: "Reads the file and closes it." });
  });
});

describe("the file graph", () => {
  const graphs = fc.integer({ min: 1, max: 12 }).chain((size) => fc.array(
    fc.uniqueArray(fc.tuple(fc.nat(size - 1), fc.constantFrom("firm", "firm", "loose", "late")), { maxLength: 5, selector: ([to]) => to }), { minLength: size, maxLength: size },
  ).map((rows): Graph => rows.map((row, at) => row.filter(([to]) => to !== at).map(([to, how]) => ({ to, ...(how === "firm" ? {} : { loose: true as const }), ...(how === "late" ? { late: true as const } : {}) })))));

  test("agrees with a plain search on groups, layers, cycles and paths", () => {
    fc.assert(fc.property(graphs, (graph) => {
      const reach = graph.map((_, from) => { const seen = new Set([from]); for (const at of seen) for (const { to, loose } of graph[at]!) if (!loose) seen.add(to); return seen; });
      const groups = components(graph);
      const of = new Map(groups.flatMap((group, at) => group.map((member) => [member, at] as const)));
      expect([...of.keys()].sort((a, b) => a - b)).toEqual(graph.map((_, at) => at));
      graph.forEach((_, a) => graph.forEach((__, b) => expect(of.get(a) === of.get(b)).toBe(reach[a]!.has(b) && reach[b]!.has(a))));
      const layers = layersOf(graph);
      graph.forEach((edges, from) => { for (const { to, loose } of edges) if (!loose && of.get(from) !== of.get(to)) expect(layers[from]!).toBeGreaterThan(layers[to]!); });
      expect(cyclesOf(graph)).toHaveLength(groups.filter((group) => group.length > 1).length);

      // What a file carries is what would be out of reach without it. Where a program starts, even what is brought in late is run.
      const weights = graph.map((_, at) => 1 + at * 7);
      const without = (gone: number) => { const seen = new Set(gone === 0 ? [] : [0]); for (const at of seen) for (const { to, loose, late } of graph[at]!) if ((!loose || (at === 0 && late)) && to !== gone) seen.add(to); return seen; };
      const all = without(-1);
      expect([...distancesFrom(graph, 0).keys()].sort((a, b) => a - b)).toEqual([...all].sort((a, b) => a - b));
      expect([...carriedFrom(graph, 0, weights)].sort(([a], [b]) => a - b)).toEqual([...all].sort((a, b) => a - b).map((at) => { const left = without(at); return [at, [...all].filter((file) => !left.has(file)).reduce((sum, file) => sum + weights[file]!, 0)]; }));

      const ranks = rankFiles(graph, graph.map(() => 1));
      expect(Math.abs(ranks.reduce((sum, rank) => sum + rank, 0) - 1_000_000)).toBeLessThanOrEqual(graph.length);
      for (const { files } of pathsFrom(graph, 0, ranks.map((rank) => Math.sqrt(rank) - 200), 3, 8)) {
        expect(files[0]).toBe(0);
        expect(new Set(files).size).toBe(files.length);
        files.slice(1).forEach((to, step) => expect(graph[files[step]!]!.some((edge) => edge.to === to && (!edge.loose || (step === 0 && edge.late === true)))).toBe(true));
      }
    }), { numRuns: 500 });
  });
});
