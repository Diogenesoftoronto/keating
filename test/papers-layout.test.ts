import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { seededRandom } from "../shared/codebase/hash.js";
import { countWords, findQuote, locatePassage, mentionReader, readFigures, readHeading, readLayout, readSections, sectionAt, sectionBlocks, sentencesOf, structureQuestions, type Bookmark, type PageText, type PaperPage, type TextRun } from "../shared/papers/index.js";

const WIDTH = 612;
const HEIGHT = 792;
const run = (text: string, x: number, y: number, size = 10, font = "serif"): TextRun => ({ text, x, y, width: text.length * size * 0.5, size, font });

/** Sets a paragraph in lines of at most `width` points, as a typesetter would, breaking words when asked. */
function set(text: string, x: number, y: number, width: number, { size = 10, font = "serif", indent = 0 }: { size?: number; font?: string; indent?: number } = {}): { runs: TextRun[]; next: number } {
  const runs: TextRun[] = [];
  const most = Math.floor(width / (size * 0.5));
  let line = "";
  let at = y;
  const flush = (last = false) => {
    const shift = runs.length ? 0 : indent;
    // Justified text ends at the margin, except in the last line.
    runs.push({ ...run(line, x + shift, at, size, font), width: last ? line.length * size * 0.5 : width - shift });
    at += size * 1.2;
    line = "";
  };
  for (const word of text.split(" ")) {
    const room = most - line.length - 1 - (runs.length ? 0 : Math.ceil(indent / (size * 0.5)));
    if (word.length <= room) { line = line ? `${line} ${word}` : word; continue; }
    if (word.length > 8 && room > 5 && /^\p{Ll}+$/u.test(word)) { line = `${line} ${word.slice(0, 4)}-`; flush(); line = word.slice(4); continue; }
    flush();
    line = word;
  }
  flush(true);
  return { runs, next: at };
}

const page = (number: number, runs: TextRun[]): PageText => ({ number, width: WIDTH, height: HEIGHT, runs });
const kinds = (pages: PaperPage[]) => pages.flatMap((entry) => entry.blocks.map((block) => `${block.kind}${block.level ?? ""}`));

const WORDS = "memory forgetting learners practice recall study delay interval evidence measured without during session curve material later early weeks answer rated strong weak result between groups which showed because retention lessons".split(" ");
const sentence = (seed: number, length = 14) => {
  const random = seededRandom(String(seed));
  const words = Array.from({ length }, () => WORDS[Math.floor(random() * WORDS.length)]!);
  return `${words[0]!.charAt(0).toUpperCase()}${words.join(" ").slice(1)}.`;
};
const prose = (seed: number, sentences = 5) => Array.from({ length: sentences }, (_, at) => sentence(seed * 31 + at)).join(" ");

/** A small paper in two columns, with the furniture a journal adds. */
function paper(): { pages: PageText[]; text: string[] } {
  const text = Array.from({ length: 9 }, (_, at) => prose(at + 1, 6));
  const furniture = (number: number) => [run("Journal of Examples", 250, 40, 8), run(String(number), 300, 760, 8)];
  const first: TextRun[] = [run("How long do people remember what they read", 100, 90, 18, "bold"), run("Ada Example", 200, 115, 11), run("Ben Sample", 330, 115, 11)];
  const left = 60, right = 320, column = 230;
  let y = 160;
  const add = (into: TextRun[], block: { runs: TextRun[]; next: number }, gap = 6) => { into.push(...block.runs); y = block.next + gap; };
  add(first, set("Abstract", left, y, column, { font: "bold", size: 11 }), 2);
  add(first, set(text[0]!, left, y, column));
  add(first, set("1 Introduction", left, y, column, { font: "bold", size: 12 }), 2);
  add(first, set(text[1]!, left, y, column));
  add(first, set(text[2]!, left, y, column, { indent: 12 }));
  y = 160;
  add(first, set(text[3]!, right, y, column));
  add(first, set("2 Method", right, y, column, { font: "bold", size: 12 }), 2);
  add(first, set(text[4]!, right, y, column));
  const second: TextRun[] = [];
  // Labels of a drawing, above its caption.
  second.push(run("100", 70, 100, 7, "sans"), run("50", 70, 150, 7, "sans"), run("0", 70, 200, 7, "sans"), run("days", 150, 215, 7, "sans"));
  add(second, set("Figure 1: The share of words people remember falls quickly at first and slowly later.", left, 240, column, { size: 9 }), 14);
  add(second, set(text[5]!, left, y, column));
  add(second, set("3 Results", left, y, column, { font: "bold", size: 12 }), 2);
  add(second, set(text[6]!, left, y, column));
  add(second, set(text[7]!, right, 80, column));
  add(second, set("Table 1: Answers by group.", right, y, column, { size: 9 }), 10);
  for (const [at, row] of [["group", "right", "wrong"], ["early", "12", "8"], ["late", "6", "14"]].entries()) second.push(...row.map((cell, column) => run(cell, right + column * 70, y + at * 12, 9)));
  y += 60;
  add(second, set("References", right, y, column, { font: "bold", size: 12 }), 2);
  for (const entry of ["Example A. Remembering lists of words. Journal of Memory 12, 2001, pages 1 to 20.", "Sample B. Forgetting lists of words again. Journal of Memory 13, 2002, pages 3 to 9."]) {
    const block = set(entry, right + 12, y, column - 12, { size: 9 });
    second.push({ ...block.runs[0]!, x: right }, ...block.runs.slice(1));
    y = block.next;
  }
  const third: TextRun[] = [];
  add(third, set(text[8]!, left, 80, column));
  return { pages: [page(1, [...furniture(1), ...first]), page(2, [...furniture(2), ...second]), page(3, [...furniture(3), ...third])], text };
}

