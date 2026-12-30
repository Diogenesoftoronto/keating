import { describe, expect, test } from "bun:test";
import { readText, type PdfTextSource } from "../shared/papers/index.js";

const [WIDTH, HEIGHT] = [600, 800];
type Item = { str: string; transform: number[]; width: number; fontName: string };
type Sheet = { items: Item[]; rotate?: number };
type Entry = Awaited<ReturnType<PdfTextSource["getOutline"]>> extends infer List ? NonNullable<List> extends readonly (infer One)[] ? One : never : never;

/** Words as pdf.js hands them over. PDF measures up from the foot of the page; `sideways` letters climb it. */
const says = (str: string, x: number, y: number, { size = 10, font = "text", sideways = false } = {}): Item =>
  ({ str, transform: sideways ? [0, size, -size, 0, x, y] : [size, 0, 0, size, x, y], width: str.length * size * 0.5, fontName: font });

/** A file with these pages, whose fonts have the names in `fonts`. It notes for which pages the fonts were loaded. */
function file(sheets: Sheet[], { fonts = {}, outline = null, places = {} }: { fonts?: Record<string, string>; outline?: Entry[] | null; places?: Record<string, unknown[]> } = {}) {
  const loaded: number[] = [];
  const pdf: PdfTextSource = {
    numPages: sheets.length,
    getPage: async (number) => {
      const { items, rotate = 0 } = sheets[number - 1]!;
      return {
        rotate,
        getViewport: ({ rotation }) => ({ 0: { width: WIDTH, height: HEIGHT, transform: [1, 0, 0, -1, 0, HEIGHT] }, 90: { width: HEIGHT, height: WIDTH, transform: [0, 1, 1, 0, 0, 0] }, 180: { width: WIDTH, height: HEIGHT, transform: [-1, 0, 0, 1, WIDTH, 0] }, 270: { width: HEIGHT, height: WIDTH, transform: [0, -1, -1, 0, HEIGHT, WIDTH] } })[rotation as 0 | 90 | 180 | 270],
        getTextContent: async () => ({ items }),
        getOperatorList: async () => { loaded.push(number); },
        commonObjs: { has: (font) => font in fonts, get: (font) => ({ name: fonts[font] }) },
      };
    },
    getOutline: async () => outline,
    getDestination: async (name) => places[name] ?? null,
    getPageIndex: async (page) => (page as { index: number }).index,
  };
  return { pdf, loaded };
}
const textOf = async (...args: Parameters<typeof file>) => (await readText(file(...args).pdf)).pages.map((page) => page.runs.map((run) => run.text).join(""));

describe("pages", () => {
  test("words are measured from the top left corner, as the page is seen", async () => {
    const { pages } = await readText(file([{ items: [says("Forgetting", 72, 700)] }]).pdf);
    expect(pages).toEqual([{ number: 1, width: WIDTH, height: HEIGHT, runs: [{ text: "Forgetting", x: 72, y: 100, width: 50, size: 10, font: "text" }] }]);
  });

  test("a wide table set sideways is read as if the page had been turned", async () => {
    const { pages: [page] } = await readText(file([{ items: [says("Group", 100, 60, { sideways: true }), says("Right", 100, 200, { sideways: true }), says("Rested", 120, 60, { sideways: true }), says("9", 300, 20)] }]).pdf);
    expect(page).toMatchObject({ turned: 90, width: HEIGHT, height: WIDTH });
    // The page number stands upright on the sheet, so on the turned page it is what lies on its side.
    expect(page!.runs.map((run) => [run.text, run.x, run.y])).toEqual([["Group", 60, 100], ["Right", 200, 100], ["Rested", 60, 120]]);
  });

  test("a stamp in the margin does not turn a page of text", async () => {
    const { pages: [page] } = await readText(file([{ items: [says("A paper about what rest does for maps.", 72, 700), says("arXiv:2601.00001v1", 20, 300, { sideways: true })] }]).pdf);
    expect(page!.turned).toBeUndefined();
    expect(page!.runs.map((run) => run.text)).toEqual(["A paper about what rest does for maps."]);
  });

  test("a page the file itself turns is read the way it is shown", async () => {
    const { pages: [page] } = await readText(file([{ rotate: 90, items: [says("Shown upright", 100, 60, { sideways: true })] }]).pdf);
    expect(page!.turned).toBeUndefined();
    expect(page!.runs[0]).toMatchObject({ text: "Shown upright", x: 60, y: 100 });
  });

  test("stopping between pages stops the reading", async () => {
    const seen: number[] = [];
    const { pdf } = file([{ items: [] }, { items: [] }, { items: [] }]);
    await expect(readText(pdf, (page) => { seen.push(page); if (page === 2) throw new Error("closed"); })).rejects.toThrow("closed");
    expect(seen).toEqual([1, 2]);
  });
});

