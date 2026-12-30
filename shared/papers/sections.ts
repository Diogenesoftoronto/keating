/** The parts of a paper: its sections, its figures and tables, and how long it takes to read. */
import type { Block, PaperPage, PaperSection } from "./types.js";
import { wordsOf } from "./unspaced.js";

const BACK = /^(?:references|bibliography|literature cited|works cited|notes(?: and references)?|endnotes|acknowledge?ments?|author(?:s’|s')? (?:contributions?|information|details)|(?:competing|conflicts? of|conflicting|declaration of(?: competing)?) interests?|funding|(?:data|code|software)(?: and (?:data|code|software))? availability|(?:data and code|code and data)$|availability of|code and reproducibility|ethic(?:s|al)\b|consent for|supporting information|supplementa(?:l|ry)|additional (?:information|files)|publisher[’']s note|abbreviations|online content|reporting summary|disclosures?|credit author|参考文献|引用文献|參考文獻|謝辞|致谢|致謝|付録|附录|附錄)/i;
/** Capitals a heading keeps when it is set in ordinary letters again. */
const SMALL = /^(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|vs|with)$/;

/** Whether a section only names its sources, thanks and declarations. */
export const isBackMatter = (title: string): boolean => BACK.test(title);

/** "II. RESULTS AND DISCUSSION" becomes number II and "Results and discussion". Names the text itself writes in capitals keep them. */
export function readHeading(text: string, capitals: ReadonlySet<string> = new Set()): { title: string; number?: string } {
  const match = /^((?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,3}|[IVX]{1,5})[.)]?\s+(?=[\p{Lu}\d“"(\p{sc=Han}\p{sc=Hira}\p{sc=Kana}])/u.exec(text);
  // "A new approach" starts with a word, not with the letter of an appendix.
  const number = match && !(match[1] === "A" && !/^[A-Z][.)]/.test(text) && /^A\s+\p{Ll}/u.test(text)) ? match[1] : undefined;
  let title = (number ? text.slice(match![0].length) : text).replace(/[.:]$/, "").trim();
  if (/\p{Lu}{2}/u.test(title) && title === title.toUpperCase()) {
    title = title.split(" ").map((word, at) => {
      const bare = word.replace(/[^\p{L}\p{N}-]/gu, "");
      if (capitals.has(bare)) return word;
      const lower = word.toLowerCase();
      return at === 0 && !SMALL.test(bare) ? lower.replace(/\p{L}/u, (letter) => letter.toUpperCase()) : at === 0 ? `${lower.charAt(0).toUpperCase()}${lower.slice(1)}` : lower;
    }).join(" ");
  }
  return { title, ...(number ? { number } : {}) };
}

