/** What a README is taken to be about: names from its code, words from the rest. */
import { expect, test } from "bun:test";
import { aboutOf, commandsOf, ownPackage, plainName, rootOf, talkOf, wordsOf } from "../shared/codebase/readme.js";
import type { PackageManifest } from "../shared/codebase/types.js";

test("names come from examples and backticks, words from everything else", () => {
  const { code, names, words } = talkOf("# Parsley\n\nA parser for tables. Parse a table with `readTable`, see [the parsers](https://example.org/readers).\n\n## Parsing rows\n\n```js\nconst rows = readTable(text);\n```\n\n    readTable(other)\n");
  expect(names.get("readTable")).toBe(3);
  expect(names.has("parser")).toBe(false);
  expect(code).toBe("readTable\nconst rows = readTable(text);\n    readTable(other)");
  // Twice in the text, once behind a link, and in a heading, which counts twice.
  expect(words.get(rootOf("parser"))).toBe(5);
  expect(words.get(rootOf("tables"))).toBe(2);
  // Neither addresses nor what any README says.
  for (const word of ["example", "readers", "with", "https"]) expect(words.has(rootOf(word))).toBe(false);
});

test("the forms of a word share their root, and short words keep their letters", () => {
  for (const [first, ...others] of [["parse", "parser", "parsers", "parsing", "parses"], ["query", "queries"], ["validate", "validation", "validator", "validates", "validating"], ["format", "formats", "formatter", "formatting"], ["class", "classes"], ["process", "processes", "processor"], ["route", "router", "routes", "routing"]]) for (const other of others) expect([other, rootOf(other)]).toEqual([other, rootOf(first!)]);
  expect(["user", "used", "ring"].map(rootOf)).toEqual(["user", "used", "ring"]);
  expect(["readHTTPBody", "WordIndex", "enable_raw_mode", "x2"].map(wordsOf)).toEqual([["read", "HTTP", "Body"], ["Word", "Index"], ["enable", "raw", "mode"], ["x"]]);
});

test("a README of one endless line is read in no time", () => {
  const start = performance.now();
  for (const piece of ["](", "<", "`", "[a](", "ings", "    "]) talkOf(piece.repeat(200_000));
  expect(performance.now() - start).toBeLessThan(2000);
});

test("the files that a README runs are known by their path, with the command as it is written there", () => {
  const readme = "# Tides\n\nRun `python tides.py --port 80` to look around, or `./bin/tides`.\n\n```sh\n$ TOKEN=1 python3 -u train.py config/small.py \\\n    --steps 10\npython train.py --all  # takes a day\nnode --no-warnings ./web/server.mjs\nuv run bash scripts/get.sh\n./bin/tides show\n```\n";
  expect([...commandsOf(talkOf(readme))]).toEqual([
    ["tides.py", { count: 1, line: "python tides.py --port 80" }], ["bin/tides", { count: 2, line: "./bin/tides" }],
    ["train.py", { count: 2, line: "TOKEN=1 python3 -u train.py config/small.py" }], ["web/server.mjs", { count: 1, line: "node --no-warnings ./web/server.mjs" }], ["scripts/get.sh", { count: 1, line: "uv run bash scripts/get.sh" }],
  ]);
  // Neither modules, installed programs nor what is only shown.
  expect([...commandsOf(talkOf("```sh\npython -m http.server\npip install tides\ntides show\ncat train.py\n../elsewhere/run.sh\n```\n\npython train.py\n"))]).toEqual([]);
  const long = commandsOf(talkOf(`    python train.py ${"--deeper ".repeat(20)}\n`)).get("train.py")!.line;
  expect([long.length, long.endsWith("…")]).toEqual([80, true]);
});

test("a project is described by its README, or else by the package that speaks for all of it", () => {
  const made = (path: string, name: string | null, description?: string): PackageManifest => ({ path, manager: "npm", name, ...(description ? { description } : {}) } as PackageManifest);
  const kit = made("packages/kit/package.json", "@acme/kit", "Knives and forks.");
  const own = made("packages/tides/package.json", "@acme/Tides", "Says when the water comes.");
  const top = made("package.json", "everything", "The table and all that is on it.");
  const repo = { name: "tides", subpath: "" } as Parameters<typeof aboutOf>[0]["repo"];
  expect([plainName("@acme/json-kit"), plainName("Json.Kit")]).toEqual(["jsonkit", "jsonkit"]);
  expect(ownPackage([kit, own, top], repo)).toBe(top);
  expect(ownPackage([kit, own, made("package.json", "everything")], repo)).toBe(own);
  expect(ownPackage([kit], repo)).toBeUndefined();
  // Of a folder inside a repository, the package of that folder.
  expect(ownPackage([kit, own, top], { name: "tides", subpath: "packages/kit" })).toBe(kit);
  const readme = (summary: string) => ({ path: "README.md", title: "Tides", summary, headings: [] }) as unknown as Parameters<typeof aboutOf>[0]["readme"];
  expect(aboutOf({ readme: readme("Tides of every coast."), packages: [top], repo })).toBe("Tides of every coast.");
  expect(aboutOf({ readme: readme(""), packages: [kit, own], repo })).toBe("Says when the water comes.");
  expect(aboutOf({ readme: null, packages: [kit], repo })).toBe("");
});
