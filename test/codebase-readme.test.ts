/** What a README is taken to be about: names from its code, words from the rest. */
import { expect, test } from "bun:test";
import { rootOf, talkOf, wordsOf } from "../shared/codebase/readme.js";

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