describe("signs that a file stores as other letters", () => {
  test("are put back by the name of their font, and only there", async () => {
    const items = [says("5.2", 72, 700), says("6", 87, 700, { font: "f1" }), says("1.0, p", 92, 700), says(",", 122, 700, { font: "f2" }), says(".001 for 26 people, on average", 127, 700)];
    expect(await textOf([{ items }], { fonts: { f1: "ABCDEF+AdvP3D3256", f2: "ABCDEF+AdvPS586B" } })).toEqual(["5.2±1.0, p<.001 for 26 people, on average"]);
    expect(await textOf([{ items }], { fonts: { f1: "ABCDEF+Times-Roman", f2: "ABCDEF+Times-Roman" } })).toEqual(["5.261.0, p,.001 for 26 people, on average"]);
  });

  test("are known by their place in fonts made with TeX, with or without a name", async () => {
    const signs = [["\u0014", "≤"], ["\u0015", "≥"], ["\u0000", "−"], ["\u001d", "≫"]] as const;
    expect(await textOf([{ items: signs.map(([code], at) => says(code, 72 + at * 10, 700, { font: "f1" })) }])).toEqual([signs.map(([, sign]) => sign).join("")]);
  });

  test("the script l of a loss function is a back quote in no other font", async () => {
    const items = [says("the loss ", 72, 700), says("`", 120, 700, { font: "f1" }), says("(p, h)", 125, 700, { font: "f1" })];
    expect(await textOf([{ items }], { fonts: { f1: "XYZABC+CMMI10" } })).toEqual(["the loss ℓ(p, h)"]);
    expect(await textOf([{ items }], { fonts: { f1: "XYZABC+Courier" } })).toEqual(["the loss `(p, h)"]);
  });

  test("the letters and large signs of a formula are the ones that are printed", async () => {
    const items = [says("∆", 72, 700), says("/", 80, 700, { font: "ams" }), says("α", 88, 700), says("P", 96, 700, { font: "large" }), says("\u000f", 104, 700, { font: "maths" }), says("\u000f", 112, 700, { font: "bold" })];
    expect(await textOf([{ items }], { fonts: { ams: "ABCDEF+MSAM10", large: "ABCDEF+CMEX9", maths: "ABCDEF+CMMI10", bold: "ABCDEF+CMMIB7" } })).toEqual(["∆⪅α∑ϵϵ"]);
    // In a font of plain letters each of them is what it says.
    expect(await textOf([{ items: items.slice(0, 4) }], { fonts: { ams: "ABCDEF+Times-Roman", large: "ABCDEF+Times-Roman" } })).toEqual(["∆/αP"]);
  });

  test("a sign that is struck out does not say the opposite", async () => {
    const stroke = (x: number) => ({ ...says("6", x, 700, { font: "f1" }), width: 0 });
    const items = [says("a", 72, 700), stroke(80), says(" ", 76, 700), says("= b, c", 80, 700), stroke(112), says("∈ S, and 6 = 6", 112, 700)];
    expect(await textOf([{ items }], { fonts: { f1: "ABCDEF+CMSY10" } })).toEqual(["a ≠ b, c∉ S, and 6 = 6"]);
  });

  test("a hat that is drawn first belongs to the letter after it, and in other files to the letter before", async () => {
    const hat = (x: number, font: string) => ({ ...says("\u0302", x, 700, { font }), width: 0 });
    const items = (font: string) => [says("the ratio", 72, 700), hat(121, font), says(" ", 117, 700), says("m", 120, 700, { font: "f2" }), says("t", 125, 698, { font: "f2" }), says("/", 130, 700, { font: "f2" }), says("√\u0302", 135, 700, { font }), says("v", 145, 700, { font: "f2" })];
    expect(await textOf([{ items: items("f1") }], { fonts: { f1: "ABCDEF+CMEX10" } })).toEqual(["the ratio m\u0302t/√v\u0302"]);
    expect(await textOf([{ items: items("f3").slice(0, 4) }], { fonts: { f3: "ABCDEF+AdvPSHN" } })).toEqual(["the ratio\u0302 m"]);
  });

  test("a tall bracket in pieces is one bracket", async () => {
    const pieces = (codes: string, x: number) => [...codes].map((code, at) => says(code, x, 720 - at * 10, { font: "f1" }));
    expect(await textOf([{ items: [...pieces("\uf8ee\uf8ef\uf8f0", 72), says("1 × 1", 80, 710), ...pieces("\uf8f9\uf8fa\uf8fb", 106)] }])).toEqual(["[1 × 1]"]);
  });

  test("fonts are loaded only for the pages that need their names", async () => {
    const { pdf, loaded } = file([{ items: [says("Only words here.", 72, 700)] }, { items: [says("6", 72, 700, { font: "f1" })] }, { items: [says("Words, and 26 of them.", 72, 700)] }], { fonts: { f1: "AdvPi1" } });
    expect((await readText(pdf)).pages[1]!.runs[0]!.text).toBe("×");
    expect(loaded).toEqual([2]);
  });

  test("a font that cannot be loaded leaves the letters as they are", async () => {
    const { pdf } = file([{ items: [says("6", 72, 700, { font: "f1" })] }]);
    const broken: PdfTextSource = { ...pdf, getPage: async (number) => ({ ...await pdf.getPage(number), getOperatorList: () => Promise.reject(new Error("broken font")) }) };
    expect((await readText(broken)).pages[0]!.runs[0]!.text).toBe("6");
  });
});

