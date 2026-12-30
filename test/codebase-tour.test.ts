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
      if (line === undefined) { expect(via).not.toStartWith("leads to"); continue; }
      // The line an edge points at has to show the connection the edge talks about.
      if (/^(?:calls|creates|renders|uses|has the method)/.test(via)) expect(lines[line - 1]).toContain(name!);
      else if (via.startsWith("reaches")) expect(lines[line - 1]).toContain(others[0]!.split(/\.|::|#/).pop()!);
      else if (via.startsWith("takes")) expect(others.length + 1).toBeGreaterThanOrEqual(2);
      else if (via.startsWith("is implemented by")) expect(index.files.some(({ symbols }) => symbols.some((one) => one.name === name!.split(/\.|::|#/).pop()))).toBe(true);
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

  test("says no more than it knows of a repository with next to nothing in it", async () => {
    const said = async (files: Record<string, string>) => { const { index, files: texts } = await build(files); return buildTour(index, texts).stops.map(({ title, why }) => `${title}: ${why}`); };
    expect(await said({ "a.py": "print('hello')\n" })).toEqual(["What `a` offers its users: It is the only file here with code that Keating can take apart."]);
    expect(await said({ "README.md": "# Just words\n" })).toEqual([expect.stringContaining(": This is where `README.md` begins.")]);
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

  test("a row that no file lists is shown by its shortest member and by what all of them build on", async () => {
    const handler = (name: string, extra = "") => `<?php\nnamespace Post;\n\n/** Sends a letter by ${name.toLowerCase()}. */\nclass ${name}Handler extends BaseHandler\n{\n    private string $to;\n\n    public function __construct(string $to)\n    {\n        $this->to = $to;\n    }\n${extra}\n    protected function write(string $words): void\n    {\n        echo $this->to . $words;\n    }\n}\n`;
    const files: Record<string, string> = {
      "composer.json": `{ "name": "acme/post", "autoload": { "psr-4": { "Post\\\\": "src/" } } }`,
      "src/Post.php": "<?php\nnamespace Post;\n\n/** Hands each letter to its handlers. */\nclass Post\n{\n    /** @var HandlerInterface[] */\n    private array $handlers = [];\n\n    public function add(HandlerInterface $handler): void\n    {\n        $this->handlers[] = $handler;\n    }\n\n    public function send(string $words): void\n    {\n        foreach ($this->handlers as $handler) {\n            $handler->handle($words);\n        }\n    }\n}\n",
      "src/HandlerInterface.php": "<?php\nnamespace Post;\n\n/** What every handler can do. */\ninterface HandlerInterface\n{\n    public function handle(string $words): void;\n}\n",
      "src/BaseHandler.php": "<?php\nnamespace Post;\n\n/** Checks a letter before it is written. */\nabstract class BaseHandler implements HandlerInterface\n{\n    public function handle(string $words): void\n    {\n        if ($words === \"\") {\n            return;\n        }\n        $this->write($words);\n    }\n\n    abstract protected function write(string $words): void;\n}\n",
    };
    for (const name of ["Air", "Boat", "Coach", "Drone", "Rail", "Road", "Ship", "Sledge", "Tram", "Tube", "Van", "Wire"]) files[`src/${name}Handler.php`] = handler(name, "\n    public function stamp(): string\n    {\n        return \"two\";\n    }\n");
    files["src/PigeonHandler.php"] = handler("Pigeon");
    const built = await build(files, "post");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    // Two of them are enough to see what they have in common.
    expect(tour.stops.filter(({ kind, path }) => kind === "module" && path !== "src/BaseHandler.php").map(({ path }) => path)).toEqual(["src/AirHandler.php", "src/BoatHandler.php"]);
    const stop = tour.stops.find(({ kind }) => kind === "change")!;
    expect(stop).toMatchObject({ title: "Where you would add to `src`", path: "src/PigeonHandler.php" });
    expect(stop.why).toContain("`PigeonHandler.php`, `AirHandler.php`, `BoatHandler.php` and 10 more files in `src` are built alike: each builds on `BaseHandler`. What they share is on line 5 of `src/BaseHandler.php`. To add another, write a file beside them.");
  });
});

describe("which places a tour stops at", () => {
  const steps = (name: string, count: number) => Array.from({ length: count }, (_, at) => `  const ${name}${at} = rows.filter((row) => row > ${at});\n`).join("");
  const titles = (tour: CodebaseTour) => tour.stops.map(({ title }) => title);

  test("a call that a trait only promises leads on to where the promise is kept", async () => {
    const rows = Array.from({ length: 6 }, (_, at) => `        let part${at} = sort(self.rows.iter().filter(|row| **row > ${at}).count());\n`).join("");
    const built = await build({
      "Cargo.toml": "[package]\nname = \"jobs\"\nversion = \"0.1.0\"\n",
      "src/main.rs": "mod queue;\nmod sort;\nmod worker;\n\nfn main() {\n    let queue = queue::open(3);\n    let size = worker::start(queue);\n    println!(\"{}\", size);\n}\n",
      "src/worker.rs": "/// Something that works until it is done.\npub trait Worker {\n    /// Do all of it, and say how much it was.\n    fn work(&mut self) -> usize;\n}\n\n/// Put a worker to work and wait for it.\npub fn start<W: Worker>(mut worker: W) -> usize {\n    let before = 0;\n    let done = worker.work();\n    before + done\n}\n",
      "src/queue.rs": `use crate::sort::sort;\nuse crate::worker::Worker;\n\npub struct Queue {\n    rows: Vec<usize>,\n}\n\npub fn open(size: usize) -> Queue {\n    let rows = (0..size).collect();\n    Queue { rows }\n}\n\nimpl Worker for Queue {\n    fn work(&mut self) -> usize {\n${rows}        part0 + part5\n    }\n}\n`,
      "src/sort.rs": "pub fn sort(size: usize) -> usize {\n    let half = size / 2;\n    let rest = size - half;\n    half.max(rest)\n}\n",
    }, "jobs");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const work = tour.stops.find(({ title }) => title === "`Queue::work`")!;
    expect(work.why).toContain("`start` reaches this through `Worker::work` on line 10 of `src/worker.rs`.");
  });

  test("functions that all begin with the same word are not all alike", async () => {
    const draw = (name: string, next: string) => `/* ${name[6]!.toUpperCase()}${name.slice(7)} the page. */\nint ${name}(int *rows, int count) {\n  int total = 0;\n  for (int at = 0; at < count; at++) total += rows[at];\n${next}  return total;\n}\n`;
    const names = ["editorShow", "editorScroll", "editorInsert", "editorErase"];
    const built = await build({ "edit.c": `${names.map((name) => draw(name, "")).join("\n")}\nint main(void) {\n  int rows[2] = {1, 2};\n${names.map((name) => `  ${name}(rows, 2);\n`).join("")}  return 0;\n}\n` }, "edit");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    for (const name of names) expect(tour.stops.map(({ symbols }) => symbols[0])).toContain(name);
  });

  test("a function that fits on two screens is marked as a whole, and one far longer where it leads on", async () => {
    const files = (count: number) => ({
      "package.json": `{ "name": "walk", "bin": "main.js" }`,
      "main.js": `import { walk } from "./walk.js";\n\nfunction main(rows) {\n  const found = walk(rows);\n  return found;\n}\n\nmain([1]);\n`,
      "walk.js": `import { finish } from "./finish.js";\n\nexport function walk(rows) {\n${steps("some", count)}  if (some0.length) {\n    return finish(some0);\n  }\n  return [];\n}\n`,
      "finish.js": `export function finish(rows) {\n  const all = rows.map((row) => row + 1);\n  const last = all.at(-1);\n  return [...all, last];\n}\n`,
    });
    const [short, long] = await Promise.all([60, 160].map(async (count) => {
      const built = await build(files(count), "walk");
      const tour = buildTour(built.index, built.files);
      check(built, tour);
      return tour.stops.find(({ symbols }) => symbols[0] === "walk")!;
    }));
    expect([short!.startLine, short!.endLine]).toEqual([3, 68]);
    expect(short!.excerpt.split("\n").length).toBeLessThanOrEqual(40);
    expect(long!.why).toContain("`walk` is 166 lines long; these are the ones that lead on.");
    expect(long!.excerpt).toContain("return finish(some0);");
  });

  test("a title keeps only what can stand alone", async () => {
    const of = async (doc: string) => {
      const built = await build({ "package.json": `{ "name": "send", "bin": "main.js" }`, "main.js": `import { sendAll } from "./send.js";\n\nfunction main(rows) {\n  const sent = sendAll(rows);\n  return sent;\n}\n\nmain([1]);\n`, "send.js": `/** ${doc} */\nexport function sendAll(rows) {\n${steps("some", 5)}  return some4.length;\n}\n` }, "send");
      return titles(buildTour(built.index, built.files)).find((title) => title.startsWith("`sendAll`"));
    };
    expect(await of("Send every row, one after the other.")).toBe("`sendAll`: send every row, one after the other");
    expect(await of("Send every row to the other side of the line, so that nobody who waits there for one has to ask for it a second time.")).toBe("`sendAll`: send every row to the other side of the line");
    // What comes before the comma says nothing without the rest.
    expect(await of("Unlike the others, this gives every row to the other side of the line at once, and errors such as a closed line come back before the first of them has been sent.")).toBe("`sendAll`");
    // Nor does a title leave out what the rest hangs on.
    expect(await of("The flag tells the sender to stop at once, or simply to go on with the next row as if nothing at all had happened there.")).toBe("`sendAll`");
    expect(await of("Send every row in one go to the other side of the line when somebody there says to be ready for all of them at once.")).toBe("`sendAll`");
  });

  test("a script beside the code is no part of the project, and a folder that much is taken from is", async () => {
    const built = await build({
      "package.json": `{ "name": "mill", "bin": "src/main.ts" }`,
      "src/main.ts": `import { grind } from "./stones/grind";\n\nexport function main(rows: number[]): number {\n  const flour = grind(rows);\n  return flour;\n}\n\nmain([1]);\n`,
      "src/stones/grind.ts": `import { sieve } from "../sieve/sieve";\n\nexport function grind(rows: number[]): number {\n${steps("fine", 340)}  return sieve(fine0);\n}\n`,
      "src/sieve/sieve.ts": `export function sieve(rows: number[]): number {\n${steps("kept", 340)}  return kept0.length;\n}\n`,
      "tools/count.ts": `export function countLines(text: string): number {\n  const lines = text.split("\\n");\n  const full = lines.filter((line) => line !== "");\n  return full.length;\n}\n\nconsole.log(countLines("a"));\n`,
    }, "mill");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    expect(tour.stops.map(({ path }) => path)).toContain("src/sieve/sieve.ts");
    expect(tour.stops.map(({ path }) => path)).not.toContain("tools/count.ts");
  });

  test("a short script says which line hands over, and to which file", async () => {
    const built = await build({
      "package.json": `{ "name": "bell", "bin": "bin/bell.js" }`,
      "bin/bell.js": `#!/usr/bin/env node\nimport { ring } from "../lib/ring.js";\n\nring(process.argv.slice(2));\n`,
      "lib/ring.js": `export function ring(words) {\n  const said = words.join(" ");\n  console.log(said);\n  return said;\n}\n`,
    }, "bell");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const entry = tour.stops.find(({ kind }) => kind === "entry")!;
    expect([entry.startLine, entry.endLine]).toEqual([1, 4]);
    expect(entry.why).toContain("Line 4 hands over to `lib/ring.js`, and the work goes on there.");
  });

  test("a type without methods is told by its fields, and a change begins at a function of some size", async () => {
    const user = (name: string) => [`src/${name}.ts`, `import { clean, tidy } from "./text";\nimport type { Row } from "./row";\n\n/** The ${name} of a row. */\nexport function ${name}(row: Row): string {\n  const text = clean(row.text);\n  const full = tidy(text, row.size);\n  return "${name}" + full;\n}\n`] as const;
    const names = ["head", "body", "foot", "side"];
    const built = await build({
      "package.json": `{ "name": "page", "bin": "src/main.ts" }`,
      "src/main.ts": `${names.map((name) => `import { ${name} } from "./${name}";\n`).join("")}\nexport function main(text: string): string {\n  const row = { text, size: 3, marks: [] };\n  return ${names.map((name) => `${name}(row)`).join(" + ")};\n}\n\nmain("a");\n`,
      ...Object.fromEntries(names.map(user)),
      "src/other.ts": `import { clean } from "./text";\n\nexport const other = clean(" b ");\n`,
      "src/row.ts": `export interface Row {\n  text: string;\n  /** In letters. */\n  readonly size: number;\n  marks?: { from: number; to: number }[];\n}\n`,
      "src/text.ts": `export function clean(text: string): string {\n  return text.trim();\n}\n\nexport function tidy(text: string, size: number): string {\n${Array.from({ length: 9 }, (_, at) => `  const part${at} = text.slice(${at}, size);\n`).join("")}  return part0 + part8;\n}\n`,
    }, "page");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const said = tour.stops.map(({ why }) => why).join("\n");
    expect(said).toContain("`Row` is an interface with the fields `text`, `size` and `marks`.");
    // `clean` is used by more files, but its three lines have little to teach.
    const short = buildTour(built.index, built.files, { maxStops: 5 });
    expect(titles(short).at(-1)).toBe("Before you change `tidy`");
  });

  test("a package file leads only to code that it names, or that Cargo finds by itself", async () => {
    const work = Array.from({ length: 12 }, (_, at) => `export function step${at}(row: number): number {\n  if (row > ${at}) return step${(at + 1) % 12}(row - 1);\n  return row;\n}\n`).join("\n");
    const fromPackage = async (files: Record<string, string>) => {
      const built = await build(files, "page");
      const tour = buildTour(built.index, built.files);
      check(built, tour);
      const layout = tour.stops.find(({ kind }) => kind === "layout")!;
      return [layout.path, ...layout.next.map(({ via, line }) => line ? `${via} on ${line}` : via)];
    };
    const app = `import { step0 } from "./work";\nfunction main() {\n  step0(Number(process.argv[2]));\n}\nmain();\n`;
    const page = (text: string) => ({ "package.json": text, "tools/run.ts": app, "tools/work.ts": work });
    expect(await fromPackage(page(`{\n  "name": "page",\n  "private": true,\n  "scripts": { "check": "tsc -p ." }\n}\n`))).toEqual(["package.json"]);
    expect(await fromPackage(page(`{\n  "name": "page",\n  "private": true,\n  "scripts": { "start": "bun tools/run.ts" }\n}\n`))).toEqual(["package.json", "leads to `tools/run.ts` on 4"]);
    const crate = { "Cargo.toml": `[package]\nname = "page"\nversion = "0.1.0"\n`, "src/main.rs": `mod work;\n\nfn main() {\n    work::run(3);\n}\n`, "src/work.rs": `/// Runs the page.\npub fn run(row: u32) -> u32 {\n    if row > 1 { return run(row - 1); }\n    row\n}\n` };
    expect(await fromPackage(crate)).toEqual(["Cargo.toml", "is built by Cargo from `src/main.rs`"]);
  });

  test("the function that decides most has a stop, however deep it lies", async () => {
    // Everything leads past `colour`: it is called last, by a small function, and calls nothing itself.
    const step = (name: string, next: string) => `/** ${name[0]!.toUpperCase()}${name.slice(1)} the page. */\nexport function ${name}(rows: number[], limit: number): number {\n  const kept = rows.filter((row) => row > limit);\n  const total = kept.length + rows.length;\n${next}  return total;\n}\n`;
    const names = ["open", "draw", "scroll", "insert", "erase", "save", "find", "copy", "paste", "undo", "mark", "join", "sort", "move", "drop", "wrap", "zoom", "print"];
    const colour = `export function colour(text: string): string[] {\n  const out: string[] = [];\n${Array.from({ length: 14 }, (_, at) => `  if (text.charCodeAt(${at}) > ${60 + at} && text.length > ${at}) out.push("c${at}");\n`).join("")}  return out;\n}\n`;
    const files = (deep: string) => ({
      "package.json": `{ "name": "page", "bin": "src/main.ts" }`,
      "src/main.ts": `${names.map((name) => step(name, name === "print" ? "  tail(String(total));\n" : "")).join("\n")}\nfunction tail(text: string): number {\n  const all = colour(text);\n  const size = all.length;\n  return size;\n}\n\n${deep}\nexport function main(rows: number[]): number {\n  let total = 0;\n${names.map((name) => `  total += ${name}(rows, total);\n`).join("")}  return total;\n}\n\nmain([1]);\n`,
    });
    const built = await build(files(colour), "page");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    const stop = tour.stops.find(({ symbols }) => symbols[0] === "colour");
    expect(stop?.why).toStartWith("Of all the places where this code decides between ways to go on, about one in 2 is in here. No other function has as many.");
    // It comes on top of the usual number, and a tour that has to be short stays short.
    expect(buildTour(built.index, built.files, { maxStops: 6 }).stops).toHaveLength(6);
    const even = await build(files(step("colour", "")), "page");
    expect(buildTour(even.index, even.files).stops.map(({ why }) => why).join()).not.toContain("decides between");
  });

  test("what a program does first with the system is a step of its own, though it calls nothing of the project", async () => {
    const edit = (name: string, next = "") => `/* ${name} the row. */\nvoid ${name}(int *rows, int count) {\n  int total = 0;\n  for (int at = 0; at < count; at++) total += rows[at];\n${next}  rows[0] = total;\n}\n`;
    const raw = (calls: string) => `int rawMode(int fd) {\n  struct termios raw;\n${calls}  raw.c_iflag = 0;\n  raw.c_oflag = 0;\n  raw.c_lflag = 0;\n  raw.c_cc[0] = 0;\n  raw.c_cc[1] = 1;\n  return fd;\n}\n`;
    const inner = ["insert", "erase", "scroll", "find", "wrap", "mark", "undo", "copy"];
    const files = (calls: string) => ({
      "edit.c": `#include <termios.h>\n#include <unistd.h>\n\n${inner.map((name) => edit(name)).join("\n")}\n${edit("key", inner.map((name) => `  ${name}(rows, count);\n`).join(""))}\n${raw(calls)}\nint main(void) {\n  int rows[2] = {1, 2};\n  rawMode(0);\n  while (1) key(rows, 2);\n}\n`,
    });
    const lead = async (calls: string) => { const built = await build(files(calls), "edit"); const tour = buildTour(built.index, built.files); check(built, tour); return tour.stops.map(({ symbols }) => symbols[0]); };
    const stops = await lead("  if (!isatty(fd)) return -1;\n  if (tcgetattr(fd, &raw) == -1) return -1;\n  if (tcsetattr(fd, 0, &raw) < 0) return -1;\n");
    expect(stops.indexOf("rawMode")).toBe(stops.indexOf("main") + 1);
    // Where there is no room for every step, what talks to the system goes before what only fills in fields.
    const clear = `void clear(void) {\n${["cx", "cy", "top", "left", "count", "rows", "dirty", "name", "lexer"].map((field) => `  E.${field} = 0;\n`).join("")}  resize();\n}\n`;
    const full = files("  if (!isatty(fd)) return -1;\n  if (tcgetattr(fd, &raw) == -1) return -1;\n  if (tcsetattr(fd, 0, &raw) < 0) return -1;\n");
    const crowded = await build({ "edit.c": full["edit.c"].replace("int main(void) {\n", `int ask(void) {\n  E.asked = 1;\n  return 24;\n}\n\nint measure(void) {\n  E.width = 80;\n  return ask();\n}\n\nvoid resize(void) {\n  E.height = measure();\n}\n\n${clear}\nint main(void) {\n  clear();\n`) }, "edit");
    const names = buildTour(crowded.index, crowded.files, { maxStops: 5 }).stops.map(({ symbols }) => symbols[0]);
    expect(names).toContain("rawMode");
    expect(names).not.toContain("clear");
  });

  test("a library shows what it puts together for its users, not the part in the middle", async () => {
    const made = (name: string, part: string) => `class ${name}:\n    def __init__(self, count):\n        self.parts = [${part} for _ in range(count)]\n\n    def __call__(self, x):\n        return [part(x) for part in self.parts]\n\n    def parameters(self):\n        return [p for part in self.parts for p in part.parameters()]\n\n    def count(self):\n        total = 0\n        for part in self.parts:\n            total += len(part.parameters())\n        return total\n\n`;
    const built = await build({
      "README.md": "# Tiny\n\nA tiny engine for values.\n\n```python\nfrom tiny.engine import Value\na = Value(2)\n```\n", "setup.py": `import setuptools\nsetuptools.setup(\n  name="tiny",\n  version="0.1",\n)\n`, "tiny/__init__.py": "",
      "tiny/engine.py": `class Value:\n    """ stores a single value """\n\n    def __init__(self, data):\n        self.data = data\n        self.grad = 0\n\n    def relu(self):\n        out = Value(0 if self.data < 0 else self.data)\n        return out\n\n    def backward(self):\n        self.grad = 1\n        for child in [self]:\n            child.grad += 1\n`,
      "tiny/nn.py": `from tiny.engine import Value\n\n${made("Neuron", "Value(0)")}${made("Layer", "Neuron(count)")}${made("Net", "Layer(count)")}`,
    }, "tiny");
    const tour = buildTour(built.index, built.files);
    check(built, tour);
    expect(tour.stops.map(({ symbols }) => symbols[0])).toEqual(expect.arrayContaining(["Value", "Net"]));
  });

  test("a type is told by its fields however much is written about each, and by what it stands for when it has none", async () => {
    const long = Array.from({ length: 4 }, (_, at) => `  /**\n${"   * Says how this is used, with an example.\n".repeat(70)}   */\n  hook${at}?: () => void;\n`).join("");
    const built = await build({
      "package.json": `{ "name": "hooks", "main": "src/index.ts" }`,
      "src/index.ts": `import type { Hooks } from "./hooks";\nimport type { Input } from "./input";\n\n/** Runs every hook in turn. */\nexport function run(hooks: Hooks, input: Input): string {\n  const all = Object.values(hooks);\n  for (const hook of all) hook?.();\n  return String(input);\n}\n`,
      "src/hooks.ts": `export type Hooks = {\n${long}};\n`, "src/input.ts": `export type Input = string | URL | Request;\n\nexport type Name =\n  | "add"\n  | "find";\n`,
    }, "hooks");
    const guide = buildTour(built.index, built.files, { maxStops: 20 });
    check(built, guide);
    const said = guide.stops.map(({ why }) => why).join("\n");
    expect(said).toContain("`Hooks` is a type with the fields `hook0`, `hook1`, `hook2` and `hook3`.");
    expect(said).not.toMatch(/`\w+` is a type\./);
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
