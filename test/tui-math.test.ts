import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";

import { mathLine, mathRows } from "../src/tui/math.js";
import { sacredTextWidth } from "../src/tui/sacred.js";

const tex = String.raw;
const drawn = (source: string, ...rest: [columns?: number]) => mathRows(source, "unicode", ...rest);

describe("a formula on one line", () => {
  test("is spaced as it would be printed: relations and operators apart, signs and factors close", () => {
    const lines: Array<[string, string, string]> = [
      ["x^2+1", "x² + 1", "x^2 + 1"],
      ["f'(x)=2x", "f′(x) = 2x", "f'(x) = 2x"],
      ["-3 \\cdot -4", "−3 · −4", "-3 * -4"],
      [tex`\sin^2\theta + \cos^2\theta = 1`, "sin² θ + cos² θ = 1", "sin^2 theta + cos^2 theta = 1"],
      [tex`A = \pi r^2 \approx 3.14 \times 5^2`, "A = πr² ≈ 3.14 × 5²", "A = pi r^2 ~= 3.14 x 5^2"],
      [tex`\{x \in \mathbb{R} \mid x > 0\}`, "{x ∈ ℝ | x > 0}", "{x in R | x > 0}"],
      [tex`x_1, x_2, \ldots, x_n`, "x₁, x₂, …, xₙ", "x_1, x_2, ..., x_n"],
      [tex`\text{H}_2\text{O}`, "H₂O", "H_2O"],
      [tex`f: A \to B`, "f: A → B", "f: A -> B"],
      ["1,000,000", "1,000,000", "1,000,000"],
      [tex`\int x dx`, "∫ x dx", "int x dx"],
      [tex`\hat{y} = \bar{x} + \vec{AB}`, "ŷ = x̄ + vec(AB)", "hat(y) = bar(x) + vec(AB)"],
      [tex`5\text{cm}`, "5 cm", "5 cm"],
      ["x ≤ α", "x ≤ α", "x <= alpha"],
    ];
    for (const [source, unicode, ascii] of lines) {
      expect(mathLine(source, "unicode"), source).toBe(unicode);
      expect(mathLine(source, "ascii"), source).toBe(ascii);
    }
  });

  test("puts brackets where a raised letter or a bar no longer says what belongs together", () => {
    const lines: Array<[string, string]> = [
      [tex`\frac{f(x+h)-f(x)}{h}`, "(f(x + h) − f(x))/h"],
      [tex`\frac{-b}{2a}`, "(−b)/(2a)"],
      [tex`P(A \mid B) = \frac{P(B \mid A)\,P(A)}{P(B)}`, "P(A | B) = P(B | A) P(A)/P(B)"],
      [tex`\frac{n!}{k!(n-k)!}`, "n!/(k!(n − k)!)"],
      [tex`\frac{dy}{dx} = \frac12 x`, "dy/dx = ½x"],
      [tex`\frac{a}{b} c`, "(a/b) c"],
      [tex`\sqrt2 x + \sqrt{x+1}`, "√2 x + √(x + 1)"],
      [tex`e^{i\pi} + x^{2n}`, "e^(iπ) + x²ⁿ"],
      [tex`\lim_{h \to 0} (2x+h)`, "lim_(h→0) (2x + h)"],
      [tex`\binom{n}{k}`, "(n choose k)"],
    ];
    for (const [source, unicode] of lines) expect(mathLine(source, "unicode"), source).toBe(unicode);
  });

  test("reads matrices row by row, cases as one brace, and an aligned derivation as one chain", () => {
    expect(mathLine(tex`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`, "unicode")).toBe("(a b; c d)");
    expect(mathLine(tex`\begin{cases} 1 & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}`, "unicode")).toBe("{1 if x > 0; 0 otherwise}");
    expect(mathLine(tex`\begin{aligned} (a+b)^2 &= a^2 + 2ab + b^2 \\ &= c^2 \end{aligned}`, "unicode")).toBe("(a + b)² = a² + 2ab + b² = c²");
  });
});

