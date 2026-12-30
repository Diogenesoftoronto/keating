import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { cutText, mentionReader, readReferences, type Block, type PaperPage } from "../shared/papers/index.js";

const box = { x: 0, y: 0, width: 100, height: 10 };
const block = (kind: Block["kind"], text: string, more: Partial<Block> = {}): Block => ({ kind, text, box, ...more });
const page = (number: number, blocks: Block[]): PaperPage => ({ number, width: 600, height: 800, blocks });
/** What a stretch of text links to, as [the words, the start of what they point to]. */
const linked = (pages: PaperPage[], text: string, raised?: Array<[number, number]>) => mentionReader(pages)(text, raised).map((mention) => [text.slice(mention.start, mention.end), mention.text.slice(0, 14)]);

describe("the list of references", () => {
  test("knows the first author however a journal writes the name", () => {
    const entries = ["Bloom, B. S. (1984). The 2 sigma problem.", "Bloom BS (1984) The 2 sigma problem.", "B.S. Bloom. 1984. The 2 sigma problem.", "Benjamin S. Bloom and Ann Other. 1984. The 2 sigma problem.", "12. Bloom, B. S. The 2 sigma problem. Educ. Res. 13, 4–16 (1984).", "[3] B. S. Bloom, Educ. Res. 13, 4 (1984)."];
    for (const entry of readReferences([page(1, entries.map((text) => block("reference", text)))])) {
      expect(entry.names).toContain("bloom");
      expect(entry.year).toBe("1984");
    }
    expect(readReferences([page(1, entries.map((text) => block("reference", text)))]).map((entry) => entry.number)).toEqual([undefined, undefined, undefined, undefined, 12, 3]);
  });

  test("an entry that runs over a page counts once", () => {
    expect(readReferences([page(1, [block("reference", "Bloom, B. (1984). The 2")]), page(2, [block("reference", "sigma problem.", { continues: true })])])).toHaveLength(1);
  });
});

describe("citing by name and year", () => {
  const list = [page(9, [
    block("reference", "Karpicke, J. D., and Bauernschmidt, A. (2011). Spaced retrieval."), block("reference", "Karpicke, J. D., and Blunt, J. R. (2011). Retrieval practice."),
    block("reference", "Karpicke, J. D., Blunt, J. R., Smith, M. S., and Karpicke, S. S. (2014a). Retrieval-based learning."), block("reference", "Karpicke, J. D., Lehman, M., and Aue, W. R. (2014b). An account."),
    block("reference", "Woźniak, P. A. (1990). Optimization of learning."), block("reference", "van der Linden, W. J. (2005). Linear models."), block("reference", "O’Brien, T. (2001). Notes."),
  ])];

  test("finds the right one of several by the same author", () => {
    expect(linked(list, "Reading again helps less (Karpicke and Blunt, 2011; Karpicke et al., 2014b).")).toEqual([["Karpicke and Blunt, 2011", "Karpicke, J. D"], ["Karpicke et al., 2014b", "Karpicke, J. D"]]);
    const read = mentionReader(list);
    expect(read("(Karpicke and Blunt, 2011)")[0]!.block).toBe(1);
    expect(read("(Karpicke and Bauernschmidt, 2011)")[0]!.block).toBe(0);
    expect(read("Karpicke et al. (2014b) say")[0]!.block).toBe(3);
  });

  test("reads names with accents, particles and apostrophes", () => {
    expect(linked(list, "Wo´zniak (1990), and van der Linden (2005), and O’Brien (2001).").map(([words]) => words)).toEqual(["Wo´zniak (1990", "Linden (2005", "O’Brien (2001"]);
  });

  test("leaves alone what names no source", () => {
    expect(linked(list, "In May 2011 Karpicke moved; Bloom (1984) is not in the list, nor is Karpicke (1999).")).toEqual([]);
  });
});

