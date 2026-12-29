import { describe, expect, test } from "bun:test";

import { studyHighlighter } from "../src/tui/highlighter.js";
import { setWords } from "../src/tui/terminal-words.js";

const highlighter = studyHighlighter();

/** What is inked in a piece of code, by the ink it gets. */
async function inked(code: string, filetype: string): Promise<Record<string, string[]>> {
  const { highlights = [] } = await highlighter.highlightOnce(code, filetype);
  const inks: Record<string, string[]> = {};
  for (const [start, end, ink] of highlights) (inks[ink] ??= []).push(code.slice(start, end));
  return inks;
}

describe("the study's highlighter", () => {
  test("tells what Python says, quotes and remarks", async () => {
    expect(await inked('def slope(f, x, h=1e-6):\n    """The ratio."""\n    return f"{x}#1" if h else \'don\\\'t\'  # not a def', "python")).toEqual({
      keyword: ["def", "return", "if", "else"],
      function: ["slope"],
      number: ["1e-6"],
      string: ['"""The ratio."""', '"{x}#1"', "'don\\'t'"],
      comment: ["# not a def"],
    });
  });

  test("reads the languages a lesson is likely to hold", async () => {
    expect(await inked("SELECT name FROM planets WHERE moons > 2 -- and more\n", "sql")).toEqual({
      keyword: ["SELECT", "FROM", "WHERE"], number: ["2"], comment: ["-- and more"],
    });
    expect(await inked("const greet = (name: string) => `Hi ${name}, // ${1}`; // done", "typescript")).toEqual({
      keyword: ["const", "string"], string: ["`Hi ${name}, // ${1}`"], comment: ["// done"],
    });
    expect(await inked("fn first<'a>(s: &'a str) -> char { 'x' } /* half", "rust")).toEqual({
      keyword: ["fn"], function: ["first"], string: ["'x'"], comment: ["/* half"],
    });
    // A quotation mark that nothing closes on its line opens no string.
    expect(await inked("it's 5 o'clock\nx = 1", "python")).toEqual({ number: ["5", "1"] });
  });

  test("a name keeps to itself, and a language nobody knows stays plain", async () => {
    expect(await inked("format2 = for_each(import_all, x1)", "python")).toEqual({});
    expect(await inked("PRINT 1", "befunge")).toEqual({});
  });

  test("hides the marks of set Markdown, and inks what they mark", async () => {
    const set = `## A **step**\n\n${setWords("the interval [0, 1], *not* `a[1]`", { glyphMode: "unicode" })}`;
    const { highlights = [] } = await highlighter.highlightOnce(set, "markdown");
    const hidden = highlights.filter(([, , ink]) => ink === "conceal");
    let [shown, from] = ["", 0];
    for (const [start, end, , meta] of hidden) {
      expect(meta).toEqual({ conceal: "", isInjection: true });
      shown += set.slice(from, start);
      from = end;
    }
    expect(shown + set.slice(from)).toBe("A step\n\nthe interval [0, 1], not a[1]");
    expect(await inked(set, "markdown")).toMatchObject({
      "markup.heading.2": ["A **step**"], "markup.strong": ["step"], "markup.italic": ["not"], "markup.raw": ["a[1]"],
    });
  });
});
