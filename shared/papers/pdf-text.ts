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
    getViewport(options: { scale: number }): { width: number; height: number; transform: Matrix };
    getTextContent(): Promise<{ items: readonly unknown[] }>;
  }>;
  getOutline(): Promise<readonly OutlineItem[] | null>;
  getDestination(name: string): Promise<readonly unknown[] | null>;
  getPageIndex(page: never): Promise<number>;
}
interface OutlineItem { title: string; dest: string | readonly unknown[] | null; items: readonly OutlineItem[] }
interface TextItem { str: string; transform: Matrix; width: number; fontName: string }

const MAX_BOOKMARKS = 600;

/** One page's text with the place of every run, seen upright. Text set sideways, such as a stamp in the margin, is left out. */
export async function readPageText(pdf: PdfTextSource, number: number): Promise<PageText> {
  const page = await pdf.getPage(number);
  const { width, height, transform: view } = page.getViewport({ scale: 1 });
  const runs: TextRun[] = [];
  for (const item of (await page.getTextContent()).items as readonly TextItem[]) {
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
  return { number, width, height, runs };
}

/** The file's own table of contents, as far as it points at pages that exist. */
export async function readBookmarks(pdf: PdfTextSource): Promise<Bookmark[]> {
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
