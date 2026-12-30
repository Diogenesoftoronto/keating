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

/**
 * Signs that the fonts of one large typesetter keep under the codes of other
 * letters, by the name of the font. Without this, a paper that prints
 * "5.2±1.0, p<.001" says "5.261.0, p,.001".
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
  CMMI: { "`": "ℓ" },
  AdvP4C4E74: { "\u0001": "·", "\u0002": "−", "\u0014": "≤", "\u0015": "≥", "\u0019": "≈" },
};
/** The order TeX has for the same signs. Fonts made with it can lose their names and keep the places. */
const TEX_SIGNS: Record<string, string> = { "\u0000": "−", "\u0001": "·", "\u0002": "×", "\u0003": "∗", "\u0006": "±", "\u0014": "≤", "\u0015": "≥", "\u0018": "∼", "\u0019": "≈", "\u001c": "≪", "\u001d": "≫" };
/** The letters of a font of signs, by its name in the file. TeX has the same letters in a font for each size. */
const signsOf = (name = "") => SIGN_FONTS[name] ?? SIGN_FONTS[name.replace(/\d+$/, "")];
/** All that a font of signs ever draws. */
const ONLY_SIGNS = /^[\s,.#$2368mQß\u0000-\u001f]+$/;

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
      // A mark all by itself is a sign among the letters of a formula.
      if (text.trim() === "`") fonts.get(font)!.mark = true;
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
    const signs = signsOf(names.get(run.font));
    const text = [...run.text].map((letter) => signs?.[letter] ?? TEX_SIGNS[letter] ?? letter).join("");
    return text === run.text ? run : { ...run, text };
  };
  return pages.map((page) => ({ ...page, runs: page.runs.map(plain) }));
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