describe("readLayout", () => {
  const { pages, text } = paper();
  const read = readLayout(pages);
  const all = read.flatMap((entry) => entry.blocks);

  test("finds the title, the authors and the headings, and drops what every page repeats", () => {
    expect(all[0]).toMatchObject({ kind: "title", text: "How long do people remember what they read" });
    expect(all.filter((block) => block.kind === "byline").map((block) => block.text).join(" ")).toContain("Ada Example");
    expect(all.filter((block) => block.kind === "heading").map((block) => block.text)).toEqual(["Abstract", "1 Introduction", "2 Method", "3 Results", "References"]);
    expect(JSON.stringify(read)).not.toContain("Journal of Examples");
  });

  test("reads down one column and then the next, and mends words broken at the end of a line", () => {
    const paragraphs = all.filter((block) => block.kind === "paragraph").map((block) => block.text);
    expect(paragraphs).toEqual(text.slice(0, 8));
  });

  test("keeps the labels of a figure and the cells of a table out of the text, as areas of the page", () => {
    const figure = all.find((block) => block.kind === "figure")!;
    expect(figure).toMatchObject({ label: "Figure 1", text: "" });
    expect(figure.box.y).toBeLessThan(100);
    expect(figure.box.y + figure.box.height).toBeLessThan(240);
    expect(all.find((block) => block.kind === "table")).toMatchObject({ label: "Table 1" });
    expect(all.some((block) => block.kind !== "caption" && /\b(?:days|wrong|14)\b/.test(block.text))).toBe(false);
  });

  test("splits the reference list into its entries, and goes on with it on the next page", () => {
    expect(all.filter((block) => block.kind === "reference").map((block) => block.text.slice(0, 10))).toEqual(["Example A.", "Sample B. ", text[8]!.slice(0, 10)]);
  });

  test("finds a numbered list of references that has no heading, and where it ends", () => {
    const [left, right] = [60, 320];
    const body: TextRun[] = [];
    for (const [at, x] of [left, right].entries()) { let y = 80; for (let part = 0; part < 4; part += 1) { const block = set(prose(40 + at * 4 + part, 6), x, y, 230); body.push(...block.runs); y = block.next + 6; } }
    const entries = Array.from({ length: 24 }, (_, at) => `${at + 1}. Sample, B. & Example, A. Forgetting lists of words, part ${at + 1}. Journal of Memory 12, 3–9 (${1990 + at}).`);
    const list: TextRun[] = [...set(prose(60, 6), left, 80, 230).runs];
    let [x, y] = [left, 260];
    for (const entry of entries) {
      if (y > 700) [x, y] = [right, 80];
      const [number, ...rest] = entry.split(" ");
      const block = set(rest.join(" "), x + 14, y, 216, { size: 7 });
      list.push(run(number!, x, y, 7), ...block.runs);
      y = block.next;
    }
    list.push(...set("Publisher’s note The publisher remains neutral with regard to claims in maps.", right, y + 20, 230, { size: 7 }).runs);
    const read = readLayout([page(1, body), page(2, list)]);
    expect(read[1]!.blocks.filter((block) => block.kind === "reference").map((block) => block.text)).toEqual(entries);
    expect(read[1]!.blocks.at(-1)).toMatchObject({ kind: "note", text: expect.stringContaining("Publisher’s note") });
    // Ten rules in ordinary type are not a list of sources.
    const rules = Array.from({ length: 12 }, (_, at) => run(`${at + 1}. Read the abstract first, then the figures.`, left, 80 + at * 14));
    expect(readLayout([page(1, body), page(2, rules)])[1]!.blocks.some((block) => block.kind === "reference")).toBe(false);
  });

  test("follows a list of references across the foot of two columns, level with its heading", () => {
    const [left, right] = [60, 320];
    const runs: TextRun[] = [...set(prose(50, 9), left, 80, 230).runs, ...set(prose(51, 5), right, 80, 230).runs, ...set(prose(54, 4), right, 320, 230, { size: 8 }).runs, run("References", left, 471, 7, "bold")];
    const entries = Array.from({ length: 8 }, (_, at) => `${at + 1}. Example A (${1990 + at}) Forgetting lists of words, part ${at + 1}. Journal of Memory 12: 3–9.`);
    for (const [at, entry] of entries.entries()) runs.push(...set(entry, at < 3 ? left : right, (at < 3 ? 484 + at * 20 : 470.8 + (at - 3) * 20), 230, { size: 7 }).runs);
    // A page of the list alone, so that small type is not all there is to tell it by.
    const read = readLayout([page(1, [...set(prose(52, 12), left, 80, 230).runs, ...set(prose(53, 12), right, 80, 230).runs]), page(2, runs)]);
    expect(read[1]!.blocks.map((block) => [block.kind, block.kind === "reference" ? block.text : ""])).toEqual([["paragraph", ""], ["paragraph", ""], ["paragraph", ""], ["heading", ""], ...entries.map((entry) => ["reference", entry])]);
  });

  test("a reference that a column cuts stays one, and the numbers that end it are no page number", () => {
    const body = (seed: number) => [...set(prose(seed, 12), 60, 54, 230).runs, ...set(prose(seed + 1, 12), 320, 54, 230).runs];
    const entries = Array.from({ length: 12 }, (_, at) => [`${at + 1}. Example A, Sample B, Third C, Fourth D (${1990 + at})`, `Forgetting lists of words, part ${at + 1}. Journal Mem 50:`, `${1500 + at}–${1510 + at}.`]);
    const lines = entries.flatMap((entry, at) => entry.map((text, line) => ({ text, x: (at < 6 || (at === 6 && line === 0) ? 45 : 306) + (line ? 12 : 0) })));
    const left = lines.filter(({ x }) => x < 100).length;
    const runs = lines.map(({ text, x }, at) => run(text, x, 54 + (at < left ? at : at - left) * 8.4, 7));
    const read = readLayout([page(1, body(60)), page(2, body(62)), page(3, body(64)), page(4, [run("References", 45, 42, 9, "bold"), ...runs])]);
    expect(read[3]!.blocks.filter((block) => block.kind === "reference").map((block) => block.text)).toEqual(entries.map((entry) => entry.join(" ")));
  });

  test("gives the same blocks every time", () => { expect(readLayout(pages)).toEqual(read); });

  test("marks letters above and below the line", () => {
    const [only] = readLayout([page(1, [run("Water is H", 60, 200), { ...run("2", 110, 202, 6), width: 4 }, run("O, as many have shown", 114, 200), { ...run("12,13", 219, 196, 6), width: 15 }, run(" over the years.", 234, 200)])]);
    const [block] = only!.blocks;
    expect(block!.text).toBe("Water is H2O, as many have shown12,13 over the years.");
    expect(block!.lowered!.map(([from, to]) => block!.text.slice(from, to))).toEqual(["2"]);
    expect(block!.raised!.map(([from, to]) => block!.text.slice(from, to))).toEqual(["12,13"]);
  });

  test("puts an accent on the letter it is drawn over, whichever of the two the file draws first", () => {
    const pages = [page(1, [
      // TeX draws the accent first and moves back for the letter, others the other way round.
      { ...run("Maja Popovi´", 60, 100), width: 60 }, { ...run("c, Ondˇ", 116, 100), width: 40 }, run("rej Bojar and Franc", 152, 100), { ...run("¸ois Yvon wrote it.", 243, 100), width: 95 },
      { ...run("Helmut Prior and Onur Gu", 60, 112), width: 120 }, { ...run("¨ ntu", 176, 112), width: 22 }, { ...run("¨ rku", 194, 112), width: 22 }, run("¨ n (2008) agree with Boe", 212, 112), run("¨ and others.", 333, 112),
    ])];
    expect(readLayout(pages)[0]!.blocks.map((block) => block.text).join(" ")).toBe("Maja Popović, Ondřej Bojar and François Yvon wrote it. Helmut Prior and Onur Güntürkün (2008) agree with Boë and others.");
    // An accent that stands over nothing stays what it is.
    expect(readLayout([page(1, [run("a hat ˆ", 60, 100), run("is a sign", 110, 100)])])[0]!.blocks[0]!.text).toBe("a hat ˆ is a sign");
  });

  test("puts a dot that is stored as a low line over its letter", () => {
    const runs = [...set(prose(3), 60, 100, 400).runs, run("where", 60, 300), run("_", 91, 297.4), { ...run("f", 90, 300, 10, "italic"), width: 5 }, run("is how fast it changes, and a_b is a name.", 100, 300)];
    expect(readLayout([page(1, runs)])[0]!.blocks.map((block) => block.text).join(" ")).toContain("where \u1e1f is how fast it changes, and a_b is a name.");
  });

  test("reads the signs of a formula, and its root, in files that store them as other letters", () => {
    const signs = (text: string, x: number, y = 300) => run(text, x, y, 10, "pi");
    const filler = Array.from({ length: 6 }, (_, at) => signs("þ", 60 + at * 20, 400));
    const runs = [...set(prose(3), 60, 100, 400).runs, run("so", 60, 300), signs("¼", 74), signs("f½", 80), run("1", 90, 300), signs("þ", 96), run("2", 102, 300), signs("\u008a", 108), signs("g", 113), run("holds for four of them.", 124, 300),
      run("and c", 60, 340), signs("¼", 88, 340), { ...run("ffiffiffiffi", 105, 331, 10, "root"), width: 30 }, run("2E", 105, 340), run("p", 98, 331, 10, "root"), run("is the rest of it, and there is no more of it than that.", 140, 340), ...filler];
    const read = readLayout([page(1, runs)])[0]!.blocks;
    const text = read.map((block) => block.text).join(" ");
    expect(text).toContain("so ={[1+2]} holds for four of them.");
    expect(text).toMatch(/and c = √\s?2E is the rest of it, and/);
    expect(text).not.toContain("ffi");
    // A root needs its bar, so that line is shown as printed as well.
    expect(read.find((block) => block.text.includes("√"))!.formulas!.some((area) => area.y < 336 && area.y + area.height > 340)).toBe(true);
  });

  test("a sentence that a box interrupts goes on behind it, and the box waits until its part of the paper ends", () => {
    const [first, last] = [prose(20, 8).slice(0, -1), "they were told about it in the end. And that was all there was to say about the matter."];
    const heading = (text: string, y: number) => set(text, 60, y, 400, { font: "bold", size: 12 }).runs;
    const sheets = [
      page(1, [...heading("Introduction", 80), ...set(prose(21, 8), 60, 100, 400).runs, ...set(first, 60, 300, 400).runs]),
      page(2, [...heading("Author Summary", 80), ...set(prose(22), 60, 100, 400).runs, ...set(last, 60, 300, 400).runs, ...heading("Results", 400), ...set(prose(23), 60, 420, 400).runs]),
    ];
    const read = readLayout(sheets);
    const second = read[1]!.blocks;
    expect(second.map((block) => block.text)).toEqual([last, "Author Summary", prose(22), "Results", prose(23)]);
    expect(second[0]!.continues).toBe(true);
  });

  test("a sentence printed large between two columns does not part the one that runs around it", () => {
    const [left, right] = [60, 320];
    const first = prose(24, 12).slice(0, -1);
    const runs = [...set(prose(25, 6), left, 100, 230).runs, ...set(first, left, 330, 230).runs, ...set("It can be shown that most of this is false.", right, 100, 230, { size: 14, font: "large" }).runs,
      ...set(`they took part in it once more. ${prose(26, 6)}`, right, 180, 230).runs];
    const { blocks } = readLayout([page(1, runs), page(2, [...set(prose(27, 12), left, 100, 230).runs, ...set(prose(28, 12), right, 100, 230).runs])])[0]!;
    expect(blocks.find((block) => block.text.startsWith(first.slice(0, 60)))?.text).toBe(`${first} they took part in it once more. ${prose(26, 6)}`);
  });

  test("editors and dates beside the wide text of a first page are no part of it", () => {
    const beside = ["Edited by:", "Ada Example,", "University of Examples, Somewhere", "Reviewed by:", "Ben Sample,", "University of Samples, Elsewhere", "This article was submitted to", "a section of the journal called", "Citation of this article:", "Example A and Sample B (2016)", "How long do people remember it", "when they read it only one time"];
    const first = [run("How long do people remember what they read", 180, 90, 18, "bold"), run("Ada Example and Ben Sample", 180, 115, 11), ...set(prose(31, 7), 180, 160, 372).runs, ...set("INTRODUCTION", 180, 330, 300, { font: "bold", size: 12 }).runs, ...set(prose(32, 9), 180, 350, 372).runs,
      ...beside.map((text, at) => { const width = text.length * (3 + at % 3 / 5); return { ...run(text, 160 - width, 300 + at * 10, 7, "italic"), width }; })];
    const rest = [2, 3, 4].map((number) => page(number, [...set(prose(number * 7, 12), 45, 100, 245).runs, ...set(prose(number * 8, 12), 306, 100, 245).runs]));
    const read = readLayout([page(1, first), ...rest]);
    expect(read[0]!.blocks.filter((block) => block.kind !== "note").map((block) => block.text)).toEqual(["How long do people remember what they read", "Ada Example and Ben Sample", prose(31, 7), "INTRODUCTION", prose(32, 9)]);
    expect(read[0]!.blocks.filter((block) => block.kind === "note").map((block) => block.text).join(" ")).toContain("Ben Sample, University of Samples, Elsewhere");
  });

  test("the names of many authors belong to the title, without the signs for a letter, and dates beside them are notes", () => {
    const names = Array.from({ length: 30 }, (_, at) => `Ada${at} Example`);
    const lines = [0, 1, 2, 3, 4].map((line) => names.slice(line * 6, line * 6 + 6).join(", "));
    const first = [run("How long do people remember", 60, 70, 24, "bold"), ...lines.flatMap((text, at) => [run(`${text},`, 60, 110 + at * 11, 9, "bold"), run("✉", 62 + text.length * 4.5, 107 + at * 11, 9, "signs")]),
      ...set(prose(33, 9), 60, 200, 460).runs, run("Accepted: 17 June 2020", 60, 420, 10, "bold"), ...set(prose(34, 9), 60, 460, 460).runs];
    const { blocks } = readLayout([page(1, first), page(2, set(prose(35, 12), 60, 100, 460).runs)])[0]!;
    const byline = blocks.filter((block) => block.kind === "byline").map((block) => block.text).join(" ");
    for (const name of names) expect(byline).toContain(name);
    expect(blocks.some((block) => block.text.includes("✉"))).toBe(false);
    expect(blocks.find((block) => block.text.startsWith("Accepted"))?.kind).toBe("note");
  });

  test("takes out running heads that stand well inside the page, when every page has them at one height", () => {
    const pages = Array.from({ length: 5 }, (_, at) => page(at + 1, [run("ADA EXAMPLE AND BEN SAMPLE", 200, 98, 7), run(String(at + 1), 60, 98, 7), ...set(prose(80 + at, 6), 60, 114, 460).runs]));
    const read = readLayout(pages);
    expect(JSON.stringify(read)).not.toContain("ADA EXAMPLE");
    expect(read.map((entry) => entry.blocks.map((block) => block.text).join(" "))).toEqual(pages.map((_, at) => prose(80 + at, 6)));
  });

  test("puts names in a row apart, drops the sign of a register behind one, and keeps their numbers raised", () => {
    const read = readLayout([page(1, [run("What a page says about its authors", 100, 60, 18, "bold"),
      run("Ada ExampleID", 100, 100), run("1", 165, 96, 6), run("Ben Sample", 230, 100), run("2", 280, 96, 6), run("Cy Third", 340, 100), run("Abstract", 60, 130, 12, "bold"), ...set(prose(91, 8), 60, 150, 460).runs])]);
    const names = read[0]!.blocks[1]!;
    expect(names).toMatchObject({ kind: "byline", text: "Ada Example1, Ben Sample2, Cy Third" });
    expect(names.raised!.map(([start, end]) => names.text.slice(start, end))).toEqual(["1", "2"]);
  });

  test("reads the authors before an address that is as wide as both columns", () => {
    const [first, ...rest] = paper().pages;
    const wide = "1 Institute for the Study of Examples, University of Somewhere, Some Town, Some Country, and other places besides";
    const runs = [...first!.runs.filter(({ text }) => text !== "Ada Example" && text !== "Ben Sample"), run("Ada Example and Ben Sample", 60, 115, 11), run(wide, 60, 135, 8)];
    const names = readLayout([{ ...first!, runs }, ...rest])[0]!.blocks.filter(({ kind }) => kind === "byline").map(({ text }) => text);
    expect(names).toEqual(["Ada Example and Ben Sample", wide]);
  });

  test("finds a title that is no larger than the text", () => {
    const read = readLayout([page(1, [run("A TITLE LIKE ANY OTHER LINE", 200, 80, 10, "bold"), run("ADA EXAMPLE AND BEN SAMPLE", 200, 104), run("Introduction", 60, 140, 10, "bold"), ...set(prose(90, 8), 60, 156, 460).runs])]);
    expect(read[0]!.blocks.slice(0, 3)).toMatchObject([{ kind: "title", text: "A TITLE LIKE ANY OTHER LINE" }, { kind: "byline" }, { kind: "heading", text: "Introduction" }]);
  });

  test("puts the two parts of a paragraph that a page splits next to each other, and does not split a word", () => {
    const cut = set(`${prose(92, 2)} In practice most of these people remem-`, 60, 640, 460).runs;
    const read = readLayout([
      page(1, [run("What a page break does", 100, 60, 18, "bold"), run("Introduction", 60, 100, 12, "bold"), ...set(prose(93, 12), 60, 120, 460).runs, ...cut, run("1", 60, 697, 5), run("They were asked twice.", 63, 700, 8)]),
      page(2, [run("100", 70, 90, 7, "sans"), run("50", 70, 140, 7, "sans"), run("days", 150, 205, 7, "sans"), ...set("Figure 1: The share of words that people remember after some days.", 60, 230, 460, { size: 9 }).runs, ...set(`ber the lists for weeks. ${prose(94, 8)}`, 60, 270, 460).runs]),
      page(3, set(prose(95, 12), 60, 100, 460).runs),
    ]);
    expect(kinds([read[0]!]).slice(-2)).toEqual(["note", "paragraph"]);
    expect(read[0]!.blocks.at(-1)!.text).toEndWith("most of these people remember");
    expect(read[1]!.blocks[0]).toMatchObject({ kind: "paragraph", continues: true });
    expect(read[1]!.blocks[0]!.text).toStartWith("the lists for weeks.");
    expect(kinds([read[1]!]).sort()).toEqual(["caption", "figure", "paragraph"]);
  });

  test.each([
    ["the best units are task-", "specific ones, and a task is specific here", "task-specific ones"],
    ["we looked at slow-", "flowing water, or water flowing by", "slow-flowing water"],
    ["pupils in middle-", "and high-school classes, in the middle", "middle- and high-school"],
    ["pupils in lower-", "and upper-secondary classes", "lower- and upper-secondary"],
    ["all of the pages 1412–", "1421 say so", "1412–1421"],
    ["it is kept at doi:10.1016/", "0304-3959(80)90025-1 now", "doi:10.1016/0304-3959(80)90025-1"],
    ["people were remem-", "bering the lists", "remembering"],
  ])("joins %p and %p as the page means it", (first, second, expected) => {
    const lead = set(prose(96, 6), 60, 100, 460);
    expect(readLayout([page(1, [...lead.runs.slice(0, -1), { ...run(first, 60, lead.next - 12), width: 460 }, run(second, 60, lead.next)])])[0]!.blocks.map(({ text }) => text).join(" ")).toContain(expected);
  });

  test("a heading goes with its paragraph when that runs on overleaf, behind the notes of the page", () => {
    const text = prose(61, 24);
    const cut = text.lastIndexOf(" ", 900);
    const read = readLayout([
      page(1, [run("Introduction", 60, 60, 12, "bold"), ...set(prose(62, 20), 60, 80, 460).runs, run("Method", 60, 520, 12, "bold"), ...set(text.slice(0, cut), 60, 540, 460).runs, run("1", 60, 697, 5), run("Asked twice, a week apart.", 64, 700, 8)]),
      page(2, [...set(text.slice(cut + 1), 60, 60, 460).runs, run("Results", 60, 300, 12, "bold"), ...set(prose(63, 20), 60, 320, 460).runs]),
    ]);
    expect(read[0]!.blocks.map(({ kind, text }) => kind === "heading" ? text : kind)).toEqual(["Introduction", "paragraph", "note", "Method", "paragraph"]);
    expect(read[1]!.blocks[0]).toMatchObject({ kind: "paragraph", continues: true });
  });

  test("keeps the first lines of a page that starts higher than the others", () => {
    const pages = Array.from({ length: 9 }, (_, at) => page(at + 1, [run("ADA EXAMPLE", 60, 40, 8), ...set(prose(100 + at, 20), 60, at === 3 ? 68 : 110, 460).runs]));
    const read = readLayout(pages);
    expect(read.map((entry) => entry.blocks.map((block) => block.text).join(" "))).toEqual(pages.map((_, at) => prose(100 + at, 20)));
  });

  test("goes on with a paragraph in the next column when a name comes first there", () => {
    const [left, right] = [set(`${prose(110, 9)} The prints are larger than those at`, 60, 100, 230), set(`Laetoli in many ways. ${prose(111, 9)}`, 320, 100, 230)];
    const read = readLayout([page(1, [...left.runs, ...right.runs])]);
    expect(read[0]!.blocks.map(({ text }) => text)).toEqual([`${prose(110, 9)} The prints are larger than those at Laetoli in many ways. ${prose(111, 9)}`]);
  });

  test("does not take a paragraph for cells of a table because a formula breaks its first line", () => {
    const text = set(prose(112, 8), 60, 330, 460).runs;
    const first = text[0]!;
    const hat = [run("The factor of scale is", 60, 318), run("^", 175, 315.5, 10, "maths"), run("R", 174.4, 318, 10, "maths"), { ...run("and it compares the spread of distri-", 182, 318), width: 338 }];
    const cells = [["model", "size", "fit"], ["final", "23", "0.67"], ["basic", "8", "0.61"]].flatMap((row, at) => row.map((cell, column) => run(cell, 80 + column * 120, 262 + at * 12, 8)));
    const read = readLayout([page(1, [...set(prose(113, 8), 60, 100, 460).runs, run("Table 1. How the models compare.", 60, 245, 8, "bold"), ...cells, ...hat, { ...first, text: `butions. ${first.text}` }, ...text.slice(1)])]);
    const all = read[0]!.blocks;
    expect(kinds(read)).toContain("table");
    expect(all.map(({ text: said }) => said).join(" ")).toContain("The factor of scale is R and it compares the spread of distributions. ");
    expect(all.find(({ kind }) => kind === "table")!.box.height).toBeLessThan(60);
  });

  test("keeps the lines of a program apart, set in as they are printed, and goes on with the text after it", () => {
    const code = (text: string, row: number, depth = 0): TextRun => ({ ...run(text, 70 + depth * 4 * 4.8, 224 + row * 10, 8, "code"), width: text.length * 4.8 });
    const read = readLayout([page(1, [...set(prose(120, 8), 60, 80, 460).runs, code("choose a card", 0), code("if the answer is right:", 1), code("wait longer", 2, 1), code("ask again", 3), ...set(prose(121, 6), 60, 280, 460).runs])]);
    expect(kinds(read)).toEqual(["paragraph", "listing", "paragraph"]);
    expect(read[0]!.blocks[1]!.text).toBe("choose a card\nif the answer is right:\n    wait longer\nask again");
  });

  test("a sentence that names a file in small typewriter letters stays one sentence", () => {
    const line = (y: number, parts: Array<[string, boolean]>) => { let x = 60; return parts.map(([text, code]) => { const one = { ...run(text, x, y, code ? 8 : 10, code ? "code" : "serif") }; x += one.width; return one; }); };
    const read = readLayout([page(1, [...set(prose(122, 20), 60, 80, 460).runs, ...set("The answers are kept as they were given and the shorter list of sixteen is", 60, 640, 460).runs,
      ...line(652, [["results/final/sixteen-answers.json", true], [" and the rules stay in ", false], ["docs/study/rules-as-used.json.", true]]), ...set(prose(123, 3), 60, 664, 460).runs])]);
    expect(read[0]!.blocks.map(({ text }) => text).join("|")).toContain("of sixteen is results/final/sixteen-answers.json and the rules stay in docs/study/rules-as-used.json.");
    expect(kinds(read)).not.toContain("note");
  });

  test("a title of a table that goes on in the middle of the next line is read to its end", () => {
    const cells = [["Model", "Size", "Fit"], ["Final", "23", "0.67"], ["Basic", "8", "0.61"]].flatMap((row, at) => row.map((cell, column) => run(cell, 80 + column * 120, 330 + at * 12, 8)));
    const title = "Table 1: The rules answer for faults that were found and were never meant to make any safe-";
    const read = readLayout([page(1, [run(title, 70, 300), run("guards into claims.", 200, 312), ...cells, ...set(prose(124, 14), 60, 400, 230).runs, ...set(prose(125, 14), 320, 400, 230).runs])]);
    expect(read[0]!.blocks.find(({ kind }) => kind === "caption")?.text).toBe(title.replace(/-$/, "guards into claims."));
    expect(kinds(read)).toContain("table");
  });

  test("letters from the mathematical alphabets are read as the plain letters they are", () => {
    const read = readLayout([page(1, set(`The chance \u{1d445} of recall falls with the delay \u{1d461}. ${prose(126, 6)}`, 60, 80, 460).runs)]);
    expect(read[0]!.blocks[0]!.text).toStartWith("The chance R of recall falls with the delay t. ");
  });

  test("the addresses of many authors belong to them, however long they are", () => {
    const places = Array.from({ length: 9 }, (_, at) => `${at + 1} Department of Memory, University of ${["Hull", "Oslo", "Bonn"][at % 3]}, ${["Britain", "Norway", "Germany"][at % 3]}`).join(", ");
    const read = readLayout([page(1, [run("How we forget what we learn", 60, 80, 20, "bold"), run("Ann Lee, Bo Berg and Cy Diaz", 60, 110), ...set(places, 60, 130, 460, { size: 8 }).runs, run("Abstract", 60, 220, 12, "bold"), ...set(prose(127, 12), 60, 240, 460).runs])]);
    expect(kinds(read)).toEqual(["title", "byline", "byline", "heading1", "paragraph"]);
  });

  test("gives every footnote a block of its own", () => {
    const read = readLayout([page(1, [...set(prose(97, 12), 60, 100, 460).runs, run("1", 60, 685, 5), run("Mostly papers and pages.", 63, 688, 8), run("2", 60, 695, 5), run("Not every one of them.", 63, 698, 8)])]);
    expect(read[0]!.blocks.filter(({ kind }) => kind === "note").map(({ text }) => text)).toEqual(["1Mostly papers and pages.", "2Not every one of them."]);
  });

  describe("formulas", () => {
    const before = "The evidence is measured by a ratio of two chances that is written like this:";
    const around = (runs: TextRun[]) => readLayout([page(1, [...set(prose(60, 8), 60, 80, 460).runs, ...set(before, 60, 200, 460).runs, ...runs, ...set(prose(61, 8), 60, 300, 460).runs])])[0]!.blocks;

    test("a displayed one is one picture, with the words under its braces and room for what is drawn around it", () => {
      const blocks = around([
        run("a = b + c", 200, 230), run("| {z } |{z}", 230, 238), run("Overall part", 215, 248, 7), run("Part of one person", 275, 248, 7), run("(2)", 500, 230),
      ]);
      const formulas = blocks.filter((block) => block.kind === "equation");
      expect(formulas).toHaveLength(1);
      expect(formulas[0]!.text).toContain("Part of one person");
      const { x, y, width, height } = formulas[0]!.box;
      const [last, next] = [blocks[blocks.indexOf(formulas[0]!) - 1]!, blocks[blocks.indexOf(formulas[0]!) + 1]!];
      expect(x).toBeLessThan(60);
      expect(x + width).toBeGreaterThan(520);
      expect(y).toBeGreaterThanOrEqual(last.box.y + last.box.height);
      expect(y + height).toBeLessThan(next.box.y);
      expect(y + height).toBeGreaterThan(250);
    });

    test("a fraction inside a paragraph is pointed out, with the place of its line and of no other", () => {
      const lines = ["We solve this for the half-life of every word that a learner has met, which gives us", "and use that in the rest of the paper, where the same letters always mean the same thing."];
      const [block] = readLayout([page(1, [
        run(lines[0]!, 60, 100), run("the value h =", 60, 112), run("days", 131, 107.5, 7), { ...run("2 weeks", 131, 116, 7), width: 14 }, run("for each of them,", 152, 112), run(lines[1]!, 60, 124),
      ])])[0]!.blocks;
      expect(block!.formulas).toHaveLength(1);
      const [{ y, height }] = block!.formulas!;
      expect(y).toBeGreaterThan(101);
      expect(y).toBeLessThan(104);
      expect(y + height).toBeLessThan(118);
      expect(y + height).toBeGreaterThan(115);
    });

    test("an index and a power on one letter, and a plain paragraph, need no picture", () => {
      const read = readLayout([page(1, [run("We write x", 60, 100), { ...run("2", 110, 96, 6), width: 3 }, { ...run("i", 110, 102, 6), width: 3 }, run("for the square of each of these many numbers.", 116, 100), ...set(prose(62, 4), 60, 130, 460).runs])]);
      expect(read[0]!.blocks.filter((block) => block.formulas)).toEqual([]);
    });

    /** A line of text with something in its middle, between two others. */
    const within = (parts: TextRun[], right: number) => {
      const lines = ["We solve this for the half-life of every word that a learner has met, which gives us", "and use that in the rest of the paper, where the same letters always mean the same thing."];
      return readLayout([page(1, [run(lines[0]!, 60, 100), run("the scale of it is", 60, 112), ...parts, run("for each of them,", right, 112), run(lines[1]!, 60, 124)])])[0]!.blocks[0]!;
    };
    const small = (text: string, x: number, y: number, width: number) => ({ ...run(text, x, y, 7), width });

    test("a small fraction over one line is read with a stroke, and the sign of its root stands before what it covers", () => {
      const block = within([small("1", 160.5, 108.1, 4), small("√", 155, 110.8, 6.5), small("d", 161.5, 116.2, 4.1), { ...run("k", 165.6, 117.3, 5), width: 3.8 }], 173);
      expect(block.text).toContain("the scale of it is 1/√dk for each of them");
      expect(block.formulas).toBeUndefined();
    });

    test("a root hangs from its top, far above the line it is in", () => {
      const block = within([{ ...run("√", 155, 104, 10), width: 8 }, run("d", 163, 112), { ...run("k", 168, 113.5, 7), width: 3 }, run(",", 171, 112)], 178);
      expect(block.text).toContain("the scale of it is √dk, for each of them");
      expect(block.formulas).toBeUndefined();
    });

    test("a sum hangs from its top too, and stays in its line, also under a root", () => {
      const sum = (x: number) => [{ ...run("∑", x, 104.5), width: 9 }, small("n", x + 9, 107.5, 4), small("i=1", x + 9, 115, 9), run("x", x + 18, 112), small("i", x + 23, 113.5, 2)];
      for (const [parts, right, text] of [[sum(155), 184, "∑ni=1xi"], [[{ ...run("√", 155, 101, 10), width: 10 }, ...sum(165)], 194, "√∑ni=1xi"]] as const) {
        const block = within([...parts], right);
        expect(block.text).toContain(`the scale of it is ${text} for each of them`);
        expect(block.formulas).toHaveLength(1);
        // The picture is of its own line, not of the one above, where the sign begins.
        expect(block.formulas![0]!.y + block.formulas![0]!.height).toBeGreaterThan(114);
      }
    });

    test("what stands under the upper part of a fraction is in the same line, however low", () => {
      const block = within([small("e", 155, 107.7, 4), { ...run("a", 159, 104.9, 5), width: 3 }, small("∑", 150, 112.6, 7), { ...run("j", 157, 120.5, 5), width: 2 }, small("e", 160, 118, 4), { ...run("b", 164, 114, 5), width: 3 }], 172);
      expect(block.kind).toBe("paragraph");
      expect(block.text).toMatch(/^We solve .* the scale of it is .* for each of them, and use that .* same thing\.$/);
      expect(block.formulas).toHaveLength(1);
    });

    test("one that the letters do not settle is shown as it is printed", () => {
      // Where the root ends cannot be told from the letters.
      const block = within([{ ...run("√", 155, 104, 10), width: 8 }, run("d", 163, 112), run("k + 1", 168, 112)], 196);
      expect(block.text).toContain("the scale of it is √dk + 1 for each of them");
      expect(block.formulas).toHaveLength(1);
    });

    test("brackets and bars as tall as a fraction, which are drawn in pieces, do not break a displayed one apart", () => {
      const bar = (x: number) => [218, 224, 230, 236, 242].map((y) => run("∥", x, y));
      const blocks = around([...bar(150), ...bar(330), run("1", 160, 224), run("L", 100, 230), run("= E", 110, 230), run("2s", 158, 237), run("(x − √a) − b(x, t)", 175, 230), run("(9)", 500, 230)]);
      expect(blocks.filter((block) => block.kind === "equation")).toHaveLength(1);
      expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "paragraph", "equation", "paragraph"]);
    });

    test("a paragraph that ends in a formula keeps it", () => {
      const blocks = around([...set("The test shows extreme evidence for the first of these two, as measured by its Bayes factor,", 60, 230, 460).runs, run("BF", 60, 242), run("one side", 70, 243.5, 7), run("= 1.76 × 10", 100, 242), run("17", 155, 238, 7)]);
      expect(blocks.some((block) => block.kind === "equation")).toBe(false);
      expect(blocks.some((block) => block.kind === "paragraph" && /its Bayes factor, BF ?one side = 1\.76 × 10 ?17$/.test(block.text))).toBe(true);
    });
  });

  test("methods in small type are text, and a note at the foot of a page is not", () => {
    const small = prose(95, 5);
    const pages = [
      page(1, [run("Results", 60, 80, 12, "bold"), ...set(prose(94, 12), 60, 100, 460).runs, ...set("1 Sent to all who asked for a copy of the lists that were used in this study.", 60, 700, 460, { size: 7 }).runs]),
      page(2, [run("Methods", 60, 80, 12, "bold"), ...set(small, 60, 100, 460, { size: 8 }).runs]),
    ];
    const read = readLayout(pages);
    expect(read[0]!.blocks.at(-1)).toMatchObject({ kind: "note", text: expect.stringContaining("Sent to all") });
    expect(read[1]!.blocks).toMatchObject([{ kind: "heading" }, { kind: "paragraph", text: small }]);
  });

  test("a footnote with its sign is a note, whatever it holds", () => {
    const note = [run("3", 60, 697, 5), run("Let q and k have mean 0. Then q · k =", 64, 700, 8), run("q", 220, 700, 8), { ...run("i", 224, 702, 5), width: 2 }, run("k", 226, 700, 8), { ...run("i", 230, 702, 5), width: 2 }, run("has mean 0.", 236, 700, 8)];
    for (const [heading, size] of [["Results", 10], ["Methods", 8]] as const) {
      const read = readLayout([page(1, [run("Introduction", 60, 60, 12, "bold"), ...set(prose(190, 30), 60, 80, 460).runs]), page(2, [run(heading, 60, 80, 12, "bold"), ...set(prose(191, 12), 60, 100, 460, { size }).runs, ...note])]);
      expect(read[1]!.blocks.at(-1)).toMatchObject({ kind: "note", text: "3 Let q and k have mean 0. Then q · k = qiki has mean 0." });
      expect(kinds(read.slice(1))).toEqual(["heading1", "paragraph", "note"]);
    }
  });

  describe("headings", () => {
    const bold = (text: string, x: number, y: number, size = 12) => run(text, x, y, size, "bold");
    /** The headings below two plain sections, with their levels. Each part is drawn under the one before. */
    const shown = (...parts: Array<(y: number) => TextRun[]>) => {
      const text = (seed: number) => (y: number) => set(prose(seed, 4), 60, y, 460).runs;
      const runs: TextRun[] = [run("A paper about memory", 60, 50, 18, "bold")];
      for (const part of [(y: number) => [bold("1 Introduction", 60, y)], text(200), (y: number) => [bold("2 Method", 60, y)], text(201), ...parts.flatMap((part, at) => [part, text(202 + at)])]) runs.push(...part(Math.max(...runs.map((one) => one.y)) + 24));
      return readLayout([page(1, runs)])[0]!.blocks.filter((block) => block.kind === "heading").slice(2).map((block) => `${block.level} ${block.text}`);
    };

    test("a number may stand far from its name", () => {
      expect(shown((y) => [bold("3", 60, y), bold("Results", 90, y)])).toEqual(["1 3 Results"]);
    });

    test("a part right under its section has a line and a level of its own", () => {
      expect(shown((y) => [bold("7 Extensions", 60, y), bold("7.1 AdaMax", 60, y + 14, 10)])).toEqual(["1 7 Extensions", "2 7.1 AdaMax"]);
    });

    test("a name with a version or a formula in it is a name behind its number", () => {
      expect(shown((y) => [bold("4.2 SQuAD v1.1", 60, y, 10)], (y) => [bold("5 H → γγ channel", 60, y)])).toEqual(["2 4.2 SQuAD v1.1", "1 5 H → γγ channel"]);
    });

    test("something quoted, and the name under it, are none", () => {
      expect(shown((y) => [bold("Robinson cried out. Nobody came to the shore. Then it rained.", 60, y, 10)], (y) => [run("Ada Example", 465, y, 10, "italic")])).toEqual([]);
    });
  });

  describe("a printed list of contents", () => {
    const entry = (text: string, on: number, y: number, dots = true) => [run(text, 60, y, 10, "bold"), ...(dots ? [run(" . . . . . . . . . . . . . . . .", 200, y)] : []), run(String(on), 510, y)];
    const names = ["1 Introduction", "2 Approach", "2.1 Model", "2.2 Data", "3 Results", "4 Limits", "5 Impact", "6 Conclusion"];
    const later = ["A Details", "B Training", "C Tests", "D Compute", "E Quality", "F Samples"];
    const text = names.filter((name) => /^\d /.test(name)).flatMap((name, at) => page(at + 4, [run(name, 60, 60, 12, "bold"), ...set(prose(210 + at, 9), 60, 80, 460).runs]));
    const read = readLayout([
      page(1, [run("A long paper about memory", 60, 60, 18, "bold"), run("Abstract", 60, 100, 12, "bold"), ...set(prose(208, 9), 60, 120, 460).runs]),
      page(2, [run("Contents", 60, 60, 12, "bold"), ...names.flatMap((name, at) => entry(name, at + 4, 90 + at * 16, at % 3 > 0))]),
      page(3, later.flatMap((name, at) => entry(name, at + 40, 60 + at * 16))),
      ...text,
    ]);

    test("is a picture, also where it goes on on the next page", () => {
      expect(kinds(read.slice(1, 3))).toEqual(["heading1", "figure", "figure"]);
      const { box } = read[1]!.blocks[1]!;
      expect([box.x, box.x + box.width]).toEqual([60, 520]);
    });

    test("is no part of the paper, and does not name the others twice", () => {
      expect(readSections(read).map(({ title, page: on }) => `${title} ${on}`)).toEqual(["Abstract 1", "Introduction 4", "Approach 5", "Results 6", "Limits 7", "Impact 8", "Conclusion 9"]);
    });

    test("does not take the text that stands under it", () => {
      const both = readLayout([page(1, [run("Contents", 60, 60, 12, "bold"), ...names.flatMap((name, at) => entry(name, at + 1, 90 + at * 16)), run("1 Introduction", 60, 260, 12, "bold"), ...set(prose(220, 9), 60, 280, 460).runs]), page(2, [run("2 Approach", 60, 60, 12, "bold"), ...set(prose(221, 9), 60, 80, 460).runs])]);
      expect(kinds(both.slice(0, 1))).toEqual(["heading1", "figure", "heading1", "paragraph"]);
    });
  });

  test("a large first letter keeps the words apart where the lines beside and under it end", () => {
    const beside = ["ublished findings are", "sometimes refuted by later", "evidence, with some confusion"].map((line, at) => ({ ...run(line, 70, 117.4 + at * 11, 9), width: 125 }));
    const under = ["and disappointment. Refutation and", "controversy is seen across the range of", "research designs, from early trials to"].map((line, at) => ({ ...run(line, 45, 150.4 + at * 11, 9), width: 150 }));
    const [block] = readLayout([page(1, [{ ...run("P", 45, 139.4, 42.3), width: 24.6 }, ...beside, ...under, run("the most modern research.", 45, 183.4, 9), ...set(prose(230, 9), 45, 260, 150, { size: 9 }).runs])])[0]!.blocks;
    expect(block!.text).toContain("Refutation and controversy is seen");
  });

  test("a word that only begins like two is put together again", () => {
    const line = (text: string, y: number) => ({ ...run(text, 60, y), width: 460 });
    const [block] = readLayout([page(1, [line("The rule for how much of it a person keeps after so many days is a multi-", 100), line("plicative one, and we have tried it on one person after another in a single-", 112), line("subject study, where each subject is asked the same things again and again until", 124), run("the end.", 60, 136)])])[0]!.blocks;
    expect(block!.text).toContain("is a multiplicative one, and");
    expect(block!.text).toContain("in a single-subject study");
  });

  test("uses the file's own table of contents for the level of a heading", () => {
    const bookmarks: Bookmark[] = [{ title: "A paper", page: 1, depth: 1 }, { title: "1 Introduction", page: 1, depth: 2 }, { title: "2 Method", page: 1, depth: 3 }, { title: "3 Results", page: 2, depth: 2 }];
    const levels = readLayout(pages, bookmarks).flatMap((entry) => entry.blocks).filter((block) => block.kind === "heading").map((block) => [block.text, block.level]);
    expect(levels).toContainEqual(["1 Introduction", 1]);
    expect(levels).toContainEqual(["2 Method", 2]);
  });

  test("a scan has pages and no words", () => {
    expect(readLayout([page(1, []), page(2, [])])).toEqual([{ number: 1, width: WIDTH, height: HEIGHT, blocks: [] }, { number: 2, width: WIDTH, height: HEIGHT, blocks: [] }]);
  });

  test("keeps every word of plain text, in order, in one column or two", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 400 }), { minLength: 4, maxLength: 9 }), fc.boolean(), (seeds, two) => {
      const paragraphs = seeds.map((seed) => prose(seed, 4));
      const runs: TextRun[] = [];
      let y = 90;
      let x = 60;
      const width = two ? 230 : 480;
      for (const paragraph of paragraphs) {
        const block = set(paragraph, x, y, width, { indent: 12 });
        if (block.next > 740 && two && x === 60) { x = 320; y = 90; }
        const placed = set(paragraph, x, y, width, { indent: 12 });
        if (placed.next > 760) break;
        runs.push(...placed.runs);
        y = placed.next + 2;
      }
      const words = readLayout([page(1, runs)]).flatMap((entry) => entry.blocks).map((block) => block.text).join(" ");
      const wanted = paragraphs.join(" ");
      expect(wanted.startsWith(words.slice(0, words.length - 1))).toBe(true);
      expect(words.length).toBeGreaterThan(200);
    }), { numRuns: 60 });
  });

  test("whatever a file holds, it answers", () => {
    const anyRun = fc.record({ text: fc.string({ maxLength: 60 }), x: fc.double({ min: -50, max: 900, noNaN: true }), y: fc.double({ min: -50, max: 900, noNaN: true }), width: fc.double({ min: 0, max: 700, noNaN: true }), size: fc.double({ min: 0, max: 60, noNaN: true }), font: fc.constantFrom("a", "b") });
    fc.assert(fc.property(fc.array(fc.array(anyRun, { maxLength: 60 }), { minLength: 1, maxLength: 3 }), (sheets) => {
      const read = readLayout(sheets.map((runs, at) => page(at + 1, runs)));
      expect(read).toHaveLength(sheets.length);
      expect(readSections(read).length).toBeGreaterThan(0);
      expect(() => structureQuestions("key", read, readSections(read))).not.toThrow();
    }));
  });
});

