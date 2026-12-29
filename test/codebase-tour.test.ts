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
      if (/^(?:calls|creates|uses|has the method)/.test(via)) expect(lines[line - 1]).toContain(name!);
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
      "spine src/notebook.ts find",
      "spine src/notebook.ts add",
      "spine src/search/word-index.ts insert",
      "spine src/search/words.ts splitWords",
      "module src/store/file.ts readNotes",
      "module src/types.ts Note",
      "module src/store/format.ts parseNotes",
      "tests test/notebook.test.ts",
      "change src/search/rank.ts rankNotes",
    ]);
    const [, , entry, find, , insert] = tour.stops;
    expect(entry!.title).toBe("Where `jot` starts");
    expect(entry!.next.map(({ to, via }) => [tour.stops.findIndex(({ id }) => id === to), via])).toEqual([[3, "calls `find`"], [4, "calls `add`"]]);
    expect(find!.title).toBe("`Notebook.find`: the best matches for a query, best first");
    expect(find!.why).toStartWith("`main` calls it on line 16 of `src/cli.ts`.");
    expect(insert!.prerequisites).toEqual([tour.stops[4]!.id]);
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
  test("a class too long to show at once leads on to its methods", async () => {
    const counts = ["one", "two", "three", "four", "five"].map((name, at) => `\n  ${name}() {\n    return this.rows.length > ${at};\n  }\n`).join("");
    const built = await build({
      "package.json": `{ "name": "shapes", "bin": "main.js" }`,
      "main.js": `const { Reader } = require("./reader");\n\nfunction main() {\n  const reader = new Reader();\n  return reader;\n}\n\nmain();\n`,
      "reader.js": `class Reader {\n  constructor() {\n    this.rows = [];\n  }\n\n  /** Read a file from start to end. */\n  readAll(path) {\n    return this.readRow(path).concat(this.rest(path));\n  }\n\n  readRow(path) {\n    const row = path.split(",");\n    this.rows.push(row);\n    return row;\n  }\n\n  rest(path) {\n    const rest = path.slice(1);\n    this.rows.push(rest);\n    return [rest];\n  }\n${counts}}\n\nmodule.exports = { Reader };\n`,
    }, "shapes");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const reader = tour.stops.find(({ symbols }) => symbols[0] === "Reader")!;
    const all = tour.stops.find(({ symbols }) => symbols[0] === "readAll")!;
    expect(reader.next.find(({ to }) => to === all.id)).toEqual({ to: all.id, via: "has the method `readAll`", line: 7 });
    expect(all.title).toBe("`Reader.readAll`: read a file from start to end");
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

test("tours of random repositories are valid and true", async () => {
  await fc.assert(fc.asyncProperty(randomRepository, fc.option(fc.integer({ min: 1, max: 20 }), { nil: undefined }), async (files, maxStops) => {
    const built = await build(files, "random");
    const tour = buildTour(built.index, built.files, maxStops === undefined ? {} : { maxStops });
    check(built, tour);
    expect(JSON.stringify(buildTour(built.index, built.files, maxStops === undefined ? {} : { maxStops }))).toBe(JSON.stringify(tour));
  }), { numRuns: 200 });
}, 60_000);
