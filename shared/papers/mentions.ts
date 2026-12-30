/**
 * Where a paper points to something of its own: a source it cites, a figure it
 * describes. The reader turns these into links, so that nobody has to lose
 * their place to find out what "[12]" or "Fig 3" is.
 */
import type { Span } from "./passage.js";
import { readFigures } from "./sections.js";
import type { Block, PaperPage } from "./types.js";

export interface Reference {
  page: number;
  block: number;
  text: string;
  /** Its number, where the list has numbers. */
  number?: number;
  /** The first author's names as they can be cited, in small letters without accents. */
  names: string[];
  /** "2019", or "2019a" where the author has two of that year. */
  year?: string;
}

export interface Mention extends Span {
  kind: "reference" | "figure";
  page: number;
  block: number;
  /** What stands there. */
  text: string;
}

/** Without accents, which some files draw as signs of their own. */
const plain = (word: string) => word.replace(/[´`¨ˆ˜ˇ¸]/g, "").normalize("NFKD").replace(/[^\p{L}\s-]/gu, "").toLowerCase().trim();
const NAME = /\p{Lu}[\p{L}’'´¨-]+/gu;
const YEAR = /\b((?:18|19|20)\d{2}[a-z]?)\b/;
/** "Bloom, 1984", "Karpicke and Blunt (2011)", "Rae et al. [2021]". */
const NAMED = new RegExp(`(${NAME.source})(?:(?:,?\\s+(?:&|and)\\s+|,\\s+)${NAME.source})*(?:\\s+et al\\.?)?,?\\s*[([]?((?:18|19|20)\\d{2}[a-z]?)`, "gu");
const BRACKETED = /\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/g;

/** The first author of an entry, however its journal orders names: "Bloom, B. S.", "Bloom BS", "B.S. Bloom". */
function firstAuthor(entry: string): string[] {
  const start = entry.replace(/^\[?\d{1,3}[\].]?\s*/, "").slice(0, 160);
  const name = start.split(/,|;|\s+(?:&|and|et al)\b|(?<=\p{Ll}{2})\.\s|\s\(/u)[0]!;
  const words = name.split(/\s+/).filter((word) => /\p{Ll}/u.test(word)).map(plain).filter((word) => word.length > 1);
  return [...new Set([plain(name), ...words])].filter(Boolean);
}

export function readReferences(pages: readonly PaperPage[]): Reference[] {
  return pages.flatMap((page) => page.blocks.flatMap((block, at): Reference[] => {
    if (block.kind !== "reference" || block.continues) return [];
    const number = Number(/^\[?(\d{1,3})[\].]?\s+\S/.exec(block.text)?.[1]) || undefined;
    // A title can hold a year too, so the one in brackets comes first.
    const year = /\(((?:18|19|20)\d{2}[a-z]?)[,)]/.exec(block.text)?.[1] ?? YEAR.exec(block.text)?.[1];
    return [{ page: page.number, block: at, text: block.text, ...(number ? { number } : {}), names: firstAuthor(block.text), ...(year ? { year } : {}) }];
  }));
}

/** Finds the figures and sources that a stretch of the paper points to. `raised` are its small letters above the line. */
export type MentionReader = (text: string, raised?: ReadonlyArray<readonly [number, number]>) => Mention[];

/** Raised after a word or a full stop, a number is a source. After a unit or another number it is a power. */
const isNote = (text: string, [start, end]: readonly [number, number]) => /^[\d,–\-\s]+$/.test(text.slice(start, end)) && /(?:\p{L}{3}|[.,;:)”"])\s?$/u.test(text.slice(0, start));

/** Learns how one paper cites: by numbers in brackets, by raised numbers, or by name and year. */
export function mentionReader(pages: readonly PaperPage[]): MentionReader {
  const references = readReferences(pages);
  const figures = new Map(readFigures(pages).reverse().map((figure) => [figure.label, figure]));
  // A supplement can begin its own list at 1 again. The text means the first.
  const numbered = new Map(references.filter((one) => one.number).reverse().map((one) => [one.number!, one]));
  const byName = new Map<string, Reference[]>();
  for (const reference of references) for (const name of reference.names) byName.set(name, [...(byName.get(name) ?? []), reference]);
  const listed = references[0]?.page ?? Infinity;
  const written = pages.filter((page) => page.number <= listed).flatMap((page) => page.blocks.filter((block) => block.kind === "paragraph"));
  const count = (of: (block: Block) => number) => written.reduce((sum, block) => sum + of(block), 0);
  // Raised numbers also stand by the names of authors, for where they work. So a paper that uses brackets at all uses them for its sources.
  const brackets = count((block) => block.text.match(BRACKETED)?.length ?? 0);
  const style = numbered.size <= references.length / 2 ? "names" : brackets * 6 >= numbered.size ? "brackets" : "raised";

  /** The entry whose first author and year fit, and as many of the other names as possible. */
  function sourceOf(names: readonly string[], year: string, more: boolean): Reference | undefined {
    const [first, ...others] = names;
    const score = (one: Reference) => {
      const authors = plain(one.text.slice(0, Math.max(0, one.text.search(YEAR))));
      return (one.year === year ? 4 : 0) + others.filter((name) => authors.includes(plain(name))).length * 2 + (more === authors.split(" ").length > 6 ? 1 : 0);
    };
    return byName.get(plain(first!))?.filter((one) => one.year?.slice(0, 4) === year.slice(0, 4)).sort((a, b) => score(b) - score(a))[0];
  }

  return (text, raised = []) => {
    const found: Mention[] = [];
    const add = (start: number, end: number, kind: Mention["kind"], to: { page: number; block: number; text: string } | undefined) => {
      if (to && !found.some((other) => start < other.end && end > other.start)) found.push({ start, end, kind, page: to.page, block: to.block, text: to.text });
    };
    for (const match of text.matchAll(/(?:\b([Ff]ig(?:ure|s)?\.?|[Tt]able|Box|Algorithm|Scheme)\s+|([図图圖表])\s*)([A-Z]?\d{1,3}|[IVX]{1,4})/g)) {
      const name = match[1] ?? match[2]!;
      const figure = figures.get(`${/^(?:fig|[図图圖])/i.test(name) ? "Figure" : /^[t表]/i.test(name) ? "Table" : name} ${match[3]}`);
      add(match.index, match.index + match[0].length, "figure", figure && { ...figure, text: figure.caption });
    }
    const numbers = (from: number, list: string) => {
      for (const match of list.matchAll(/\d{1,3}/g)) add(from + match.index, from + match.index + match[0].length, "reference", numbered.get(Number(match[0])));
    };
    if (style === "brackets") for (const match of text.matchAll(BRACKETED)) numbers(match.index + 1, match[1]!);
    else if (style === "raised") for (const span of raised) { if (isNote(text, span)) numbers(span[0], text.slice(...span)); }
    else for (const match of text.matchAll(NAMED)) {
      // "In Smith (2019)", "When Smith and Jones (2019)": the first author may be any of the names before the year.
      const names = [...match[0].matchAll(NAME)];
      for (const [at, name] of names.entries()) {
        const source = sourceOf(names.slice(at).map(([one]) => one), match.at(-1)!, /et al/.test(match[0]));
        if (source) { add(match.index + name.index, match.index + match[0].length, "reference", source); break; }
      }
    }
    return found.sort((a, b) => a.start - b.start);
  };
}

/** Cuts a text wherever one of the marks on it begins or ends. */
export function cutText<Mark extends Span>(text: string, marks: readonly Mark[]): Array<{ start: number; text: string; marks: Mark[] }> {
  const at = [...new Set([0, text.length, ...marks.flatMap((mark) => [mark.start, mark.end])])].filter((place) => place >= 0 && place <= text.length).sort((a, b) => a - b);
  return at.slice(0, -1).map((start, index) => ({ start, text: text.slice(start, at[index + 1]), marks: marks.filter((mark) => mark.start <= start && mark.end >= at[index + 1]!) }));
}