describe("Chinese and Japanese, which put no space between two words", () => {
  const said = ["人は問いを立てることで深く学ぶ。", "答えを先に見ると、記憶に残りにくい。", "間をあけて思い出すと、長く覚えていられることが、多くの実験で示されている。", "本研究では、学習者が自分の言葉で説明する時間を設けた。", "その結果、二週間後の成績は対照群より高かった。", "図 1 に手順を示す。"];
  const wide = (text: string, x: number, y: number, size = 10, font = "mincho"): TextRun => ({ text, x, y, width: text.length * size, size, font });
  const text = (seed: number, count: number) => Array.from({ length: count }, (_, at) => said[(at * 5 + seed) % said.length]!).join("");
  /** One part of the paper in a column: its name, and its text in lines of 23 letters. */
  const part = (name: string, body: string, x: number, y: number) => [wide(name, x, y, 12, "gothic"), ...Array.from({ length: Math.ceil(body.length / 23) }, (_, at) => wide(body.slice(at * 23, (at + 1) * 23), x, y + 18 + at * 14))];
  const read = readLayout([
    page(1, [wide("思い出すことが学びを深める理由", 150, 90, 18, "gothic"), wide("山田 花子", 200, 120, 11), wide("佐藤 太郎", 330, 120, 11),
      ...part("要旨", text(1, 8), 60, 160), ...part("1 はじめに", text(2, 10), 60, 330), ...part("2 方法", text(3, 16), 320, 160)]),
    page(2, [...part("3 結果", text(4, 14), 60, 70), wide("手順", 380, 90, 8), wide("復習", 440, 110, 8), wide("図 1 思い出す練習の手順", 360, 160, 9), ...part("4 結論", text(5, 9), 320, 300), ...part("参考文献", "[1] 山田花子、佐藤太郎、学びと記憶、教育研究、2019。", 320, 480)]),
  ]);
  const blocks = read.flatMap((entry) => entry.blocks);

  test("the lines of a paragraph are put together as they are, one column after the other", () => {
    expect(blocks.filter(({ kind }) => kind === "paragraph").map((block) => block.text)).toEqual([text(1, 8), text(2, 10), text(3, 16), text(4, 14), text(5, 9)]);
    expect(blocks.find(({ kind }) => kind === "title")?.text).toBe("思い出すことが学びを深める理由");
  });

  test("its parts have the names that are printed over them, and as many words as it takes that long to read", () => {
    const sections = readSections(read);
    expect(sections.map(({ number = "", title, back = false }) => [number, title, back])).toEqual([["", "要旨", false], ["1", "はじめに", false], ["2", "方法", false], ["3", "結果", false], ["4", "結論", false], ["", "参考文献", true]]);
    expect(countWords(read, sections)).toBeGreaterThan(400);
    expect(sentencesOf(text(1, 8))).toHaveLength(8);
  });

  test("a figure is a picture with the words under it, and the text leads there", () => {
    expect(readFigures(read)).toMatchObject([{ label: "Figure 1", page: 2, caption: "思い出す練習の手順" }]);
    expect(blocks.filter(({ kind }) => kind === "figure").map(({ label }) => label)).toEqual(["Figure 1"]);
    expect(mentionReader(read)("結果は図 1 に示す。").map(({ start, end, page: at }) => [start, end, at])).toEqual([[3, 6, 2]]);
  });
});

