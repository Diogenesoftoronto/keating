import { describe, expect, test } from "bun:test";
import { MARKDOWN_PARITY_FIXTURE } from "@keating/learner-contracts";
import * as fc from "fast-check";

import { sacredTextWidth } from "../src/tui/sacred.js";
import { prepareTerminalMarkdown, type TerminalPage } from "../src/tui/terminal-markdown.js";
import { marksIn, readable, setWords, shown, type WordsPage } from "../src/tui/terminal-words.js";

const tex = String.raw;
const CARET = "▌";

const set = (source: string, page: Partial<TerminalPage> = {}) => prepareTerminalMarkdown(source, { glyphMode: "unicode", columns: 60, ...page });
/** An answer as it is read: what is hidden in each row left out. */
const read = (source: string, page?: Partial<TerminalPage>) => set(source, page).split("\n").map((row) => shown(row).replace(/\u00a0/g, " "));
const said = (source: string, page: Partial<WordsPage> = {}) => shown(setWords(source, { glyphMode: "unicode", ...page }));
/** What is printed in an ink of its own, and in which. */
const inked = (source: string, page: Partial<WordsPage> = {}) => {
  const words = setWords(source, { glyphMode: "unicode", ...page });
  return marksIn(words).flatMap(({ start, end, ink }) => (ink ? [[shown(words.slice(start, end)), ink.replace("markup.", "")]] : []));
};

const LESSON = tex`## Completing the square

You are **close**, and *nearly* there: the ratio $\frac{(x+h)^2 - x^2}{h}$ tends to ${"`2x`"}, for $5 or $10.

$$
\begin{aligned}
ax^2 + bx + c &= 0 \\
x^2 + \frac{b}{a}x &= -\frac{c}{a}
\end{aligned}
$$

1. Pick a step, say $h = 0.1$:
   - write the ratio **down**;
   - [x] simplify it, as in [these notes](https://example.org/notes "Notes").
2. Shrink the step:

   ${"```"}python
   def slope(f, x, h=1e-6):
       return (f(x + h) - f(x)) / h
   ${"```"}

| Step | Ratio at $x = 3$ |
| --- | --- |
| **0.1** | 6.1 |

> A limit says where the values are *heading*, \(x \to a\).

||The answer is $2x$|| and ***that*** is all.`;

describe("the words of an answer", () => {
  test("a bracket, a star or a tilde that marks nothing is printed", () => {
    for (const words of [
      "The interval [0, 1] is closed, a[3] is the fourth element and [sic] stays",
      "It takes ~5 minutes, or ~10 when you are tired",
      "5*3*2 is 30, width*height*depth is a volume and x**2 + y**2 a square",
      "2 * 3 * 4, n*(n-1)*2, and a star * alone",
      "call f(*args, **kwargs) or matrix[i][j] or f[x](y)",
      "int *p, *q;",
      "__init__ and snake_case_name and _private",
      "a || b || c",
      "C:\\Users and #hashtag and 1 < 2",
    ]) expect(said(words)).toBe(words);
    expect(said("\\*not stressed\\* and \\$5")).toBe("*not stressed* and $5");
  });

  test("emphasis is inked, and its marks are gone", () => {
    expect(inked("**bold *both* bold**")).toEqual([["both", "italic"], ["bold both bold", "strong"]]);
    expect(inked("__very strong__ and _light_")).toEqual([["very strong", "strong"], ["light", "italic"]]);
    expect(inked("***all three***").map(([words]) => words)).toEqual(["all three", "all three"]);
    expect(inked("*a **b***")).toEqual([["b", "strong"], ["a b", "italic"]]);
    expect(inked("un**believ**able, ~~gone~~")).toEqual([["believ", "strong"], ["gone", "strikethrough"]]);
    // Strictly these end nothing, but nobody means the stars to be read.
    expect(inked("**Note:**text and **重要：**文字")).toEqual([["Note:", "strong"], ["重要：", "strong"]]);
    expect(said("**never closed")).toBe("**never closed");
    expect(said("*one **two* three**")).toBe("one **two three**");
  });

  test("a link says where it leads, unless the terminal opens links itself", () => {
    const link = "[Set theory](https://en.wikipedia.org/wiki/Set_(mathematics))";
    expect(said(link)).toBe("Set theory (https://en.wikipedia.org/wiki/Set_(mathematics))");
    expect(said(link, { links: true })).toBe("Set theory");
    expect(said("[notes](./notes.md)", { links: true })).toBe("notes (./notes.md)");
    expect(said("[above](#limits), [https://a.org/x](https://a.org/x)")).toBe("above, https://a.org/x");
    expect(inked("see https://a.org/~x/a_b_c?q=1&r=*2. Then")).toEqual([["https://a.org/~x/a_b_c?q=1&r=*2", "link.url"]]);
    expect(said("![a diagram](https://a.org/d.png) or <https://a.org>")).toBe("image: a diagram (https://a.org/d.png) or https://a.org");
    expect(read("As shown[^1] by [Euler][e] and [i][j].\n\n[^1]: A footnote.\n[e]: https://a.org/e")).toEqual([
      "As shown[1] by Euler [e] and [i][j].", "", "[1] A footnote.", "[e] https://a.org/e",
    ]);
  });

  test("formulas are set, while prices and code stay as they are", () => {
    expect(said(tex`$x^2$ costs $5 or $10, \(\frac12\) US$20`)).toBe("x² costs $5 or $10, ½ US$20");
    expect(said("`$x$` and ``a`b`` and `[0, 1]`")).toBe("$x$ and a`b and [0, 1]");
    expect(said(tex`**the slope $\frac{a}{b}$**`)).toBe("the slope a/b");
    expect(said(tex`$\unknown{x}$`)).toBe(tex`\unknown{x}`);
  });

  test("the few tags and entities that turn up in answers do what they say", () => {
    expect(said("H<sub>2</sub>O, 4<sup>2</sup>, <kbd>Ctrl</kbd>+<kbd>C</kbd>, <u>under</u>")).toBe("H₂O, 4², Ctrl+C, under");
    expect(said("3 &lt; 5 &amp; a&nbsp;b &times; 2 &#42;x&#42; &unknown;")).toBe("3 < 5 & a\u00a0b × 2 *x* &unknown;");
    expect(read("<details>\n<summary>Solution</summary>\n\nIt is 4.\n</details>")).toEqual(["Solution", "", "It is 4."]);
  });

  test("reads the same where nothing but plain text can be printed", () => {
    expect(readable(tex`What is $\frac{d}{dx} x^2$ at **x = 3**, in [these notes](https://a.org)?`, "unicode")).toBe("What is (d/dx) x² at x = 3, in these notes (https://a.org)?");
    expect(readable(tex`Is $x \le \pi$ in [0, 4]?`, "ascii")).toBe("Is x <= pi in [0, 4]?");
  });
});