describe("a formula on rows of its own", () => {
  test("stacks fractions on their bar and limits on their sign, level with the rest", () => {
    expect(drawn(tex`\lim_{h \to 0} \frac{f(x+h) - f(x)}{h}`)).toEqual([
      "    f(x + h) − f(x)",
      "lim ───────────────",
      "h→0        h",
    ]);
    expect(drawn(tex`\sum_{i=1}^{n} i = \frac{n(n+1)}{2}`)).toEqual([
      " n      n(n + 1)",
      " ∑  i = ────────",
      "i=1        2",
    ]);
    expect(mathRows(tex`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`, "ascii")).toEqual([
      "    -b +- sqrt(b^2 - 4ac)",
      "x = ---------------------",
      "             2a",
    ]);
  });

  test("grows brackets, braces and roots with what they hold", () => {
    expect(drawn(tex`\left(1 + \frac{1}{n}\right)^n`)).toEqual(["╭     1 ╮ⁿ", "│ 1 + ─ │", "╰     n ╯"]);
    expect(drawn(tex`\sqrt{\frac{a}{b}}`)).toEqual([" ┌──", " │ a", " │ ─", "√│ b"]);
    expect(drawn(tex`f = \begin{cases} 1 & \text{if } x > 0 \\ 0 & \text{otherwise} \end{cases}`)).toEqual([
      "    ╭ 1   if x > 0",
      "f = ┤",
      "    ╰ 0   otherwise",
    ]);
    expect(mathRows(tex`\begin{bmatrix} 1 & 0 \\ 0 & 1 \end{bmatrix} v`, "ascii")).toEqual(["[ 1  0 ] v", "[ 0  1 ]"]);
  });

  test("keeps bars, minus signs and limits from running into their neighbours", () => {
    expect(drawn(tex`x = -\frac{c}{a}`)).toEqual(["      c", "x = − ─", "      a"]);
    expect(drawn(tex`\frac{\frac{a}{b}}{c}`)).toEqual([" a", " ─", " b", "───", " c"]);
    expect(drawn(tex`\sum_{n=0}^\infty \frac{x^n}{n!}`)?.at(-1)).toBe("n=0 n!");
  });

  test("goes on at its relations when it is too wide for the column, and is folded when even a part is", () => {
    const chain = tex`\frac{(x+h)^2 - x^2}{h} = \frac{2xh + h^2}{h} = 2x + h`;
    expect(drawn(chain, 30)).toEqual([
      "(x + h)² − x²   2xh + h²",
      "───────────── = ────────",
      "      h            h",
      "",
      "  = 2x + h",
    ]);
    expect(drawn(chain, 14)?.filter((row) => row === "")).toHaveLength(2);
    expect(drawn(chain, 12)).toEqual(["((x + h)² −", "  x²)/h =", "  (2xh +", "  h²)/h = 2x", "  + h"]);
  });
});

describe("what cannot be set", () => {
  test("is refused whole: an unknown command, an open group, a script with two owners", () => {
    for (const source of [tex`\foo{x}`, tex`\frac{1`, "x^a^b", tex`\begin{tikzpicture}\end{tikzpicture}`, tex`\left( x`, "}", `${"{".repeat(60)}x${"}".repeat(60)}`]) {
      expect(mathLine(source, "unicode"), source).toBeNull();
      expect(mathRows(source, "ascii"), source).toBeNull();
    }
  });

  const modes = ["unicode", "ascii"] as const;
  /** One word can be wider than the column; nothing else may be. */
  const expectFit = (rows: readonly string[], columns: number) => {
    for (const text of rows) if (sacredTextWidth(text) > columns) expect(text.trim()).not.toContain(" ");
  };

  test("sets every formula built from what it knows, inside any column, in ASCII when asked to", () => {
    const { formula } = fc.letrec<{ formula: string; atom: string }>((tie) => ({
      atom: fc.constantFrom("x", "y", "12", "f(x)", "n!", tex`\alpha`, tex`\sin x`, tex`\text{if }`, "a + b", "-1", "a = b", tex`\le`, tex`\hat{y}`, ","),
      formula: fc.oneof({ maxDepth: 4, withCrossShrink: true },
        tie("atom"),
        fc.tuple(tie("formula"), tie("formula")).map(([a, b]) => `${a} ${b}`),
        fc.tuple(tie("formula"), tie("formula")).map(([a, b]) => tex`\frac{${a}}{${b}}`),
        fc.tuple(tie("formula"), tie("formula"), tie("formula")).map(([a, b, c]) => tex`{${a}}_{${b}}^{${c}}`),
        fc.tuple(tie("formula"), tie("formula")).map(([a, b]) => tex`\sum_{${a}} ${b}`),
        tie("formula").map((a) => tex`\sqrt{${a}}`),
        tie("formula").map((a) => tex`\left(${a}\right]`),
        tie("formula").map((a) => tex`\overline{${a}}`),
        fc.tuple(tie("formula"), tie("formula")).map(([a, b]) => tex`\begin{pmatrix} ${a} & ${b} \\ ${b} & ${a} \end{pmatrix}`),
      ),
    }));
    fc.assert(fc.property(formula, fc.integer({ min: 8, max: 60 }), (source, columns) => {
      for (const mode of modes) {
        const [line, whole, rows] = [mathLine(source, mode), mathRows(source, mode), mathRows(source, mode, columns)];
        expect(line, source).not.toBeNull();
        expect(line).not.toContain("\n");
        expectFit(rows!, columns);
        // Given room, nothing is broken: the widest row is as wide as the formula.
        expect(mathRows(source, mode, Math.max(...whole!.map(sacredTextWidth)) + 2)).toEqual(whole);
        if (mode === "ascii") expect(`${line}${whole!.join("")}`).toMatch(/^[\x20-\x7e]*$/);
      }
    }), { numRuns: 300 });
  });

  test("never throws on what is not a formula at all", () => {
    const piece = fc.oneof(
      fc.constantFrom("x", "+", "{", "}", "^", "_", "&", "'", "[", ")", "\\\\", tex`\frac`, tex`\sqrt`, tex`\left`, tex`\right`, tex`\begin{cases}`, tex`\end{cases}`, tex`\text`, tex`\not`, tex`\limits`, tex`\hat`),
      fc.string({ unit: "grapheme", maxLength: 3 }),
    );
    fc.assert(fc.property(fc.array(piece, { maxLength: 24 }), fc.integer({ min: 8, max: 60 }), (pieces, columns) => {
      const source = pieces.join("");
      for (const mode of modes) {
        const rows = mathRows(source, mode, columns);
        expect(mathLine(source, mode) === null).toBe(rows === null);
        if (rows) expectFit(rows, columns);
      }
    }), { numRuns: 400 });
  });
});
