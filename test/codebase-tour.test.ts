/** The guided tour: which stops it makes, that every claim it prints is true of the code, and that ids survive edits. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { buildCodebaseIndex, type BuiltIndex } from "../shared/codebase/build.js";
import { checkCitation } from "../shared/codebase/cite.js";
import { createMemorySource } from "../shared/codebase/source.js";
import { buildTour } from "../shared/codebase/tour.js";
import type { CodebaseTour, TourStop } from "../shared/codebase/types.js";
import { validateCodebaseTour } from "../shared/codebase/validate.js";
import { NOTES } from "./fixtures/codebase/notes-repository.js";
import { randomRepository } from "./fixtures/codebase/random-repository.js";

const build = (files: Readonly<Record<string, string>>, name = "jotter") => buildCodebaseIndex(createMemorySource({ files, name }));
const lead = ({ kind, path, symbols }: TourStop) => `${kind} ${path} ${symbols[0] ?? ""}`.trim();
const spans = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

/** What must hold of any tour, whatever the repository. */
function check({ index, files }: Pick<BuiltIndex, "index" | "files">, tour: CodebaseTour): void {
  expect(validateCodebaseTour(tour)).toBe(true);
  const paths = new Set(index.files.map(({ path }) => path));
  const modules = new Set(index.modules.map(({ path }) => path));
  const seen = new Set<string>();
  for (const stop of tour.stops) {
    expect(checkCitation(index, stop.citation, files.get(stop.path))).toEqual({ ok: true, excerptChecked: true });
    expect(modules.has(stop.module)).toBe(true);
    expect(stop.why).not.toMatch(/undefined|null|\[object|  |\.\./);
    expect(stop.why.split("`").length % 2).toBe(1);
    expect(stop.prerequisites.every((id) => seen.has(id))).toBe(true);
    seen.add(stop.id);
    const lines = files.get(stop.path)!.split("\n");
    for (const { via, line } of stop.next) {
      expect(via.split("`").length % 2).toBe(1);
      const [name, ...others] = spans(via);
      if (line === undefined) continue;
      // The line an edge points at has to show the connection the edge talks about.
      if (/^(?:calls|creates|renders|uses|has the method)/.test(via)) expect(lines[line - 1]).toContain(name!);
      else if (via.startsWith("reaches")) expect(lines[line - 1]).toContain(others[0]!.split(/\.|::|#/).pop()!);
      else if (via.startsWith("takes")) expect(others.length + 1).toBeGreaterThanOrEqual(2);
      else expect(paths.has(name!)).toBe(true);
    }
  }
}

describe("a tour of a small project", () => {
  test("follows the calls from its command, then shows the parts beside them", async () => {
    const built = await build(NOTES);
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    expect(tour.stops.map(lead)).toEqual([
      "orientation README.md Jotter",
      "layout package.json",
      "entry src/cli.ts main",
      "spine src/store/file.ts readNotes",
      "spine src/notebook.ts find",
      "spine src/search/word-index.ts lookUp",
      "spine src/search/rank.ts scoreNote",
      "module src/types.ts Note",
      "module src/search/words.ts splitWords",
      "module src/store/format.ts parseNotes",
      "tests test/notebook.test.ts",
      "change src/search/rank.ts rankNotes",
    ]);
    const [, , entry, , find, lookUp] = tour.stops;
    expect(entry!.title).toBe("Where `jot` starts");
    expect(entry!.next.map(({ to, via }) => [tour.stops.findIndex(({ id }) => id === to), via])).toEqual([[3, "reaches `readNotes` through `Notebook.open`"], [4, "calls `find`"]]);
    expect(find!.title).toBe("`Notebook.find`: the best matches for a query, best first");
    expect(find!.why).toStartWith("`main` calls it on line 16 of `src/cli.ts`.");
    expect(lookUp!.prerequisites).toEqual([find!.id]);
    expect(find!.excerpt.split("\n")[0]).toBe("  /** The best matches for a query, best first. */");
  });

  test("is the same every time, and as short as asked", async () => {
    const built = await build(NOTES);
    const whole = JSON.stringify(buildTour(built.index, built.files));
    expect(JSON.stringify(buildTour(built.index, new Map([...built.files].reverse())))).toBe(whole);
    for (const maxStops of [1, 2, 3, 5, 8, 12, 40]) {
      const tour = buildTour(built.index, built.files, { maxStops });
      check(built, tour);
      expect(tour.stops.length).toBeLessThanOrEqual(maxStops);
      expect(tour.stops[0]!.kind).toBe("orientation");
    }
  });

  test("keeps the ids of its stops when lines move", async () => {
    const before = await build(NOTES);
    const after = await build({ ...NOTES, "src/notebook.ts": `// Kept short on purpose.\n\n${NOTES["src/notebook.ts"]}` });
    const ids = ({ index, files }: BuiltIndex) => buildTour(index, files).stops.map(({ id }) => id);
    expect(ids(after)).toEqual(ids(before));
  });

  test("passes over files whose text is missing or is another version", async () => {
    const { index, files } = await build(NOTES);
    expect(buildTour(index, new Map()).stops).toEqual([]);
    const some = new Map([...files].filter(([path]) => !path.startsWith("src/search/")));
    some.set("src/types.ts", "export type Note = string;\n");
    const tour = buildTour(index, some);
    check({ index, files: some }, tour);
    expect(tour.stops.some(({ path }) => path.startsWith("src/search/") || path === "src/types.ts")).toBe(false);
    expect(tour.stops.length).toBeGreaterThan(5);
  });
});

describe("what the stops say", () => {
  test("what a package is built from is shown without its authors' addresses", async () => {
    const built = await build({
      "README.md": "# walk\n\nPrints every folder below the one it is given.\n",
      "package.json": `{\n  "name": "walk",\n  "version": "1.0.0",\n  "author": {\n    "name": "Sam",\n    "email": "sam@example.org"\n  },\n  "bin": "walk.js",\n  "scripts": {\n    "test": "node test.js"\n  }\n}\n`,
      "walk.js": "export function walk(root) {\n  const found = [root];\n  return found;\n}\n",
    }, "walk");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const layout = tour.stops.find(({ kind }) => kind === "layout")!;
    expect(layout.excerpt).not.toContain("@");
    expect(layout.excerpt).toStartWith(`  "bin": "walk.js",`);
  });

  test("a class too long to show at once leads on to its methods", async () => {
    const fields = ["rows", "marks", "names", "sizes", "dates", "kinds", "notes", "links", "parts"].map((name) => `    this.${name} = [];\n`).join("");
    const counts = ["one", "two", "three", "four", "five"].map((name, at) => `\n  ${name}() {\n    return this.rows.length > ${at};\n  }\n`).join("");
    const built = await build({
      "package.json": `{ "name": "shapes", "bin": "main.js" }`,
      "main.js": `const { Reader } = require("./reader");\n\nfunction main() {\n  const reader = new Reader();\n  return reader;\n}\n\nmain();\n`,
      "reader.js": `class Reader {\n  constructor() {\n${fields}  }\n\n  /** Read a file from start to end. */\n  readAll(path) {\n    return this.readRow(path).concat(this.rest(path));\n  }\n\n  readRow(path) {\n    const row = path.split(",");\n    this.rows.push(row);\n    return row;\n  }\n\n  rest(path) {\n    const rest = path.slice(1);\n    this.rows.push(rest);\n    return [rest];\n  }\n${counts}}\n\nmodule.exports = { Reader };\n`,
    }, "shapes");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const reader = tour.stops.find(({ symbols }) => symbols[0] === "Reader")!;
    const all = tour.stops.find(({ symbols }) => symbols[0] === "readAll")!;
    expect(reader.next.find(({ to }) => to === all.id)).toEqual({ to: all.id, via: "has the method `readAll`", line: 15 });
    expect([reader.startLine, reader.endLine]).toEqual([1, 12]);
    expect(all.title).toBe("`Reader.readAll`: read a file from start to end");
  });

  test("a class with a short constructor is shown with its first methods", async () => {
    const methods = Array.from({ length: 12 }, (_, at) => `\n  step${at}(rows) {\n    const next = rows.slice(${at});\n    return next.length > ${at} ? next : rows;\n  }\n`).join("");
    const built = await build({
      "package.json": `{ "name": "walk", "bin": "main.js" }`,
      "main.js": `const { Walker } = require("./walker");\n\nfunction main() {\n  const walker = new Walker();\n  return walker;\n}\n\nmain();\n`,
      "walker.js": `class Walker {\n  constructor() { this.at = 0; }\n${methods}}\n\nmodule.exports = { Walker };\n`,
    }, "walk");
    const { stops } = buildTour(built.index, built.files);
    const walker = stops.find(({ symbols }) => symbols[0] === "Walker")!;
    expect([walker.startLine, walker.endLine]).toEqual([1, 12]);
    expect(walker.excerpt).toContain("step1(rows)");
  });

  test("a row of files built to one pattern shows where the next one goes", async () => {
    const command = (name: string) => [`src/commands/${name}.ts`, `import { Command } from "../command";\n\n/** The ${name} command. */\nexport class ${name[0]!.toUpperCase()}${name.slice(1)}Command extends Command {\n  execute(words: string[]): string {\n    const text = words.join(" ");\n    return "${name} " + text;\n  }\n}\n`] as const;
    const names = ["add", "drop", "list", "show"];
    const built = await build({
      "package.json": `{ "name": "tasks", "bin": "src/main.ts" }`,
      "src/command.ts": "export abstract class Command {\n  abstract execute(words: string[]): string;\n}\n",
      ...Object.fromEntries(names.map(command)),
      "src/main.ts": `${names.map((name) => `import { ${name[0]!.toUpperCase()}${name.slice(1)}Command } from "./commands/${name}";`).join("\n")}\n\nconst commands = {\n${names.map((name) => `  ${name}: new ${name[0]!.toUpperCase()}${name.slice(1)}Command(),`).join("\n")}\n};\n\nexport function main(words: string[]): string {\n  const [name, ...rest] = words;\n  return commands[name as keyof typeof commands].execute(rest);\n}\n`,
    }, "tasks");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const change = tour.stops.find(({ kind }) => kind === "change")!;
    expect(change.title).toBe("Where you would add to `src/commands`");
    expect(change.why).toContain("each builds on `Command`");
    expect(change.excerpt).toContain("add: new AddCommand(),");
  });
});

/** Functions of no interest that give a part of a program its weight. */
const bulk = (name: string, count: number): string => `${Array.from({ length: count }, (_, at) => `function ${name}${at}(rows: number[]): number {\n  const all = rows.map((row) => row * ${at + 2});\n  return all.reduce((sum, row) => sum + row, ${at});\n}\n`).join("\n")}\nexport function ${name}(rows: number[]): number {\n  let total = 0;\n${Array.from({ length: count }, (_, at) => `  total += ${name}${at}(rows);\n`).join("")}  return total;\n}\n`;

/** A command with many subcommands and a page with several views, each with more than a thousand lines behind it. */
function scores(): Record<string, string> {
  const small = ["add", "drop", "list", "show", "sort", "undo", "move", "copy", "wipe", "note", "tally", "print"];
  const command = (name: string) => `import { ensureFolders } from "../setup.js";\n\n/** The ${name} command. */\nexport function ${name}Command(words: string[]): string {\n  const folder = ensureFolders(words[0] ?? ".");\n  const text = words.slice(1).join(" ");\n  return folder + "/${name} " + text;\n}\n`;
  return {
    "README.md": "# Scores\n\n> Some keep the score in chalk,\n> some keep it in the head,\n> and some who thought they had it\n> forgot it on the way to bed.\n\nScores keeps the points of board games while people play.\nIt is made for clubs.\n\nIt is a command for the desk and a page for the table.\n\n## Use\n\nRun `scores add`.\n",
    "package.json": `{\n  "name": "scores",\n  "bin": { "scores": "bin/scores.js" }\n}\n`,
    "bin/scores.js": `#!/usr/bin/env node\nimport { readFileSync } from "node:fs";\n\nfunction readVersion(text) {\n  const [first = "0"] = text.split(".");\n  const major = Number(first);\n  if (Number.isNaN(major)) return 0;\n  return major;\n}\n\nif (readVersion(process.versions.node) < 20) {\n  console.error("scores needs a newer Node.js");\n  process.exit(1);\n}\n\nawait import(new URL("../src/cli.ts", import.meta.url).href);\n`,
    "src/setup.ts": `/** Make the folders the scores are kept in. */\nexport function ensureFolders(root: string): string {\n  const parts = root.split("/");\n  const clean = parts.filter((part) => part !== "");\n  return clean.join("/");\n}\n`,
    ...Object.fromEntries(small.map((name) => [`src/commands/${name}.ts`, command(name)])),
    "src/serve.ts": `import { ensureFolders } from "./setup.js";\nimport { engine } from "./engine.js";\n\n/** Keep the scores of one evening and answer every table. */\nexport function serve(words: string[]): number {\n  const folder = ensureFolders(words[0] ?? ".");\n  const rows = words.map((word) => word.length + folder.length);\n  return engine(rows);\n}\n`,
    "src/engine.ts": bulk("engine", 260),
    "src/cli.ts": `import { serve } from "./serve.js";\n${small.map((name) => `import { ${name}Command } from "./commands/${name}.js";\n`).join("")}\nasync function run(words: string[]): Promise<string | number> {\n  const [command = "serve", ...rest] = words;\n  switch (command) {\n${small.map((name, at) => `    case "${name}": {\n      if (rest.length > ${at + 1}) throw new Error("${name} takes fewer words");\n      const said = ${name}Command(rest);\n      return said.trim();\n    }\n`).join("")}${`    case "serve": {\n      const tables = rest.map((word) => word.toLowerCase());\n      const total = serve(tables);\n      return total;\n    }\n`}${Array.from({ length: 12 }, (_, at) => `    case "old${at}": {\n      return "no longer there";\n    }\n`).join("")}    default:\n      return "unknown";\n  }\n}\n\nconst said = await run(process.argv.slice(2));\nconsole.log(said);\n`,
    "web/index.html": `<!doctype html>\n<div id="root"></div>\n<script type="module" src="./main.tsx"></script>\n`,
    "web/main.tsx": `import { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\nfunction renderApp() {\n  const root = createRoot(document.getElementById("root")!);\n  root.render(<App />);\n}\n\nrenderApp();\n`,
    "web/App.tsx": `import { lazy } from "react";\nimport { RouterProvider, createRouter, route } from "./router";\n\nconst Board = lazy(() => import("./pages/Board"));\nconst Rules = lazy(() => import("./pages/Rules"));\nconst routes = [\n  route("/", Board),\n  route("/rules", Rules),\n];\nconst router = createRouter({\n  routes,\n  title: "Scores",\n});\n\nexport function App() {\n  const title = document.title;\n  return (\n    <RouterProvider router={router} title={title} />\n  );\n}\n`,
    "web/router.tsx": `export const route = (path: string, page: unknown) => ({ path, page });\nexport const createRouter = (options: { routes: unknown[]; title: string }) => options;\nexport function RouterProvider({ router, title }: { router: unknown; title: string }) {\n  return <main data-router={String(router)}>{title}</main>;\n}\n`,
    "web/pages/Board.tsx": `import { drawBoard } from "../board/draw";\n\n/** Read the replays out of a saved game, oldest first. */\nexport function extractReplays(text: string): number[] {\n  const parts = text.split(",");\n  const numbers = parts.map(Number);\n  return numbers.filter((one) => !Number.isNaN(one));\n}\n\nexport default function Board() {\n  const rows = extractReplays("1,2,3");\n  const total = drawBoard(rows);\n  return (\n    <section>\n      <h1>Board</h1>\n      <p>{total}</p>\n    </section>\n  );\n}\n`,
    "web/pages/Board.test.ts": `import { expect, test } from "vitest";\nimport { extractReplays } from "./Board";\n\ntest("reads replays", () => {\n  expect(extractReplays("1,2")).toEqual([1, 2]);\n  expect(extractReplays("")).toEqual([0]);\n});\n`,
    "web/pages/Rules.tsx": `/** Read the marks out of a rule, first to last. */\nexport function extractMarks(text: string): string[] {\n  const parts = text.split(" ");\n  const marks = parts.filter((part) => part.startsWith("*"));\n  return marks.map((mark) => mark.slice(1));\n}\n\nexport default function Rules() {\n  const marks = extractMarks("*one two");\n  return (\n    <section>\n      <h1>Rules</h1>\n      <p>{marks.length}</p>\n    </section>\n  );\n}\n`,
    "web/pages/Rules.test.ts": `import { expect, test } from "vitest";\nimport { extractMarks } from "./Rules";\n\ntest("reads marks", () => {\n  expect(extractMarks("*a b")).toEqual(["a"]);\n  expect(extractMarks("a")).toEqual([]);\n});\n`,
    "web/board/draw.ts": bulk("drawBoard", 240),
  };
}

describe("a tour of more than one program", async () => {
  const built = await build(scores(), "scores");
  const tour = buildTour(built.index, built.files);
  const at = (name: string) => tour.stops.findIndex(({ symbols }) => symbols[0] === name);

  test("goes through both, and says which one the reader is in", () => {
    check(built, tour);
    const entries = tour.stops.flatMap(({ kind, path }, place) => kind === "entry" ? [{ path, place }] : []);
    expect(entries.map(({ path }) => path)).toEqual(["bin/scores.js", "web/main.tsx"]);
    const [command, page] = entries.map(({ place }) => place) as [number, number];
    expect(tour.stops[command]!.why).toContain("belongs to two programs: the `scores` command, which starts here, and the page `web/index.html`.");
    expect(tour.stops[page]!.why).toContain("This is the page `web/index.html`, the other program");
    const spine = (from: number, to: number) => tour.stops.slice(from + 1, to).filter(({ kind }) => kind === "spine");
    const [first, second] = [spine(command, page), spine(page, tour.stops.length)];
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(second.length).toBeGreaterThanOrEqual(2);
    for (const { why } of first) expect(why).toContain("This is part of the `scores` command.");
    for (const { why } of second) expect(why).toContain("This is part of the page `web/index.html`.");
    // The second program does not start where the first one ends.
    expect(tour.stops[page]!.prerequisites).toEqual([tour.stops[command - 1]!.id]);
  });

  test("a script that only checks a version is entered where it hands over", () => {
    const entry = tour.stops.find(({ kind }) => kind === "entry")!;
    expect(entry.excerpt).toContain("await import(");
    expect(entry.why).toContain("Line 16 loads `src/cli.ts`, and the work goes on there.");
  });

  test("a choice of many commands is followed where most of the code is", () => {
    const run = tour.stops[at("run")]!;
    expect(run.excerpt).toContain("serve(tables)");
    expect(run.endLine - run.startLine).toBeLessThan(40);
    expect(run.why).toMatch(/`run` is \d+ lines long; these are the ones that lead on\./);
    expect(at("serve")).toBe(at("run") + 1);
    // What every command calls to prepare itself is not where the work is.
    expect(tour.stops.filter(({ kind }) => kind === "spine").map(({ symbols }) => symbols[0])).not.toContain("ensureFolders");
  });

  test("a page is reached through the router that loads it", () => {
    const [app, board] = [tour.stops[at("App")]!, tour.stops[at("Board")]!];
    expect(at("Board")).toBe(at("App") + 1);
    expect(app.next.find(({ to }) => to === board.id)).toEqual({ to: board.id, via: "reaches `web/pages/Board.tsx` through `router`", line: 18 });
    expect(board.why).toContain("`App` reaches this through `router` on line 18 of `web/App.tsx`.");
  });

  test("a part is known by what others take from it, not by a helper of one page", () => {
    expect(tour.stops.map(({ symbols }) => symbols[0])).not.toContain("extractMarks");
  });

  test("starts the README where it says what the project is", () => {
    const [orientation] = tour.stops;
    expect([orientation!.startLine, orientation!.endLine]).toEqual([8, 11]);
    expect(orientation!.why).toStartWith("Scores keeps the points of board games while people play. It is made for clubs.");
  });
});

test("tours of random repositories are valid and true", async () => {
  await fc.assert(fc.asyncProperty(randomRepository, fc.option(fc.integer({ min: 1, max: 20 }), { nil: undefined }), async (files, maxStops) => {
    const built = await build(files, "random");
    const tour = buildTour(built.index, built.files, maxStops === undefined ? {} : { maxStops });
    check(built, tour);
    expect(JSON.stringify(buildTour(built.index, built.files, maxStops === undefined ? {} : { maxStops }))).toBe(JSON.stringify(tour));
  }), { numRuns: 200 });
}, 60_000);