describe("the page", () => {
  test("keeps the whole shared fixture readable", () => {
    const rows = read(MARKDOWN_PARITY_FIXTURE, { columns: 80 });
    expect(rows).toContain("a source (https://example.com/source), and image: a diagram");
    expect(rows).toContain("1. Ordered item");
    expect(rows).toContain("   ✓ Completed task");
    expect(rows.join(" ")).toContain("Spoiler (revealed in terminal): a hidden retrieval cue and inline math p(x|y).");
    expect(rows.join("\n")).toContain([
      "               p(x | θ)p(θ)",
      "    p(θ | x) = ────────────",
      "                   p(x)",
    ].join("\n"));
    // OpenTUI still draws these itself.
    expect(set(MARKDOWN_PARITY_FIXTURE)).toContain("| Mermaid | safe diagram rendering |");
    expect(set(MARKDOWN_PARITY_FIXTURE)).toContain("```typescript");
    expect(set(MARKDOWN_PARITY_FIXTURE)).toContain("> Mermaid source is preserved above.");
  });

  test("hangs every line of an item under its words, from a mark of its own", () => {
    const source = "Steps:\n- pick a small step, and write down the ratio\n  1. shrink it\n  2. watch\n     - deeper\n- [ ] open\n- [x] done\n\nThat is all.";
    expect(read(source, { columns: 30 })).toEqual([
      "Steps:",
      "• pick a small step, and write",
      "  down the ratio",
      "  1. shrink it",
      "  2. watch",
      "     ◦ deeper",
      "○ open",
      "✓ done",
      "",
      "That is all.",
    ]);
    expect(read("- a\n  - b\n- [ ] c\n- [x] d\n1) e", { glyphMode: "ascii" })).toEqual(["- a", "  - b", "[ ] c", "[x] d", "1) e"]);
  });

  test("lifts code, tables, quotations and formulas out of the item that holds them", () => {
    const source = "1. Code:\n   ```js\n   const x = 1;\n   ```\n   - deeper\n\n     | a | b |\n     |---|---|\n     | 1 | 2 |\n\n     > quoted\n\n   $$x^2$$\n2. After";
    expect(set(source).split("\n")).toEqual([
      "1\\. Code:", "", "   ```js", "   const x = 1;", "   ```", "",
      "   • deeper", "", "   | a | b |", "   |---|---|", "   | 1 | 2 |", "", "   > quoted", "",
      "   `    x²`", "", "2\\. After",
    ]);
  });

  test("breaks lines between words and nowhere else", () => {
    const word = fc.oneof(
      fc.constantFrom("-", "+", "1.", "#", ">", "=", "|", "[0,", "1]", "**bold", "words**", "*and*", "`code`", "well-known", "a/b/c", "(see", "it)", "$x^2$", "~5", "f[i]"),
      fc.string({ unit: fc.constantFrom(..."abcdefgh"), minLength: 1, maxLength: 9 }),
    );
    fc.assert(fc.property(fc.array(word, { minLength: 1, maxLength: 40 }), fc.integer({ min: 20, max: 70 }), (words, columns) => {
      const source = `start ${words.join(" ")}`;
      const rows = read(source, { columns });
      expect(rows.join(" ")).toBe(said(source));
      for (const [index, row] of rows.entries()) {
        // A sign that would begin a block stays with the word before it.
        if (index > 0) expect(row).not.toMatch(/^(?:[-+=>|#]|1\.)(?: |$)/);
        if (sacredTextWidth(row) > columns) expect(row.replace(/ (?:[-+=>|#]|1\.)(?= |$)/g, "")).not.toContain(" ");
      }
    }), { numRuns: 300 });
  });

  test("whatever is typed, no letter is lost and none is made up", () => {
    // Raised and lowered ones count, and these six spell no command of TeX.
    const letters = (text: string) => text.normalize("NFKD").replace(/[^a-z]/g, "").replaceAll("https", "");
    const piece = fc.oneof(
      { weight: 3, arbitrary: fc.string({ unit: fc.constantFrom(..."jkqvwz"), minLength: 1, maxLength: 6 }) },
      { weight: 4, arbitrary: fc.constantFrom(
        " ", "\n", "\n\n", "    ", "**", "*", "_", "~~", "~", "`", "```\n", "[", "]", "](", "(", ")", "[^", "$", "$$", "\\(", "\\)", "\\[", "\\]", "\\",
        "- ", "* ", "1. ", "> ", "# ", "|", "|---|---|\n", "---\n", "<", ">", "&", "=", "https://", "[1, 2]", ".",
      ) },
    );
    fc.assert(fc.property(fc.array(piece, { maxLength: 40 }), fc.integer({ min: 16, max: 90 }), fc.constantFrom("unicode", "ascii"), (pieces, columns, glyphMode) => {
      const source = pieces.join("");
      const typed = letters(source);
      const seen = (page: Partial<TerminalPage>) => letters(read(source, { columns, glyphMode, ...page }).join(""));
      expect(seen({})).toBe(typed);
      expect(typed).toStartWith(seen({ caret: "" }));
    }), { numRuns: 1500 });
  });

  test("breaks scripts without blanks between their characters, but never before what closes a phrase", () => {
    expect(read("勉強するときは、まず自分の言葉で説明してみましょう。", { columns: 16 })).toEqual(["勉強するときは、", "まず自分の言葉で", "説明してみましょ", "う。"]);
  });

  test("a line of typed code, a rule and a note keep their form", () => {
    expect(set("Text.\n\n    indented code\n\n***\n\n> [!WARNING]\n> Mind the *gap*.").split("\n")).toEqual([
      "Text.", "", "    indented code", "", "---", "", "> **Warning**", "> Mind the *gap*.",
    ]);
  });
});

describe("an answer that is still arriving", () => {
  /** The rows of words: neither code nor the rows of a table. */
  const words = (rows: string) => rows.replace(/^ *```[^]*?(?:^ *```$|(?![^]))/gm, "").split("\n").filter((row) => !/^ *\|/.test(row)).map(shown);

  test("never shows half a mark, and always ends in its caret", () => {
    for (const source of [LESSON, MARKDOWN_PARITY_FIXTURE]) {
      for (let end = 1; end <= source.length; end += 1) {
        const arriving = set(source.slice(0, end), { caret: CARET });
        expect(arriving.split(CARET)).toHaveLength(2);
        expect(arriving).toEndWith(CARET);
        for (const row of words(arriving)) expect(row).not.toMatch(/\*|`|\]\(|\$[a-z\\]|\\[a-z([]|\|\|/i);
        // Half a table would print as bars and dashes.
        expect(arriving).not.toMatch(/^ *\|[^\n]*(?:\n\n|$)(?<!\|[^\n]*\n[^\n]*\n\n)/);
      }
    }
  });

  test("ends as it would have been set whole", () => {
    // Wide enough that the caret itself starts no new line.
    for (const source of [LESSON, MARKDOWN_PARITY_FIXTURE]) {
      expect(set(source, { columns: 120, caret: CARET }).replace(CARET, "").trimEnd()).toBe(set(source, { columns: 120 }));
    }
  });

  test("closes what is open, and holds back what cannot be read yet", () => {
    const arriving = (source: string) => set(source, { caret: CARET });
    expect(arriving("This is **impor")).toBe(`This is **impor**${CARET}`);
    expect(arriving("This is **important*")).toBe(`This is **important**${CARET}`);
    expect(arriving("Use `prin")).toBe(`Use \`prin\`${CARET}`);
    expect(arriving(tex`It is $\frac{1}{`)).toBe(`It is ${CARET}`);
    expect(arriving("It costs $5")).toBe(`It costs $5${CARET}`);
    expect(arriving("See [the notes](https://exa")).toBe(`See the notes${CARET}`);
    expect(arriving("One.\n\n$$\nx^2 +")).toBe(`One.\n\n${CARET}`);
    expect(arriving("One.\n\n-")).toBe(`One.\n\n${CARET}`);
    expect(arriving("| a | b |\n|---|")).toBe(CARET);
    expect(arriving("| a | b |\n|---|---|\n| 1 |")).toBe(`| a | b |\n|---|---|\n| 1 |\n\n${CARET}`);
    expect(arriving("```js\nconst x")).toBe(`\`\`\`js\nconst x${CARET}`);
  });
});