describe("the file's own contents list", () => {
  const sheets = [{ items: [] }, { items: [] }];
  test("comes with its pages and depths, by name or by place, without what leads nowhere", async () => {
    const outline: Entry[] = [
      { title: " Methods ", dest: "sec.2", items: [{ title: "Design", dest: [{ index: 1 }], items: [] }] },
      { title: "Gone", dest: "nowhere", items: [] }, { title: "A page that is not there", dest: [{ index: -1, broken: true }], items: [] },
    ];
    const { pdf } = file(sheets, { outline, places: { "sec.2": [{ index: 0 }] } });
    const strict: PdfTextSource = { ...pdf, getPageIndex: async (page) => { if ((page as { broken?: true }).broken) throw new Error("no such page"); return (page as { index: number }).index; } };
    expect((await readText(strict)).bookmarks).toEqual([{ title: "Methods", page: 1, depth: 1 }, { title: "Design", page: 2, depth: 2 }]);
  });

  test("may be missing, or may fail to load", async () => {
    const { pdf } = file(sheets);
    expect((await readText(pdf)).bookmarks).toEqual([]);
    expect((await readText({ ...pdf, getOutline: () => Promise.reject(new Error("broken")) })).bookmarks).toEqual([]);
  });

  test("ends somewhere, even when it leads back into itself", async () => {
    const round = { title: "Again", dest: [{ index: 0 }], items: [] as Entry[] };
    round.items.push(round, round);
    const { bookmarks } = await readText(file(sheets, { outline: Array.from({ length: 20 }, () => round) }).pdf);
    expect(bookmarks.length).toBe(600);
    expect(Math.max(...bookmarks.map((bookmark) => bookmark.depth))).toBeLessThan(8);
  });
});