describe("citing by number", () => {
  const numbered = (start: string, end: string) => [1, 2, 3, 4, 5].map((n) => block("reference", `${start}${n}${end} Author ${"ABCDE"[n - 1]} (200${n}) Title.`));

  test("in brackets, each number by itself", () => {
    const pages = [page(1, [block("paragraph", "Known since [1], and again [2, 3].")]), page(2, numbered("[", "]"))];
    expect(linked(pages, "Seen before [1,3–5]. Not [9].").map(([words]) => words)).toEqual(["1", "3", "5"]);
    // A paper that uses brackets has powers and footnotes above the line, not sources.
    expect(linked(pages, "about 103 of the paper3 shows", [[8, 9], [22, 23]])).toEqual([]);
  });

  test("raised above the line, but not in a power", () => {
    const pages = [page(1, [block("paragraph", "Proteins fold1,2.", { raised: [[13, 16]] })]), page(2, numbered("", "."))];
    const text = "structures3,4, and 103 cells in 5 mm2.";
    expect(linked(pages, text, [[10, 13], [21, 22], [36, 37]]).map(([words]) => words)).toEqual(["3", "4"]);
  });
});

test("a list that a supplement begins again does not take the place of the first", () => {
  const pages = [
    page(1, [block("paragraph", "Experts train novices1. That is slow2, and it costs a lot3.", { raised: [[21, 22], [36, 37], [57, 58]] })]),
    page(2, ["One.", "Two.", "Three."].map((title, at) => block("reference", `${at + 1}. Smith, A. ${title} 2001.`))),
    page(3, [block("paragraph", "The supplement cites its own [1], [2], [3] in brackets.")]), page(4, [block("reference", "[1] Jones, B. Other. 2003.")]),
  ];
  expect(mentionReader(pages)(pages[0]!.blocks[0]!.text, pages[0]!.blocks[0]!.raised).map(({ page: on, block: at }) => [on, at])).toEqual([[2, 0], [2, 1], [2, 2]]);
});

test("figures and tables are found by their labels", () => {
  const pages = [page(2, [block("figure", "", { label: "Figure 3" }), block("caption", "Fig 3. The forgetting curve over 31 days.", { label: "Figure 3" }), block("caption", "Table 1. Savings scores.", { label: "Table 1" })])];
  expect(mentionReader(pages)("See Fig. 3, Figure 3A and Table 1, but not Fig 9.")).toEqual([
    { start: 4, end: 10, kind: "figure", page: 2, block: 1, text: "The forgetting curve over 31 days." },
    { start: 12, end: 20, kind: "figure", page: 2, block: 1, text: "The forgetting curve over 31 days." },
    { start: 26, end: 33, kind: "figure", page: 2, block: 2, text: "Savings scores." },
  ]);
  // Some journals write them small.
  expect(linked(pages, "It fell fast (figure 3; table 1).")).toEqual([["figure 3", "The forgetting"], ["table 1", "Savings scores"]]);
});

describe("properties", () => {
  const text = fc.array(fc.constantFrom("Smith", "and", "&", ",", "(", ")", "[", "]", "2001", "2001a", "et al.", "12", "–", "Fig 1", "A", "’", "\n", " "), { maxLength: 60 }).map((parts) => parts.join(" "));
  const pages = [page(1, [block("caption", "Fig 1. A drawing of it.", { label: "Figure 1" }), block("reference", "12. Smith, A. (2001). On it."), block("reference", "13. Smith, B. (2001a). On that.")])];

  test("links never overlap and never leave the text", () => {
    fc.assert(fc.property(text, (value) => {
      let end = 0;
      for (const mention of mentionReader(pages)(value)) { expect(mention.start).toBeGreaterThanOrEqual(end); expect(mention.end).toBeGreaterThan(mention.start); end = mention.end; }
      expect(end).toBeLessThanOrEqual(value.length);
    }));
  });

  test("cutting a text loses nothing, whatever is marked on it", () => {
    fc.assert(fc.property(fc.string({ maxLength: 80 }), fc.array(fc.tuple(fc.nat(90), fc.nat(90)), { maxLength: 6 }), (value, spans) => {
      const marks = spans.map(([a, b]) => ({ start: Math.min(a, b), end: Math.max(a, b) }));
      const pieces = cutText(value, marks);
      expect(pieces.map((piece) => piece.text).join("")).toBe(value);
      for (const piece of pieces) for (const mark of piece.marks) { expect(mark.start).toBeLessThanOrEqual(piece.start); expect(mark.end).toBeGreaterThanOrEqual(piece.start + piece.text.length); }
    }));
  });

  test("awkward text takes no time", () => {
    const started = performance.now();
    for (const value of ["Smith, Jones, ".repeat(300), "A".repeat(3000), "Smith and ".repeat(400), `Smith${" ".repeat(4000)}`, "[1, 2, ".repeat(800)]) mentionReader(pages)(value);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