/** What no other part can hold: these begin a part of their own even right below another heading. */
const OPENS = /^(?:abstract|summary|introduction|background|要\s*旨|要\s*約|概\s*要|抄\s*録|摘\s*要|はじめに|緒\s*言|序\s*論|引\s*言|前\s*言|绪论|緒論)$/i;
const ABSTRACT = /^(?:abstract|summary|要\s*旨|要\s*約|概\s*要|抄\s*録|摘\s*要)$/i;
const CONTENTS = /^(?:tableof)?contents$/;
const EXPERIMENT = /^(?:experiment|study) (?:\d{1,2}|[ivx]{1,4})\b/i;
/** A summary for everyone, which some journals set in a box wherever there is room. */
const BOXED = /^(?:author|editors?[’']?) summary$/i;
const MOST_BOXED = 400;

const isText = (block: Block) => block.kind === "paragraph" || block.kind === "item";

const countOf = (text: string) => { const { spaced, unspaced } = wordsOf(text); return spaced.length + unspaced; };

interface Heading { block: Block; at: number; page: number }

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Where a paper divides. The main headings decide; without any, each page is a
 * part. References and declarations that follow each other count as one.
 */
export function readSections(pages: readonly PaperPage[]): PaperSection[] {
  const capitals = new Set(pages.flatMap((page) => page.blocks.filter(isText).flatMap((block) => block.text.match(/\b[\p{Lu}\p{N}-]{2,}\b/gu) ?? [])));
  const headings = pages.flatMap((page) => page.blocks.flatMap((block, at) => block.kind === "heading" ? [{ block, at, page: page.number }] : []));
  const name = ({ block }: Heading) => letters(readHeading(block.text, capitals).title);
  const papers = letters(pages.flatMap((page) => page.blocks).find((block) => block.kind === "title")?.text ?? "");
  // A printed list of the parts is none of them.
  const main = headings.filter((heading) => heading.block.level === 1 && !(papers && name(heading) === papers) && !CONTENTS.test(name(heading)));
  // "Method" and "Results" once for each experiment: then the experiments are the parts.
  const again = new Set(main.map(name).filter((title, at, all) => all.indexOf(title) !== at));
  const experiments = headings.filter((heading) => EXPERIMENT.test(heading.block.text));
  const chosen = again.size && experiments.length > 1 ? headings.filter((heading) => experiments.includes(heading) || (main.includes(heading) && !again.has(name(heading)))) : main.length > 1 ? main : headings;
  if (chosen.length < 2) return byPage(pages);

  const words = (from: Heading, to: Heading | undefined) => pages.slice(from.page - 1, to ? to.page : undefined).reduce((sum, page) => sum + page.blocks.reduce((count, block, at) =>
    isText(block) && (page.number > from.page || at > from.at) && (!to || page.number < to.page || at < to.at) ? count + countOf(block.text) : count, 0), 0);
  const sections: PaperSection[] = [];
  const first = chosen.find((heading, index) => words(heading, chosen[index + 1])) ?? chosen[0];
  const before = pages.flatMap((page) => page.blocks.flatMap((block, at) => isText(block) && (page.number < first!.page || (page.number === first!.page && at < first!.at)) ? [{ block, at, page: page.number }] : []));
  const opening = before.reduce((sum, { block }) => sum + block.text.length, 0);
  if (opening > 200 && !(opening < 3500 && ABSTRACT.test(readHeading(first!.block.text, capitals).title))) {
    // It can stand on a page of its own, below a page of names, under a small heading.
    const called = headings.find(({ block, page, at }) => ABSTRACT.test(readHeading(block.text, capitals).title) && (page < first!.page || (page === first!.page && at < first!.at)));
    sections.push({ title: called ? readHeading(called.block.text, capitals).title : opening < 3500 && before[0]!.page === 1 ? "Abstract" : "Opening", page: (called ?? before[0]!).page, block: (called ?? before[0]!).at });
  }
  /** The last heading that began a part, when nothing has been said under it yet. */
  let bare: Heading | undefined;
  for (const [index, heading] of chosen.entries()) {
    const { block, at, page } = heading;
    const { title, number } = readHeading(block.text, capitals);
    const back = isBackMatter(title);
    const last = sections.at(-1);
    const length = words(heading, chosen[index + 1]);
    // Such a box ends without a sign, and the part it stands in goes on.
    if (BOXED.test(title) && length > MOST_BOXED && last) continue;
    if (back && last?.back) {
      if (/^references|^bibliography/i.test(title) && !/reference/i.test(last.title)) { last.title = "Notes and references"; delete last.number; }
      continue;
    }
    if (bare && !last!.back) {
      // A heading right below another is a part of it, unless the one above was only the title once more.
      if (!OPENS.test(title)) { if (length) bare = undefined; continue; }
      sections.pop();
    }
    bare = length ? undefined : heading;
    sections.push({ title, ...(number ? { number } : {}), page, block: at, ...(back ? { back: true as const } : {}) });
  }
  return sections;
}

function byPage(pages: readonly PaperPage[]): PaperSection[] {
  return pages.map(({ number }) => ({ title: `Page ${number}`, page: number, block: 0 }));
}

/** The section a place in the paper belongs to. */
export function sectionAt(sections: readonly PaperSection[], page: number, block = Infinity): number {
  const later = sections.findIndex((section) => section.page > page || (section.page === page && section.block > block));
  return Math.max(0, (later < 0 ? sections.length : later) - 1);
}

/** The blocks of one section, with the page each is on. */
export function sectionBlocks(pages: readonly PaperPage[], sections: readonly PaperSection[], index: number): Array<{ page: number; at: number; block: Block }> {
  const from = sections[index];
  const to = sections[index + 1];
  if (!from) return [];
  return pages.slice(from.page - 1, to ? to.page : undefined).flatMap((page) => page.blocks.flatMap((block, at) =>
    (page.number > from.page || at >= from.block) && (!to || page.number < to.page || at < to.block) ? [{ page: page.number, at, block }] : []));
}

export interface PaperFigure { label: string; page: number; block: number; caption: string }

/** Figures and tables with a caption, in the order they appear. */
export function readFigures(pages: readonly PaperPage[]): PaperFigure[] {
  return pages.flatMap((page) => page.blocks.flatMap((block, at) => block.kind === "caption" && block.label
    ? [{ label: block.label, page: page.number, block: at, caption: block.text.replace(/^(?:Supplementary |Extended Data )?\p{L}+\.?\s*(?:[A-Z]?\d{1,3}[A-Z]?|[IVX]{1,4})\s*[.:|]?\s*/u, "") }] : []));
}

/** How many words one section has to read, without its small print. */
export function sectionWords(pages: readonly PaperPage[], sections: readonly PaperSection[], index: number): number {
  return sectionBlocks(pages, sections, index).reduce((count, { block }) => count + (isText(block) || block.kind === "caption" ? countOf(block.text) : 0), 0);
}

/** How many words there are to read, without references and small print. */
export function countWords(pages: readonly PaperPage[], sections: readonly PaperSection[]): number {
  return sections.reduce((sum, section, index) => section.back ? sum : sum + sectionWords(pages, sections, index), 0);
}

/** Minutes a careful first reading takes, at the pace people keep with technical prose. */
export const readingMinutes = (words: number): number => Math.max(5, Math.round(words / 180 / 5) * 5);