describe("pictures", () => {
  const cells = (rows: readonly (readonly string[])[], x: number, y: number) => rows.flatMap((row, at) => row.map((cell, column) => run(cell, x + column * 90, y + at * 12, 9)));
  const boxOf = (pages: PaperPage[], label: string) => pages.flatMap((entry) => entry.blocks).find((block) => block.label === label && block.kind !== "caption")!.box;

  test("a table keeps to the side of its caption where the paper sets them all", () => {
    // Two tables, each above its caption. The second stands closer to the caption of the first.
    const one = cells([["group", "right", "wrong"], ["early", "12", "8"]], 100, 100);
    const two = cells([["age", "young", "old"], ["share", "31", "27"], ["odds", "4", "5"]], 100, 170);
    const pages = [
      page(1, [...one, ...set("Table 1. Answers by group.", 60, 136, 460, { size: 9 }).runs, ...two, ...set("Table 2. Answers by age.", 60, 218, 460, { size: 9 }).runs, ...set(prose(70, 8), 60, 250, 460).runs]),
      page(2, [...set(prose(71, 6), 60, 80, 460).runs, ...cells([["day", "one", "two"], ["share", "3", "2"]], 100, 170), ...set("Table 3. Answers by day.", 60, 206, 460, { size: 9 }).runs, ...set(prose(72, 6), 60, 240, 460).runs]),
    ];
    const read = readLayout(pages);
    expect(boxOf(read, "Table 1").y).toBeLessThan(100);
    expect(boxOf(read, "Table 2").y).toBeGreaterThan(136);
    expect(boxOf(read, "Table 2").y + boxOf(read, "Table 2").height).toBeLessThan(218);
    expect(read.flatMap((entry) => entry.blocks).filter((block) => block.kind === "paragraph").map((block) => block.text)).toEqual([prose(70, 8), prose(71, 6), prose(72, 6)]);
  });

  test("a table over two of three columns is shown whole, and the text of the third goes on beside it", () => {
    const [left, middle, right] = [45, 219, 393];
    const table = (number: number, y: number) => [run(`Table ${number}. Answers of the learners by group and by day of test`, left, y, 9), ...cells([["group", "first day", "last day"], ["early", "12", "8"], ["late", "6", "14"]], left, y + 14).map((cell, at) => ({ ...cell, x: left + (at % 3) * 124 }))];
    const read = readLayout([
      page(1, [left, middle, right].flatMap((x, at) => set(prose(170 + at, 14), x, 60, 156).runs)),
      page(2, [...table(1, 60), ...set(prose(173, 8), left, 130, 156).runs, ...set(prose(174, 8), middle, 130, 156).runs, ...set(prose(175, 12), right, 60, 156).runs]),
    ]);
    const box = boxOf(read, "Table 1");
    expect(box.x + box.width).toBeGreaterThan(left + 2 * 124 + "last day".length * 4.5);
    expect(box.x + box.width).toBeLessThan(right);
    expect(read[1]!.blocks.map(({ kind }) => kind)).toEqual(["caption", "table", "paragraph", "paragraph", "paragraph"]);
  });

  test("the points of a list and a sentence that ends with the number of its source are no headings, in whatever type", () => {
    const lines = ["1990: A meeting", "• The first plan was slow to start", "• The second paid for itself.10", "Its people wanted better tests of memory.6"];
    const read = readLayout([page(1, [...set(prose(180, 10), 60, 60, 460).runs, ...lines.map((line, at) => { const one = run(line, 60, 480 + at * 24, 10, "bold"); return { ...one, width: one.width * (0.9 + at * 0.04) }; })])]);
    expect(kinds(read).slice(-4)).toEqual(["heading2", "item", "item", "paragraph"]);
  });

  test("a heading that the file's contents list names is never part of a table", () => {
    const pages = [page(1, [...set("Table 1. Answers by group.", 60, 80, 460, { size: 9 }).runs, ...cells([["group", "right", "wrong"], ["early", "12", "8"]], 100, 104), run("Appendix", 200, 150, 10, "bold"), run("K.", 246, 150), run("Training", 262, 150, 10, "bold"), ...set(prose(73, 8), 60, 170, 460).runs])];
    const read = readLayout(pages, [{ title: "Introduction", page: 1, depth: 1 }, { title: "Appendix K. Training", page: 1, depth: 1 }]);
    expect(read[0]!.blocks.map((block) => block.kind)).toEqual(["caption", "table", "heading", "paragraph"]);
  });

  test("a figure that runs into a wide outer margin is shown whole", () => {
    const column = (seed: number, x: number, y: number, sentences: number) => set(prose(seed, sentences), x, y, 190).runs;
    const drawn = [run("100", 270, 110, 7, "sans"), run("European region", 500, 120, 7, "sans"), run("0", 270, 200, 7, "sans"), run("50 years", 520, 215, 7, "sans")];
    const pages = [
      page(1, [...column(60, 60, 100, 16), ...column(61, 270, 100, 16)]),
      page(2, [...column(62, 60, 100, 16), ...drawn, ...set("Figure 1: Survival by age and region, with every region of the world in it.", 270, 240, 290, { size: 8 }).runs, ...column(63, 270, 280, 10)]),
    ];
    const box = boxOf(readLayout(pages), "Figure 1");
    expect(box.x + box.width).toBeGreaterThan(520 + "50 years".length * 3.5);
    // What the journal prints above the text is no part of it.
    expect(box.y).toBeGreaterThan(75);
  });

  /** Lines of one paragraph that keep to `narrow` for a while and are as wide as the column before and after. */
  const around = (x: number, y: number, narrow: { x: number; width: number }) => {
    const top = set(prose(64, 4), x, y, 400);
    const beside = set(prose(65, 7), narrow.x, top.next, narrow.width);
    const below = set(prose(66, 5), x, beside.next, 400);
    return { runs: [...top.runs, ...beside.runs, ...below.runs], from: top.next, to: beside.next };
  };

  test.each([["right", { x: 60, width: 220 }, 300], ["left", { x: 250, width: 210 }, 60]] as const)("text that goes round a figure on its %s is read as one text, and the figure is shown", (_, narrow, side) => {
    const { runs, from, to } = around(60, 100, narrow);
    const caption = set("Figure 1. What two groups kept after an hour of rest.", side, from + 70, 160, { size: 8 }).runs;
    const drawn = [run("rested", side + 10, from + 20, 7, "sans"), run("read", side + 90, from + 40, 7, "sans")];
    // On paper the two stand level, so a file may give them line by line.
    const mixed = [...runs, ...drawn, ...caption].sort((a, b) => a.y - b.y || a.x - b.x);
    const { blocks } = readLayout([page(1, mixed), page(2, set(prose(67, 20), 60, 100, 400).runs)])[0]!;
    expect(blocks.filter((block) => block.kind === "paragraph").map((block) => block.text)).toEqual([prose(64, 4), prose(65, 7), prose(66, 5)]);
    expect(blocks.find((block) => block.kind === "caption")!.text).toBe("Figure 1. What two groups kept after an hour of rest.");
    const { box } = blocks.find((block) => block.kind === "figure")!;
    expect(box.x + box.width > narrow.x + 6 && box.x < narrow.x + narrow.width - 6).toBe(false);
    expect(box.y).toBeGreaterThan(from - 20);
    expect(box.y + box.height).toBeLessThan(to);
  });

  test("a box at the foot of both columns comes after the text above it, not in the middle", () => {
    const [left, right] = [60, 320];
    const small = (seed: number, x: number) => set(prose(seed, 4), x, 520, 230, { size: 8 }).runs;
    const text = (seed: number, x: number) => set(prose(seed, 8), x, 80, 230).runs;
    const runs = [...text(73, left), run("How to rest", left, 500, 8, "bold"), ...small(74, left), ...text(75, right), ...small(76, right)];
    const { blocks } = readLayout([page(1, runs), page(2, [...text(77, left), ...text(78, right)])])[0]!;
    const order = [prose(73, 8), "How to rest", prose(74, 4), prose(76, 4)].map((words) => blocks.findIndex((block) => block.text.includes(words)));
    const second = blocks.findIndex((block) => block.text.includes(prose(75, 8)));
    expect(order.every((at) => at >= 0) && second >= 0).toBe(true);
    expect(second).toBe(order[0]! + 1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe("the parts of a paper", () => {
  const { pages } = paper();
  const read = readLayout(pages);
  const sections = readSections(read);

  test("are its main sections, with references set apart", () => {
    expect(sections.map(({ title, number, page: on, back }) => [title, number, on, back])).toEqual([
      ["Abstract", undefined, 1, undefined], ["Introduction", "1", 1, undefined], ["Method", "2", 1, undefined], ["Results", "3", 2, undefined], ["References", undefined, 2, true],
    ]);
    expect(readFigures(read)).toMatchObject([{ label: "Figure 1", page: 2 }, { label: "Table 1", page: 2, caption: "Answers by group." }]);
    expect(countWords(read, sections)).toBeGreaterThan(500);
  });

  test("hold each block once", () => {
    const held = sections.flatMap((_, index) => sectionBlocks(read, sections, index));
    const from = read[0]!.blocks.slice(sections[0]!.block).length + read[1]!.blocks.length + read[2]!.blocks.length;
    expect(held).toHaveLength(from);
    for (const [index] of sections.entries()) for (const { page: on, at } of sectionBlocks(read, sections, index)) expect(sectionAt(sections, on, at)).toBe(index);
  });

  test("begin with the abstract, also when a page of names comes before it and its heading is small", () => {
    const names = page(1, [run("How long do people remember what they read", 100, 90, 18, "bold"), run("Ada Example and Ben Sample", 200, 115, 11)]);
    const small = page(2, [...set("ABSTRACT", 280, 80, 100, { font: "small capitals" }).runs, ...set(prose(41), 60, 100, 400).runs, ...set("1 Introduction", 60, 250, 400, { font: "bold", size: 13 }).runs, ...set(prose(42), 60, 270, 400).runs,
      ...set("2 Method", 60, 400, 400, { font: "bold", size: 13 }).runs, ...set(prose(43), 60, 420, 400).runs]);
    expect(readSections(readLayout([names, small])).map(({ title, page: on }) => [title, on])).toEqual([["Abstract", 2], ["Introduction", 2], ["Method", 2]]);
  });

  test("are its pages when it has no headings", () => {
    const plain = readLayout([page(1, set(prose(3), 60, 100, 400).runs), page(2, set(prose(4), 60, 100, 400).runs)]);
    expect(readSections(plain).map((section) => section.title)).toEqual(["Page 1", "Page 2"]);
  });

  test.each([
    ["II. RESULTS AND DISCUSSION", { number: "II", title: "Results and discussion" }],
    ["3.2 Training details", { number: "3.2", title: "Training details" }],
    ["A New Approach", { number: "A", title: "New Approach" }],
    ["A new approach", { title: "A new approach" }],
    ["THE DNA OF A PAPER", { title: "The DNA of a paper" }],
    ["Rule 1: Pick your goal", { title: "Rule 1: Pick your goal" }],
    ["Discussion.", { title: "Discussion" }],
  ])("a heading %p reads as %p", (text, expected) => { expect(readHeading(text, new Set(["DNA"]))).toEqual(expected); });
});

describe("passages", () => {
  test("are found whatever the hyphens, spaces and ligatures", () => {
    const text = "Results were ﬁne: long-term reten tion (n = 12) held. Then it fell.";
    const span = findQuote(text, "Results were fine: longterm retention (n=12) held.")!;
    expect(text.slice(span.start, span.end)).toBe("Results were ﬁne: long-term reten tion (n = 12) held.");
    expect(findQuote(text, "Results were poor")).toBeUndefined();
    expect(findQuote(text, " … ")).toBeUndefined();
  });

  test("a quote cut from anywhere leads back to where it was cut", () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 500 }), fc.nat(200), fc.integer({ min: 30, max: 80 }), (seed, from, length) => {
      const text = prose(seed, 6);
      const quote = text.slice(from, from + length);
      const span = findQuote(text, quote)!;
      const plain = (part: string) => part.toLowerCase().replace(/[^a-z]/g, "");
      expect(plain(text.slice(span.start, span.end))).toBe(plain(quote));
    }));
  });

  test("are looked for only on the page they name", () => {
    const { pages, text } = paper();
    const read = readLayout(pages);
    const quote = sentencesOf(text[4]!)[1]!;
    expect(locatePassage(read, { page: 1, quote })).toMatchObject({ page: 1, text: quote });
    expect(locatePassage(read, { page: 2, quote })).toBeUndefined();
    expect(locatePassage(read, { page: 9, quote })).toBeUndefined();
  });

  test("sentences do not end at an abbreviation or a number", () => {
    expect(sentencesOf("As Smith et al. (2001) showed in Fig. 2, it fell by 0.5 points. J. Doe disagreed.3 Why? Nobody knows.")).toEqual([
      "As Smith et al. (2001) showed in Fig. 2, it fell by 0.5 points.", "J. Doe disagreed.3", "Why?", "Nobody knows.",
    ]);
  });
});

describe("questions from structure", () => {
  const { pages } = paper();
  const read = readLayout(pages);
  const sections = readSections(read);
  const questions = structureQuestions("doi:10.1/x", read, sections);

  test("always cite passages that are on the page they name, and never change for the same paper", () => {
    expect(questions.map((question) => question.kind)).toEqual(["place", "place", "place", "order"]);
    for (const question of questions) for (const passage of question.passages) expect(locatePassage(read, passage)).toBeDefined();
    expect(structureQuestions("doi:10.1/x", read, sections)).toEqual(questions);
  });

  test("the right choice is a sentence of the section asked about, and the others are not", () => {
    for (const { question, section } of questions.filter((entry) => entry.kind === "place")) {
      const text = sectionBlocks(read, sections, section!).map(({ block }) => block.text).join(" ");
      for (const choice of question.choices!) expect(text.includes(choice.label)).toBe(choice.id === question.correctAnswer);
    }
  });
});

test("kinds of block stay the ones the reader knows how to show", () => {
  expect(new Set(kinds(readLayout(paper().pages)))).toEqual(new Set(["title", "byline", "heading1", "paragraph", "figure", "caption", "table", "reference"]));
});
