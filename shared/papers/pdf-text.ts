/**
 * The text of a PDF as pdf.js gives it, turned into what `readLayout` reads.
 * The browser and `scripts/build-paper-index.ts` both go through here, so a
 * passage checked by the script is where the reader will look for it.
 */
import type { Bookmark, PageText, TextRun } from "./types.js";

type Matrix = ArrayLike<number>;
/** The parts of a pdf.js document this needs. */
export interface PdfTextSource {
  numPages: number;
  getPage(number: number): Promise<{
    rotate: number;
    getViewport(options: { scale: number; rotation: number }): { width: number; height: number; transform: Matrix };
    getTextContent(): Promise<{ items: readonly unknown[] }>;
    /** Loads the fonts of the page into `commonObjs`, where they have the names the file gives them. */
    getOperatorList(): Promise<unknown>;
    commonObjs: { has(font: string): boolean; get(font: string): unknown };
  }>;
  getOutline(): Promise<readonly OutlineItem[] | null>;
  getDestination(name: string): Promise<readonly unknown[] | null>;
  getPageIndex(page: never): Promise<number>;
}
interface OutlineItem { title: string; dest: string | readonly unknown[] | null; items: readonly OutlineItem[] }
interface TextItem { str: string; transform: Matrix; width: number; fontName: string }

const MAX_BOOKMARKS = 600;

/** What a font draws in the place of each of these letters. */
const instead = (letters: string, signs: string): Record<string, string> => {
  const drawn = [...signs];
  return Object.fromEntries([...letters].map((letter, at) => [letter, drawn[at]!]));
};

/**
 * Signs that some fonts keep under the codes of other letters, by the name of
 * the font. Without this, a paper that prints "5.2±1.0, p<.001" says
 * "5.261.0, p,.001", and one that prints "|∆| ⪅ α" says "|∆| / α".
 */
const SIGN_FONTS: Record<string, Record<string, string>> = {
  AdvP3D3256: { "6": "±" },
  AdvP7DA6: { "2": "−", ",": "<", ".": ">", "#": "≤", "$": "≥" },
  AdvP7DB7: { ",": "~" },
  AdvPS586B: { "3": "×", ",": "<" },
  AdvP42B8DE: { "8": "↗" },
  AdvP7CAC: { Q: "↘" },
  AdvT377: { ß: "©" },
  AdvPi1: { "6": "×" },
  AdvPi2: { m: "μ" },
  // TeX's own: letters for formulas, large signs, and the signs of the American Mathematical Society.
  CMMI: { "`": "ℓ", "\u000f": "ϵ" },
  CMMIB: { "`": "ℓ", "\u000f": "ϵ" },
  CMEX: instead("DEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrs", "⟨⟩⊔⊔∮∮⊙⊙⊕⊕⊗⊗∑∏∫∪∩⊎∧∨∑∏∫∐\u0302\u0302\u0302\u0303\u0303\u0303[]⌊⌋⌈⌉{}√√√√"),
  MSAM: instead("\u0003\u0004$%&')*,-./456<=>FMNX", "□■≗≿≳⪆∴∵≜≾≲⪅≼≦⩽≽≧⩾★△▲✓"),
  AdvP4C4E74: { "\u0001": "·", "\u0002": "−", "\u0014": "≤", "\u0015": "≥", "\u0019": "≈" },
};
/** The order TeX has for the same signs. Fonts made with it can lose their names and keep the places. */
const TEX_SIGNS: Record<string, string> = { "\u0000": "−", "\u0001": "·", "\u0002": "×", "\u0003": "∗", "\u0006": "±", "\u0014": "≤", "\u0015": "≥", "\u0018": "∼", "\u0019": "≈", "\u001c": "≪", "\u001d": "≫" };
/** Tall brackets come in pieces, for which there are no letters: the upper end stands for the whole. */
const PIECES = instead("\uf8eb\uf8ee\uf8f1\uf8f6\uf8f9\uf8fc", "([{)]}");
const isPiece = (letter: string): boolean => letter >= "\uf8e5" && letter <= "\uf8fe";
/** The letters of a font of signs, by its name in the file. TeX has the same letters in a font for each size. */
const signsOf = (name = "") => SIGN_FONTS[name] ?? SIGN_FONTS[name.replace(/\d+$/, "").toUpperCase()];
/** All that a font of signs ever draws: codes and signs, or one letter at a time. */
const ONLY_SIGNS = /^(?:[\s,.#$%&')*/<=>2-8mQß\u0000-\u001f-]+|\s*[A-Za-z]\s*)$/;
const MARK = /[\u0300-\u036f]$/;
/** Among the letters of a formula, what the file has no letter for, or draws in a place of its own. */
const UNNAMED = /^\s*`\s*$|\u000f|[\u0300-\u036f]$/;
const STROKE = "\u0338";
/** The stroke through a sign has the place of the 6 in TeX, and takes no room. "a ≠ b" would say "a 6= b". */
const isStroke = ({ text, width }: TextRun): boolean => text.trim() === "6" && Math.abs(width) < 0.01;

/** TeX draws a stroke or a wide hat first, and then the letter that it belongs to. Here that letter gets it. */
function marked(runs: readonly TextRun[], isFirst: (run: TextRun) => boolean): TextRun[] {
  const out: TextRun[] = [];
  let waiting: { mark: string; run: TextRun } | undefined;
  for (const next of runs) {
    let run = next;
    if (waiting && run.text.trim()) {
      const { mark, run: { x, y, width, size } } = waiting;
      const isUnder = Math.abs(run.x - x - width) < 1.2 * size && Math.abs(run.y - y) < 0.7 * size;
      if (isUnder) run = { ...run, text: run.text.replace(mark === STROKE ? /\S/u : /^\s*[\p{L}\p{N}]/u, (letter) => (letter + mark).normalize("NFC")) };
      waiting = undefined;
    }
    const mark = isFirst(run) ? MARK.exec(run.text)?.[0] : undefined;
    if (mark) waiting = { mark, run };
    const text = mark ? run.text.slice(0, -1) : run.text;
    if (text) out.push(mark ? { ...run, text } : run);
  }
  return out;
}

/** The runs that stand upright when the page is seen this way. */
function uprightRuns(items: readonly TextItem[], view: Matrix): TextRun[] {
  const runs: TextRun[] = [];
  for (const item of items) {
    if (typeof item.str !== "string" || item.str === "") continue;
    const own = item.transform;
    const along = view[0]! * own[0]! + view[2]! * own[1]!;
    const across = view[1]! * own[0]! + view[3]! * own[1]!;
    if (along <= 0 || Math.abs(across) > 0.01 * along) continue;
    runs.push({
      text: item.str, width: item.width, font: item.fontName, size: Math.abs(view[1]! * own[2]! + view[3]! * own[3]!),
      x: view[0]! * own[4]! + view[2]! * own[5]! + view[4]!, y: view[1]! * own[4]! + view[3]! * own[5]! + view[5]!,
    });
  }
  return runs;
}

/**
 * One page's text with the place of every run. Text set sideways, such as a
 * stamp in the margin, is left out. A page that is mostly set sideways, such as
 * a wide table, is read as if it had been turned.
 */
async function readPageText(pdf: PdfTextSource, number: number): Promise<PageText> {
  const page = await pdf.getPage(number);
  const items = (await page.getTextContent()).items as readonly TextItem[];
  const seen = ([0, 90, 270] as const).map((turned) => {
    const { width, height, transform } = page.getViewport({ scale: 1, rotation: (page.rotate + turned) % 360 });
    const runs = uprightRuns(items, transform);
    return { letters: runs.reduce((sum, run) => sum + run.text.trim().length, 0), text: { number, width, height, ...(turned ? { turned } : {}), runs } };
  });
  return seen.reduce((best, next) => next.letters > best.letters ? next : best).text;
}

/** Puts the signs a page shows in place of the letters its file stores for them. */
async function withSigns(pdf: PdfTextSource, pages: readonly PageText[]): Promise<PageText[]> {
  const fonts = new Map<string, { page: number; signs: boolean; mark?: true }>();
  for (const { number, runs } of pages) {
    for (const { font, text } of runs) {
      if (!text.trim() && !/[\u0000-\u0008]/.test(text)) continue;
      const known = fonts.get(font);
      const signs = ONLY_SIGNS.test(text);
      if (!known) fonts.set(font, { page: number, signs });
      else if (!signs) known.signs = false;
      if (UNNAMED.test(text)) fonts.get(font)!.mark = true;
    }
  }
  const names = new Map<string, string>();
  const doubtful = [...fonts].filter(([, { signs, mark }]) => signs || mark);
  for (const number of new Set(doubtful.map(([, { page }]) => page))) {
    try {
      const page = await pdf.getPage(number);
      await page.getOperatorList();
      for (const [font, { page: seen }] of doubtful) if (seen === number && page.commonObjs.has(font)) names.set(font, String((page.commonObjs.get(font) as { name?: unknown }).name).replace(/^[A-Z]{6}\+/, ""));
    } catch { /* Without its name a font keeps the letters the file has. */ }
  }
  const plain = (run: TextRun): TextRun => {
    if (isStroke(run)) return { ...run, text: STROKE };
    const signs = signsOf(names.get(run.font));
    const text = [...run.text].map((letter) => signs?.[letter] ?? TEX_SIGNS[letter] ?? PIECES[letter] ?? (isPiece(letter) ? "" : letter)).join("");
    return text === run.text ? run : { ...run, text };
  };
  const isFirst = ({ font, text }: TextRun) => text === STROKE || /^CMEX/i.test(names.get(font) ?? "");
  return pages.map((page) => ({ ...page, runs: marked(page.runs.map(plain), isFirst) }));
}

/** The text of a whole file and its table of contents. `onPage` hears of each page before it is read, and can stop the reading by throwing. */
export async function readText(pdf: PdfTextSource, onPage?: (page: number) => void): Promise<{ pages: PageText[]; bookmarks: Bookmark[] }> {
  const pages: PageText[] = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    onPage?.(number);
    pages.push(await readPageText(pdf, number));
  }
  return { pages: await withSigns(pdf, pages), bookmarks: await readBookmarks(pdf) };
}

/** The file's own table of contents, as far as it points at pages that exist. */
async function readBookmarks(pdf: PdfTextSource): Promise<Bookmark[]> {
  const out: Bookmark[] = [];
  const walk = async (items: readonly OutlineItem[], depth: number): Promise<void> => {
    for (const item of items) {
      if (out.length >= MAX_BOOKMARKS) return;
      try {
        const [page] = (typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest) ?? [];
        if (page) out.push({ title: item.title.trim(), page: await pdf.getPageIndex(page as never) + 1, depth });
      } catch { /* It points at a page that is not there. */ }
      if (depth < 6) await walk(item.items ?? [], depth + 1);
    }
  };
  await walk(await pdf.getOutline().catch(() => null) ?? [], 1);
  return out;
}
