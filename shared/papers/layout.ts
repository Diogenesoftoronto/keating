/**
 * Turning the pages of a PDF into something that can be read, quoted and asked about.
 *
 * A PDF says where each run of text sits, not what it is. This works out the
 * lines, the columns, the order they are read in, and which blocks are headings,
 * paragraphs, captions, references or small print. Figures, tables and displayed
 * equations are kept as areas of the page, because their text means nothing out
 * of place: the reader shows a picture of them.
 *
 * Everything here is arithmetic on positions, so the same file always gives the
 * same blocks, in the browser and in the script that builds the open index.
 */
import type { Block, BlockKind, Bookmark, Box, PageText, PaperPage, TextRun } from "./types.js";
import { UNSPACED, wordsOf } from "./unspaced.js";

interface Line {
  text: string;
  x: number;
  right: number;
  /** The baseline. */
  y: number;
  size: number;
  font: string;
  /** Every word of it is in one font. */
  uniform: boolean;
  /** The largest letters of a word in it, where most of the line is in a smaller type: code, inside a sentence. */
  tallest?: number;
  raised: Array<[number, number]>;
  lowered: Array<[number, number]>;
  /** Parts of it stand above each other, as in a fraction, so that no row of letters says it. */
  piled?: true;
  /** The part of its column it keeps to, where a figure stands beside the text. */
  room?: Column;
  /** It belongs to that figure. */
  aside?: true;
}

interface Column { left: number; right: number }
/** Above a caption, or below it. */
type Side = "over" | "under";
interface Style { size: number; font: string }
/** The type of the text and, once it is known, of the main headings where that differs: `capitals` when they are the text's own letters, only large. */
interface Body extends Style { heads?: { style: string; font: string; capitals: boolean } }
/** A block while it is being worked out. */
interface Draft { lines: Line[]; column: number; kind?: BlockKind; level?: 1 | 2 | 3; label?: string }
interface Sheet { page: PageText; drafts: Draft[]; columns: Column[] }
interface Picture { caption: Draft; kind: "figure" | "table"; label: string; box: Box }

interface Setting {
  body: Body;
  /** Usual distance between baselines, in letter heights. */
  pitch: number;
  /** Lines are set to the same right edge, so a short one ends a paragraph. */
  justified: boolean;
}

const UNSPACED_WORDS = new RegExp(`${UNSPACED.source}{6}`, "u");
/** A gap wider than this many letter heights is a new column or cell, not a space. */
const CELL_GAP = 1.2;
const SPACE_GAP = 0.13;
/** The `column` of a block that crosses all of them, and of one in the margin. */
const ACROSS = -1;
const MARGIN = -2;

const MAIN = /^(?:abstract|summary|significance(?: statement)?|author summary|elife digest|introduction|background|related work|methods?|materials? and methods|patients and methods|methods and materials|experimental (?:procedures|setup)|experiments?|results?|results and discussion|findings|discussion|general discussion|limitations|conclusions?|concluding remarks|references(?: and notes)?|bibliography|literature cited|works cited|acknowledge?ments?|appendix|appendices|supporting information|supplementary (?:information|materials?)|data (?:and code )?availability(?: statement)?|code availability|author contributions|competing interests|ethics statement|funding|要\s*旨|要\s*約|概\s*要|抄\s*録|摘\s*要|はじめに|緒\s*言|序\s*論|引\s*言|前\s*言|绪论|緒論|方法|実験|实验|實驗|結果|结果|考察|讨论|討論|結論|结论|まとめ|おわりに|总结|總結|謝辞|致谢|致謝|参考文献|引用文献|參考文獻)$/i;
const REFERENCES = /^(?:references(?: and notes)?|bibliography|literature cited|works cited|参考文献|引用文献|參考文獻)$/i;
const NUMBERED = /^(?:(\d{1,2}|[A-Z])((?:\.\d{1,2}){0,3})\.?|([IVX]{1,5})\.)\s+(?=[A-Z“"(\p{sc=Han}\p{sc=Hira}\p{sc=Kana}])/u;
const ROMAN = /^[IVX]{2,5}\.\s/;
/** A number no label in a drawing has. */
const FIRMLY_NUMBERED = /^(?:\d{1,2}(?:\.\d{1,2}){0,3}\.?|[IVX]{1,5}\.|[A-Z]\.|[A-Z](?:\.\d{1,2})+\.?)\s+(?:[A-Z][\p{L}-]{2}|[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]{2})/u;
/** The number of a section, by itself. */
const SECTION_NUMBER = /^(?:\d{1,2}(?:\.\d{1,2}){0,3}|[A-Z](?:\.\d{1,2}){0,3}|[IVX]{1,5})\.?$/;
/** "Fig. 2", "Table 1:", "図 3 …". What goes on with a small word is a sentence about it: "Figure 2 shows", "図 3 に示す". */
const CAPTION = /^((?:Supplementary |Extended Data )?(?:Figure|FIGURE|Fig\.?|FIG\.?|Table|TABLE|Box|BOX|Algorithm|Scheme|Chart|Listing|Exhibit|Plate)|[図图圖表])\s*([A-Z]?\d{1,3}[A-Z]?|[IVX]{1,4})(?:\s*[.:|．：]|\s*$|(?=\s+(?:[A-Z“"(]|[a-h][,.)]?\s+[A-Z(]|(?<=^[図图圖表][\s\d]*)(?![にはでをのがともやかよへ中内所给給展显顯列示是为為和与與及])\S)))/u;
const BULLET = /^[•▪■◦‣∙●]\s*/;
const NUMBERED_ITEM = /^\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)]\s/;
const ENDS_SENTENCE = /[.?!:;]["”’')\]\d,–-]*$/;
/** What a journal prints on the first page about the article rather than in it. */
const IMPRINT = /^(?:citation|(?:academic |reviewing |handling )?editors?|received|accepted|published|copyright|funding|(?:competing|conflicts? of) interests?|abbreviations|data availability(?: statement)?|correspondence|\* ?(?:e-?mail|correspondence|to whom|for correspondence|corresponding)|e-?mail|trial registration|provenance|doi):?\s/i;
/** The dates and buttons that some journals print beside the title, in the type of a heading. */
const DATED = /^(?:(?:received|revised|accepted|published(?: online)?):? (?:\d|\p{Lu}\p{Ll}+ \d)|(?:open access|check for updates)$)/iu;
const JUST_AN_ADDRESS = /^(?:doi:?\s*)?(?:https?:\/\/\S+|10\.\d{4,9}\/\S+)$/i;
/** Some publishers' fonts give their signs the codes of other letters. */
const MISCODED = new Map([["þ", "+"], ["¼", "="], ["ð", "("], ["Þ", ")"], ["=", "/"]]);
/** What more they do in the font that has only the signs. */
const MISCODED_SIGNS = new Map([...MISCODED, ["½", "["], ["\u008a", "]"], ["f", "{"], ["g", "}"], ["j", "|"]]);
const MATHS = /[=≤≥<>∑∫∏√∂∞≈∝∼→←×÷±−∈∀∃·⋅∇λσμθαβγδεφψω]/;
const MATHS_LETTER = /[\u{1d400}-\u{1d7ff}\u210e]/u;
/** Signs that hold what stands over, under or beside them, and codes for which a file does not say what they look like. */
const SPREADS = /[√∑∫∏\u0000-\u001f\uE000-\uF8FF\uFFFD]/;

/** What a footnote begins with, where the sign before it is raised. */
const SIGNED = /^(?:\d{1,2}|[*∗†‡§¶]{1,2})\s?(?:[\p{Lu}“"(]|https?:)/u;

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}]+/gu, "");
const round = (value: number, step: number) => Math.round(value / step) * step;
const near = (left: number, right: number, tolerance: number) => Math.abs(left - right) <= tolerance;
/** The name in a heading, without its number or a closing point. */
const named = (heading: string) => heading.replace(NUMBERED, "").replace(/[.:]$/, "").trim();

/** The value with the most weight. Ties go to the one met first. */
function commonest<T>(items: Iterable<readonly [T, number]>): T | undefined {
  const weights = new Map<T, number>();
  for (const [item, weight] of items) weights.set(item, (weights.get(item) ?? 0) + weight);
  let best: T | undefined;
  let most = -Infinity;
  for (const [item, weight] of weights) if (weight > most) [best, most] = [item, weight];
  return best;
}

function quantile(values: number[], at: number): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(at * sorted.length)))];
}

function grouped<K, V>(items: Iterable<V>, key: (item: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

// ── Lines ───────────────────────────────────────────────────────────────────

/** Some files store a space after a ligature: "signifi cant". */
const SPLIT_WORD = /(?<![\p{L}-])(\p{L}*(?:ffi|ffl|ff|fi|fl)) (\p{Ll}+)/gu;

/** Words that a ligature has split, whole again, where the paper has the whole word elsewhere or no word could end so. */
function mended(pages: readonly PageText[]): readonly PageText[] {
  if (!pages.some((page) => page.runs.some((run) => run.text.search(SPLIT_WORD) >= 0))) return pages;
  const known = new Set(pages.flatMap((page) => page.runs.flatMap((run) => run.text.toLowerCase().match(/\p{L}{4,}/gu) ?? [])));
  const mend = (text: string) => text.replace(SPLIT_WORD, (all, left: string, right: string) => left.length < 4 && /^f/i.test(left) || known.has((left + right).toLowerCase()) ? left + right : all);
  return pages.map((page) => ({ ...page, runs: page.runs.map((run) => { const text = mend(run.text); return text === run.text ? run : { ...run, text }; }) }));
}

/** Signs as they look on the page, in files where a plus is stored as a thorn and an equals sign as a quarter. */
function decoded(pages: readonly PageText[]): readonly PageText[] {
  const all = pages.flatMap((page) => page.runs);
  if (all.reduce((sum, run) => sum + (run.text.match(/[¼þ]/g)?.length ?? 0), 0) < 6) return pages;
  const body = commonest(all.map((run) => [run.font, run.text.length] as const));
  // A font that also has other letters or figures is not one of signs.
  const signs = new Set(all.filter((run) => /[þ¼ðÞ]/.test(run.text)).map((run) => run.font));
  for (const run of all) if (/[\p{L}\p{N}]/u.test(run.text.replace(/[þ¼ðÞ½fgj]/g, ""))) signs.delete(run.font);
  const plain = (run: TextRun): TextRun => run.font === body ? run : { ...run, text: run.text.replace(/[þ¼ðÞ=½fgj\u008a]/g, (sign) => (signs.has(run.font) ? MISCODED_SIGNS : MISCODED).get(sign) ?? sign) };
  return pages.map((page) => ({ ...page, runs: page.runs.map(plain) }));
}

/** The bar of a root, in fonts that build it from many short ones and give each the letters "ffi". */
const ROOT_BAR = /^(?:ffi|\ufb03){2,}$/;

/** Signs that TeX hangs from their top inside a line of text, which is this much of their size above the line. */
const LARGE_SIGN = /^[∑∏∫∐∪∩⊎⊕⊗⊙⊔∧∨]$/u;
const HANGS = 0.78;

/** A large sign on the line that it belongs to, and a root's sign on the line of what stands under it. TeX hangs the sign from its top, which is far above, and other files store it as "p" and its bar as "ffiffiffi". */
function rooted(pages: readonly PageText[]): readonly PageText[] {
  return pages.map((page) => {
    const bars = page.runs.filter((run) => ROOT_BAR.test(run.text.trim()));
    if (!bars.length && !page.runs.some((run) => run.text.trim() === "√" || LARGE_SIGN.test(run.text.trim()))) return page;
    const runs = page.runs.filter((run) => !bars.includes(run));
    for (const [at, sign] of runs.entries()) {
      if (!LARGE_SIGN.test(sign.text.trim())) continue;
      const line = runs.slice(Math.max(0, at - 4), at + 9).find((run) => run !== sign && run.text.trim() !== "" && run.size > 0.86 * sign.size && near(run.y - sign.y, HANGS * sign.size, 0.06 * sign.size) && Math.abs(run.x - sign.x) < 8 * sign.size + run.width);
      if (line) runs[at] = { ...sign, y: line.y };
    }
    for (const [at, sign] of runs.entries()) {
      if (sign.text.trim() !== "√") continue;
      const under = runs.slice(at + 1, at + 4).find((run) => run.text.trim() !== "");
      if (under && near(under.x, sign.x + sign.width, 0.35 * sign.size) && under.y - sign.y > 0.3 * under.size && under.y - sign.y < 1.6 * sign.size) runs[at] = { ...sign, y: under.y, size: under.size };
    }
    for (const bar of bars) {
      const sign = runs.find((run) => run.font === bar.font && run.text.trim() === "p" && near(run.x + run.width, bar.x, 0.3 * run.size) && near(run.y, bar.y, 0.3 * run.size));
      if (!sign) continue;
      runs.splice(runs.indexOf(sign), 1);
      const under = runs.findIndex((run) => run.text.trim() !== "" && run.x > bar.x - 0.3 * bar.size && run.x < bar.x + bar.width && run.y > bar.y - 1 && run.y - bar.y < 1.6 * bar.size);
      if (under >= 0) runs.splice(under, 0, { ...sign, text: "√", y: runs[under]!.y, size: runs[under]!.size });
    }
    return { ...page, runs };
  });
}

/** Letters that a formula has from the mathematical alphabets, as the plain letters they are: a screen reader says those, and every font has them. */
function plainLetters(pages: readonly PageText[]): readonly PageText[] {
  return pages.map((page) => page.runs.some((run) => MATHS_LETTER.test(run.text)) ? { ...page, runs: page.runs.map((run) => ({ ...run, text: run.text.replace(new RegExp(MATHS_LETTER, "gu"), (letter) => letter.normalize("NFKC")) })) } : page);
}

/** Accents that a file draws as signs of their own, over or under a letter, and what makes each a part of that letter. */
const ACCENTS: Record<string, string> = { "`": "\u0300", "´": "\u0301", "ˆ": "\u0302", "˜": "\u0303", "¯": "\u0304", "˘": "\u0306", "˙": "\u0307", "¨": "\u0308", "˚": "\u030a", "˝": "\u030b", "ˇ": "\u030c", "¸": "\u0327", "˛": "\u0328" };
const ACCENT = "[`´ˆ˜¯˘˙¨˚˝ˇ¸˛\\u0300-\\u036f]";
/** TeX draws the accent first, others draw the letter first. */
const ACCENT_FIRST = new RegExp(`(${ACCENT})$`, "u");
const LETTER_FIRST = new RegExp(`^\\s?(${ACCENT})`, "u");

/** Words that can follow a name that ends in an accent. */
const AFTER_NAMES = new Set(["and", "of", "in", "to", "the", "for", "with", "et", "de", "der", "von", "und", "is", "was"]);

const joined = (letter: string, accent: string) => (({ ı: "i", ȷ: "j" })[letter] ?? letter).concat(ACCENTS[accent] ?? accent).normalize("NFC");

/** "Mu¨ller" and "Popovi´c" with their letters whole again. An accent belongs to the letter it is drawn over: the run after it, or after the letter, begins further back than the last one ended. */
function accented(pages: readonly PageText[]): readonly PageText[] {
  return pages.map((page) => {
    if (!page.runs.some(({ text }) => ACCENT_FIRST.test(text) || LETTER_FIRST.test(text) || text.startsWith("~") || text === "_")) return page;
    const runs: TextRun[] = [];
    for (const run of page.runs) {
      const last = runs.at(-1);
      const size = Math.max(run.size, last?.size ?? 0);
      const back = last ? last.x + last.width - run.x : 0;
      if (last && back < 1.2 * size && Math.abs(run.y - last.y) < 0.6 * size) {
        // A dot over a letter can be stored as "_", which no line has so high.
        const before = ACCENT_FIRST.exec(last.text)?.[1] ?? (last.text === "_" && run.y - last.y > 0.15 * size ? "˙" : undefined);
        const [own, letter] = /^\p{L}/u.exec(run.text) ? [run.text, String.fromCodePoint(run.text.codePointAt(0)!)] : [];
        if (before && own && back > 0.15 * size) {
          const kept = last.text.slice(0, -1);
          // The accent had a run to itself, higher than the line.
          if (kept.trim()) runs[runs.length - 1] = { ...last, text: kept }; else runs.pop();
          runs.push({ ...run, text: joined(letter!, before) + own.slice(letter!.length) });
          continue;
        }
        // A small "~" above a letter is an accent too.
        const [sign, after] = LETTER_FIRST.exec(run.text) ?? (/^~\s*$/.test(run.text) && run.size < 0.75 * last.size && last.y - run.y > 0.2 * last.size ? [run.text, "˜"] : []);
        const [under] = /\p{L}$/u.exec(last.text) ?? [];
        if (after && under && (back > 0.15 * size || !(after in ACCENTS))) {
          runs[runs.length - 1] = { ...last, text: last.text.slice(0, -under.length) + joined(under, after) };
          // The space that often follows such an accent is not one between words, unless a word begins there.
          const rest = run.text.slice(sign!.length).replace(/^\s(?=\p{Ll})/u, (space) => AFTER_NAMES.has(/^\s(\p{Ll}{2,})\s/u.exec(run.text.slice(sign!.length))?.[1] ?? "") ? space : "");
          if (rest) runs.push({ ...run, text: rest });
          continue;
        }
      }
      runs.push(run);
    }
    return { ...page, runs };
  });
}

/** Runs that follow each other on one baseline, with the small letters above and below it. */
function linesOf(runs: readonly TextRun[]): Line[] {
  const groups: Array<{ runs: TextRun[]; y: number; size: number; right: number }> = [];
  let space = false;
  for (const run of runs) {
    // The sign for a letter, behind the name of an author to write to.
    if (run.text.trim() === "✉") continue;
    if (!run.text.trim()) { space ||= run.text !== ""; continue; }
    if (run.size < 1) continue;
    const spaced = space && !run.text.startsWith(" ") ? { ...run, text: ` ${run.text}` } : run;
    space = false;
    const group = groups.at(-1);
    const right = run.x + run.width;
    if (group) {
      const height = Math.max(group.size, run.size);
      const gap = run.x - group.right;
      const alike = near(run.size, group.size, height * 0.14);
      const rise = group.y - run.y;
      const last = group.runs.at(-1)!;
      // What stands under the upper part of a fraction, and what goes on there, may be lower than an index.
      const over = group.y - last.y;
      const under = last.size < 0.86 * group.size && (over < -0.5 * group.size || (over > 0.12 * group.size && gap < -0.3 * run.size));
      // Small letters may sit above or below, one over the other; the rest share a baseline.
      const level = alike ? Math.abs(rise) <= 0.2 * height
        : run.size < group.size ? rise < 0.8 * height && rise > (under ? -0.9 : -0.5) * height
          : -rise < 0.8 * height && -rise > -0.5 * height;
      // The index of an index, as under the root in a fraction, stands lower than any index of the line itself.
      const nested = run.size < 0.86 * last.size && last.size < 0.86 * group.size && Math.abs(run.y - last.y) < 0.5 * last.size && Math.abs(gap) < 0.3 * last.size;
      // A section's number may stand further from its name than two cells of a table do from each other.
      const names = group.runs.length === 1 && alike && level && run.font === last.font && SECTION_NUMBER.test(last.text.trim()) && /^\s?\p{Lu}/u.test(run.text);
      if (nested || (level && gap < (names ? 2.4 : CELL_GAP) * height && gap > (alike ? -0.8 : -4) * height)) {
        group.runs.push(spaced);
        group.right = Math.max(group.right, right);
        if (run.size > group.size) { group.size = run.size; group.y = run.y; }
        continue;
      }
    }
    groups.push({ runs: [spaced], y: run.y, size: run.size, right });
  }
  return groups.map((group) => lineOf(group.runs));
}

/** What can stand in a fraction that is read as "a/b", with no doubt where its parts end. */
const PLAIN_PART = /^[\p{L}\p{M}\p{N}√.]+$/u;
/** A letter or a closing sign, which can have an index and a power that stand over each other. */
const CAN_HAVE_BOTH = /[\p{L}\p{N})\]}|‖⟩]$/u;

/** Where a small fraction inside a line has its first run under the bar: small letters that stand over others, with nothing on their left that both could belong to. */
function fractionsOf(runs: readonly TextRun[], y: number, size: number): ReadonlySet<number> {
  const out = new Set<number>();
  const small = (run: TextRun | undefined, side: "over" | "under") => run !== undefined && run.size < size * 0.86 && (side === "over" ? run.y < y - 0.12 * size : run.y > y + 0.06 * size);
  for (const [at, run] of runs.entries()) {
    if (!small(run, "under") || !small(runs[at - 1], "over")) continue;
    let [from, to] = [at - 1, at + 1];
    while (small(runs[from - 1], "over")) from -= 1;
    while (small(runs[to], "under")) to += 1;
    const [over, under] = [runs.slice(from, at), runs.slice(at, to)];
    const [[left, right], [start, end]] = [over, under].map((part) => [Math.min(...part.map((one) => one.x)), Math.max(...part.map((one) => one.x + one.width))]) as [[number, number], [number, number]];
    const before = runs[from - 1];
    const based = before !== undefined && CAN_HAVE_BOTH.test(before.text) && Math.min(left, start) - before.x - before.width < 0.2 * before.size;
    if (!based && near((left + right) / 2, (start + end) / 2, 0.25 * size) && [over, under].every((part) => PLAIN_PART.test(part.map((one) => one.text.trim()).join("")))) out.add(at);
  }
  return out;
}

function lineOf(runs: TextRun[]): Line {
  const size = commonest(runs.map((run) => [run.size, run.text.trim().length] as const))!;
  const main = runs.filter((run) => run.size >= size * 0.86);
  const y = commonest(main.map((run) => [run.y, run.text.length] as const))!;
  const line: Line = { text: "", x: Math.min(...runs.map((run) => run.x)), right: Math.max(...runs.map((run) => run.x + run.width)), y, size, font: "", uniform: true, raised: [], lowered: [] };
  const fractions = fractionsOf(runs, y, size);
  let end: number | undefined;
  for (const [at, run] of runs.entries()) {
    // An index and a power on one letter also share a place. Those are read well enough one after the other.
    const [base, over] = [runs[at - 2], runs[at - 1]];
    if (fractions.has(at)) line.text += "/";
    else if (over && over.x + over.width - run.x > 0.3 * run.size && Math.abs(over.y - run.y) > 0.35 * size && !(base && CAN_HAVE_BOTH.test(base.text) && base.size > over.size * 1.1 && over.x - base.x - base.width < 0.2 * base.size)) line.piled = true;
    if (end !== undefined && !/[ √]$/.test(line.text) && (run.x - end > SPACE_GAP * run.size || run.text.startsWith(" "))) line.text += " ";
    const from = line.text.length;
    line.text += run.text.trim().replace(/\s+/g, " ");
    const small = run.size < size * 0.86;
    if (small && run.y < y - 0.12 * size) line.raised.push([from, line.text.length]);
    else if (small && run.y > y + 0.06 * size) line.lowered.push([from, line.text.length]);
    end = run.text.endsWith(" ") ? -Infinity : run.x + run.width;
  }
  const worded = main.filter((run) => /\p{L}{2}/u.test(run.text));
  line.font = commonest((worded.length ? worded : main).map((run) => [run.font, run.text.length] as const))!;
  line.uniform = worded.every((run) => run.font === line.font);
  const tallest = Math.max(size, ...runs.filter((run) => near(run.y, y, 0.02 * size) && /\p{L}{3}/u.test(run.text)).map((run) => run.size));
  if (tallest > size) line.tallest = tallest;
  return line;
}

// ── The document as a whole ─────────────────────────────────────────────────

/**
 * Takes out running heads, page numbers and stamps: whatever stands outside the
 * area the text fills on the other pages, or says the same thing in the same
 * place on several of them.
 */
function withoutFurniture(pages: Array<{ page: PageText; lines: Line[] }>, body: Body): void {
  const zone = ({ height }: PageText, line: Line) => line.y < height * 0.1 ? "top" : line.y > height * 0.9 ? "foot" : undefined;
  const key = (page: PageText, line: Line) => `${zone(page, line)} ${letters(line.text).slice(0, 60)}`;
  const seen = new Map<string, Set<number>>();
  for (const { page, lines } of pages) {
    for (const line of lines) if (zone(page, line)) seen.set(key(page, line), (seen.get(key(page, line)) ?? new Set()).add(page.number));
  }
  const enough = Math.max(2, Math.min(3, Math.ceil(pages.length * 0.25)));
  // With wide margins a running head stands lower down, but always at the same height.
  const place = (line: Line) => `${Math.round(line.y)} ${letters(line.text).slice(0, 60)}`;
  const placed = new Map<string, number>();
  for (const { page, lines } of pages) for (const one of new Set(lines.filter((line) => (line.y < page.height * 0.14 || line.y > page.height * 0.86) && letters(line.text).length > 4).map(place))) placed.set(one, (placed.get(one) ?? 0) + 1);
  const text = pages.map(({ lines }) => lines.filter((line) => isLong(line) && near(line.size, body.size, body.size * 0.07) && /\p{Ll}{3}/u.test(line.text)))
    .filter((lines) => lines.length > 12);
  // The first page has a title above its text, so it says nothing about where text starts.
  const first = quantile(text.slice(1).map((lines) => Math.min(...lines.map((line) => line.y))), 0.2);
  const last = quantile(text.map((lines) => Math.max(...lines.map((line) => line.y))), 0.8);
  for (const entry of pages) {
    // A line of the text has another one at its usual distance. A running head stands apart, or in letters of its own.
    const goesOn = (line: Line) => isLong(line) && near(line.size, body.size, body.size * 0.07) && line.font === body.font && entry.lines.some((other) => {
      const step = line.y < entry.page.height / 2 ? other.y - line.y : line.y - other.y;
      return step > 0.8 * line.size && step < 1.6 * line.size && other.font === line.font && near(other.size, line.size, 0.3) && near(other.x, line.x, 2 * line.size) && isLong(other);
    });
    // The last line of a reference may be all numbers, "47: 909–919.", but it stands right under the rest of it.
    const endsEntry = (line: Line) => /^\d[\d\s:.,–-]*\.$/.test(line.text) && entry.lines.some((other) => {
      const step = line.y - other.y;
      return step > 0.8 * line.size && step < 1.6 * line.size && other.font === line.font && near(other.size, line.size, 0.3) && isLong(other) && line.x > other.x - 2 * line.size && line.x < other.right;
    });
    entry.lines = entry.lines.filter((line) => {
      if (CAPTION.test(line.text)) return true;
      if ((placed.get(place(line)) ?? 0) > 2) return false;
      if (!zone(entry.page, line)) return true;
      const repeated = (seen.get(key(entry.page, line))?.size ?? 0) >= enough;
      const heading = !repeated && (line.size > body.size * 1.1 || MAIN.test(named(line.text)));
      if (last !== undefined && line.y > last + 1.6 * body.size && !heading && (repeated || !goesOn(line))) return false;
      if (first !== undefined && entry.page.number > 1 && line.y < first - 1.6 * body.size && !heading && (repeated || !goesOn(line))) return false;
      const words = letters(line.text);
      if (!words || /^(?:page|of|pageof|[ivxl]+)$/.test(words)) return isLong(line) || endsEntry(line);
      return !repeated;
    });
  }
}

/** Whether a line is as long as those that a paragraph fills. A Chinese or Japanese letter is as wide as two of the others. */
const isLong = ({ text }: Line) => text.length > 24 || (text.length > 12 && UNSPACED_WORDS.test(text));

/** Where the columns of text stand on one page, or on `several`, whose lines say nothing about each other's height. */
function columnsOf(lines: readonly Line[], body: Body, several = false): Column[] {
  const text = lines.filter((line) => near(line.size, body.size, body.size * 0.08) && isLong(line));
  if (text.length < 6) return [];
  const groups: Line[][] = [];
  for (const line of [...text].sort((a, b) => a.x - b.x)) {
    const group = groups.at(-1);
    if (group && line.x - group.at(-1)!.x < 4 * body.size) group.push(line);
    else groups.push([line]);
  }
  const columns: Array<Column & { lines: number }> = [];
  let last: Line[] = [];
  for (const group of groups) {
    if (group.length < Math.max(3, text.length * 0.12)) continue;
    // Captions and headings that run across every column say nothing about where this one ends.
    const usual = quantile(group.map((line) => line.right - line.x), 0.5)!;
    const own = group.filter((line) => line.right - line.x < 1.4 * usual);
    const left = Math.min(commonest(group.map((line) => [round(line.x, 1), 1] as const))!, quantile(group.map((line) => line.x), 0.05)!);
    const column = { left, right: quantile(own.map((line) => line.right), 0.9)!, lines: group.length };
    const before = columns.at(-1);
    if (!before || column.left >= before.right - body.size) columns.push(column);
    else {
      // Below wide text, such as an abstract, there may be columns that begin where it does.
      const wide = Math.max(...last.filter((line) => line.right > column.left).map((line) => line.y));
      const [first, second] = [last, group].map((lines) => lines.filter((line) => line.y > wide));
      if (!several && first!.length > 3 && second!.length > 3) {
        before.right = Math.max(...first!.map((line) => line.right));
        columns.push(column);
      // Indented text is not a column of its own.
      } else if (column.lines > before.lines) before.right = Math.max(before.right, column.right);
    }
    last = group;
  }
  return columns.map(({ left, right }) => ({ left, right }));
}

function columnOf(line: Line, columns: readonly Column[]): number {
  const covers = columns.map((column) => Math.max(0, Math.min(line.right, column.right) - Math.max(line.x, column.left)));
  if (covers.filter((cover, at) => cover > 0.12 * (columns[at]!.right - columns[at]!.left)).length > 1) return ACROSS;
  const best = covers.indexOf(Math.max(...covers));
  if (covers[best]! > 0) return best;
  return columns.length ? MARGIN : 0;
}

/** Finds figures that stand beside the text of their own column, so that the two are not read across. */
function readWraps(lines: readonly Line[], columns: readonly Column[], body: Body): void {
  for (const [at, column] of columns.entries()) {
    const own = lines.filter((line) => columnOf(line, columns) === at);
    const width = column.right - column.left;
    const atLeft = (line: Line) => line.x < column.left + 3 * body.size;
    const text = own.filter((line) => near(line.size, body.size, body.size * 0.07) && line.text.length > 12);
    for (const caption of own) {
      if (caption.room || !captionLabel(caption.text)) continue;
      const middle = (caption.x + caption.right) / 2;
      const onRight = middle > column.left + 0.6 * width;
      // On the left a short caption may also stand above a table. One beside text goes on below itself.
      if (!onRight && (middle > column.left + 0.4 * width || !own.some((line) => line !== caption && near(line.x, caption.x, 0.3 * line.size) && line.y > caption.y && line.y - caption.y < 1.5 * line.size))) continue;
      // The text keeps to its side between one line that fills the column and the next.
      const full = text.filter((line) => atLeft(line) && line.right > (onRight ? caption.x : caption.right + 4 * body.size)).map((line) => line.y);
      const last = Math.max(-Infinity, ...full.filter((y) => y < caption.y));
      // The paragraph above such a figure may end in a short line. That one is still text.
      const tail = onRight ? undefined : text.find((line) => atLeft(line) && line.y > last && line.y - last < 1.5 * body.size && line.y < caption.y - 1.5 * body.size);
      const [from, to] = [tail?.y ?? last, Math.min(Infinity, ...full.filter((y) => y > caption.y))];
      const between = (line: Line) => line.y > from && line.y < to;
      const beside = text.filter((line) => between(line) && (onRight ? atLeft(line) : line.x > caption.right && line.right > column.left + 0.8 * width));
      if (beside.length < 4) continue;
      const edge = onRight ? Math.max(...beside.map((line) => line.right)) : Math.min(...beside.map((line) => line.x));
      const aside = own.filter((line) => between(line) && (onRight ? line.x > edge : line.right < edge));
      const spare = onRight ? { left: edge + 2, right: Math.max(column.right, ...aside.map((line) => line.right)) } : { left: Math.min(column.left, ...aside.map((line) => line.x)), right: edge - 2 };
      for (const line of aside) Object.assign(line, { room: spare, aside: true });
      const room = onRight ? { left: column.left, right: edge } : { left: edge, right: column.right };
      for (const line of own) if (between(line) && !line.aside) line.room = room;
    }
  }
}

// ── Blocks ──────────────────────────────────────────────────────────────────

/** "7.1 AdaMax", right under "7 Extensions" with no text between them. */
function isPartOf(below: string, above: string): boolean {
  const number = /^((?:\d{1,2}|[A-Z])(?:\.\d{1,2}){0,2})\.?\s+\p{Lu}/u.exec(above)?.[1];
  return number !== undefined && below.startsWith(`${number}.`) && /^\d/.test(below.slice(number.length + 1)) && FIRMLY_NUMBERED.test(below);
}

/** Whether `line` begins a new block after `last`, in the same column. */
function breaks(block: readonly Line[], line: Line, column: Column | undefined, { body, pitch, justified }: Setting): boolean {
  const last = block.at(-1)!;
  const step = line.y - last.y;
  const size = Math.max(line.size, last.size);
  // A row of cells, or a formula drawn in pieces.
  if (step < 0.45 * size) return false;
  const [tall, above] = [line.tallest ?? line.size, last.tallest ?? last.size];
  if (step > Math.max(pitch * 1.32, 1.5) * size || (!near(line.size, last.size, size * 0.07) && !near(tall, above, tall * 0.07))) return true;
  const ended = ENDS_SENTENCE.test(last.text);
  if ((ended && CAPTION.test(line.text)) || BULLET.test(line.text) || isPartOf(line.text, last.text)) return true;
  if (!column) return false;
  // How far each line is from the edges it is set between.
  const inset = (one: Line) => one.x - (one.room ?? column).left;
  const { left: start, right: end } = last.room ?? column;
  // A line in its own font above ordinary text is a heading. One inside a paragraph is only emphasis.
  const apart = (one: Line) => one.uniform && one.font !== body.font;
  if (apart(last) !== apart(line) || (apart(last) && last.font !== line.font)) {
    if (block.every((one) => apart(one) === apart(last)) && (step > 1.12 * pitch * size || last.right < end - 1.5 * size)) return true;
  }
  const left = Math.min(...block.map(inset), 4 * size);
  const indent = inset(line) - left;
  if (ended && indent > 0.7 * size && indent < 4.5 * size && near(inset(last), left, 0.5 * size)) return true;
  const short = last.right < end - (justified ? 1.2 * size : 0.22 * (end - start));
  return ended && short && near(inset(line), left, 0.5 * size) && block.length > 1 && /^[\p{Lu}\d“"(]/u.test(line.text);
}

function draftsOf(lines: readonly Line[], columns: readonly Column[], setting: Setting): Draft[] {
  let wide: Line | undefined;
  const placed = [...lines].sort((a, b) => a.y - b.y).map((line) => {
    let column = line.aside ? MARGIN : columnOf(line, columns);
    // The last line of a block that crosses the columns is often short enough to fit in the first.
    const step = wide ? (line.y - wide.y) / line.size : 0;
    if (column === 0 && wide && step > 0.8 && step < setting.pitch * 1.2 && near(line.size, wide.size, 0.07 * line.size) && Math.abs(line.x - wide.x) < 2 * line.size
      && !lines.some((other) => near(other.y, line.y, 0.3 * line.size) && other.x > columns[0]!.right)) column = ACROSS;
    if (column === ACROSS) wide = line;
    return { line, column };
  });
  const drafts: Draft[] = [];
  for (const [column, stream] of grouped(placed, (entry) => entry.column)) {
    // Wide text has edges of its own: an abstract is often set in from the columns below it.
    const place = column >= 0 ? columns[column] : column === ACROSS ? { left: Math.min(...stream.map(({ line }) => line.x)), right: commonest(stream.map(({ line }) => [round(line.right, 2), 1] as const))! } : undefined;
    let open: Draft | undefined;
    for (const { line } of stream.sort((a, b) => near(a.line.y, b.line.y, 0.3 * Math.min(a.line.size, b.line.size)) ? a.line.x - b.line.x : a.line.y - b.line.y)) {
      if (open && !breaks(open.lines, line, place, setting)) open.lines.push(line);
      else drafts.push(open = { lines: [line], column });
    }
  }
  return drafts;
}

const top = (draft: Draft) => Math.min(...draft.lines.map((line) => line.y - line.size * 0.85));
const foot = (draft: Draft) => Math.max(...draft.lines.map((line) => line.y + line.size * 0.25));
const words = (draft: Draft) => draft.lines.map((line) => line.text).join(" ");
const alive = (draft: Draft) => draft.lines.length > 0;

/** The number an entry of a list of references begins with. */
const entryNumber = (line: Line | undefined) => Number(/^\[?(\d{1,3})[\].](?:\s+\S|$)/.exec(line?.text ?? "")?.[1]);

/** Where the entries under such a heading may begin. In the next column they stand level with it, give or take the height of its letters. */
const startOf = (heading: Draft) => top(heading) - 3;

/** A list of references may fill the foot of a page in every column, below text that does the same: its numbers go on beside its heading. */
function headsEveryColumn(heading: Draft, drafts: readonly Draft[]): boolean {
  if (heading.column < 0 || !REFERENCES.test(named(words(heading)))) return false;
  const below = drafts.filter((draft) => draft.column === heading.column && top(draft) > top(heading)).sort((a, b) => top(a) - top(b));
  let next = 1;
  for (const line of below.flatMap((draft) => draft.lines)) if (entryNumber(line) === next) next += 1;
  const beside = drafts.filter((draft) => draft.column === heading.column + 1);
  return next > 1 && beside.some((draft) => top(draft) < startOf(heading)) && beside.some((draft) => top(draft) >= startOf(heading) && entryNumber(draft.lines[0]) === next);
}

/** Whether a box in type of its own fills the top or the foot of every column, with the text of the paper below or above it. */
function readPanel(drafts: readonly Draft[], body: Body): ReadonlySet<Draft> | undefined {
  // A heading of the text has type of its own as well.
  const own = (draft: Draft) => words(draft).length > 60 && draft.lines.some((line) => isLong(line)) && !near(sizeOf(draft), body.size, 0.3);
  const placed = drafts.filter((draft) => draft.column >= 0);
  const last = Math.max(-Infinity, ...placed.filter(own).map(foot));
  const first = Math.min(Infinity, ...placed.filter(own).map(top));
  const text = placed.filter((draft) => !own(draft) && isBody(draft, body) && words(draft).length > 60);
  const onTop = text.length > 0 && Math.min(...text.map(top)) > last - 2;
  if (!onTop && !(text.length > 0 && Math.max(...text.map(foot)) < first + 2)) return undefined;
  const lowest = Math.max(...text.map(foot));
  // The title of a box at the foot stands above it, too short to be told by its type.
  const begins = Math.min(first, ...placed.filter((draft) => foot(draft) <= first + 2 && first - foot(draft) < 2 * body.size && top(draft) > lowest + body.size).map(top));
  const panel = placed.filter((draft) => onTop ? foot(draft) <= last : top(draft) >= begins);
  return new Set(panel.map((draft) => draft.column)).size > 1 && panel.reduce((sum, draft) => sum + words(draft).length, 0) > 400 ? new Set(panel) : undefined;
}

/** Down each column in turn, with whatever crosses all of them between. */
function inReadingOrder(drafts: Draft[], columns: readonly Column[], body: Body): Draft[] {
  const list = drafts.find((draft) => headsEveryColumn(draft, drafts));
  const panel = list || drafts.some((draft) => draft.column === ACROSS) ? undefined : readPanel(drafts, body);
  if (panel) {
    const [boxed, rest] = [drafts.filter((draft) => panel.has(draft)), drafts.filter((draft) => !panel.has(draft))];
    const onTop = Math.min(...boxed.map(top)) < Math.min(...rest.filter((draft) => draft.column >= 0).map(top));
    return (onTop ? [boxed, rest] : [rest.filter((draft) => draft.column >= 0), boxed, rest.filter((draft) => draft.column < 0)]).flatMap((part) => downColumns(part, columns));
  }
  return downColumns(drafts, columns, list);
}

/** The column in which something is read that crosses some columns while text runs on beside it in another. */
function columnBeside(wide: Draft, drafts: readonly Draft[], columns: readonly Column[]): number | undefined {
  const [from, to] = [Math.min(...wide.lines.map((line) => line.x)), Math.max(...wide.lines.map((line) => line.right))];
  const crossed = new Set(columns.flatMap(({ left, right }, column) => right > from + 2 && left < to - 2 ? [column] : []));
  const single = drafts.filter((draft) => draft.column >= 0);
  const level = (draft: Draft) => draft.lines.some((line) => line.y > top(wide) - line.size && line.y < foot(wide) + 0.5 * line.size) && top(draft) < foot(wide) && foot(draft) > foot(wide);
  if (crossed.size < 2 || !single.some((draft) => !crossed.has(draft.column) && level(draft))) return undefined;
  const above = single.some((draft) => crossed.has(draft.column) && top(draft) < top(wide));
  return above ? Math.max(...crossed) : Math.min(...crossed);
}

function downColumns(drafts: Draft[], columns: readonly Column[], list?: Draft): Draft[] {
  const placed = new Map(drafts.flatMap((draft) => { const column = draft.column === ACROSS && draft !== list ? columnBeside(draft, drafts, columns) : undefined; return column === undefined ? [] : [[draft, column] as const]; }));
  const columnFor = (draft: Draft) => placed.get(draft) ?? draft.column;
  const across = drafts.filter((draft) => columnFor(draft) === ACROSS || draft === list).sort((a, b) => top(a) - top(b));
  const band = (draft: Draft) => across.filter((wide) => (wide === list ? startOf(wide) : top(wide)) < top(draft)).length;
  const bands = grouped(drafts.filter((draft) => columnFor(draft) >= 0 && draft !== list), band);
  const out: Draft[] = [];
  for (let at = 0; at <= across.length; at += 1) {
    out.push(...(bands.get(at) ?? []).sort((a, b) => columnFor(a) - columnFor(b) || top(a) - top(b)));
    if (across[at]) out.push(across[at]!);
  }
  return [...out, ...drafts.filter((draft) => draft.column === MARGIN).sort((a, b) => top(a) - top(b))];
}

// ── What a block is ─────────────────────────────────────────────────────────

/** The size most of a block is set in: a drawing may begin with one large letter. */
const sizeOf = (draft: Draft) => draft.lines.length === 1 ? draft.lines[0]!.size : commonest(draft.lines.map((line) => [line.size, line.text.length] as const))!;
const isBody = (draft: Draft, body: Body) => near(sizeOf(draft), body.size, body.size * 0.07);

/** Lines side by side, as in the rows of a table or the labels of a drawing. A formula can break one line of a paragraph into pieces, not many. */
function isGrid(draft: Draft): boolean {
  let [beside, rows, parted] = [0, 1, 0];
  for (const [at, line] of draft.lines.entries()) {
    if (at === 0) continue;
    const joined = Math.abs(line.y - draft.lines[at - 1]!.y) < 0.75 * line.size;
    if (!joined) { rows += 1; continue; }
    beside += 1;
    if (at === 1 || Math.abs(draft.lines[at - 1]!.y - draft.lines[at - 2]!.y) >= 0.75 * line.size) parted += 1;
  }
  return beside > 0 && beside >= draft.lines.length * 0.25 && parted >= rows * 0.25;
}

/** How much of a text is ordinary words. */
function wording(text: string): { count: number; share: number } {
  const { spaced, unspaced } = wordsOf(text);
  const count = unspaced + spaced.filter((token) => /^[(“"‘[]*\p{L}[\p{Ll}’'-]{2,}[.,;:?!)”"’\]]*$/u.test(token)).length;
  return { count, share: count ? count / (unspaced + spaced.length) : 0 };
}

/** Running text, as opposed to labels and cells. */
function isProse(draft: Draft, body: Body): boolean {
  if (!isBody(draft, body) || isGrid(draft)) return false;
  const text = words(draft);
  const { count, share } = wording(text);
  return text.length > 70 && count > 7 && share > 0.36;
}

/** The words of a block with a space around letters above or below the line: a raised T behind QK does not make a word with it. */
const spread = (draft: Draft) => draft.lines.map(({ text, raised, lowered }) => [...raised, ...lowered].sort((a, b) => b[0] - a[0]).reduce((out, [from, to]) => `${out.slice(0, from)} ${out.slice(from, to)} ${out.slice(to)}`, text)).join(" ");

/** A displayed formula, or a piece of one: signs and single letters, hardly a word. */
function isEquation(draft: Draft): boolean {
  const text = words(draft);
  // A tall bracket or bar is drawn in pieces, each a line of its own here.
  if (draft.lines.filter((line) => /[\p{L}\p{N}]/u.test(line.text)).length > 9 || text.length > 260) return false;
  const { count, share } = wording(text);
  return MATHS.test(text) ? share < 0.34 && count < 9 : count === 0 && text.length < 24 && !/\p{L}{3}|\d{4}/u.test(spread(draft));
}

/** A number, and the type of the paper's main headings: what stands behind it may be a formula, as in "5. H → γγ channel". Where those are the capitals of the text, the parts of a section are in smaller ones. */
function isLikeTheOthers(draft: Draft, text: string, { heads }: Body): boolean {
  if (!heads || draft.lines.length > 2 || !NUMBERED.test(text) || /[,;.]$/.test(text)) return false;
  return heads.capitals ? text === text.toUpperCase() && /\p{Lu}{3}/u.test(text) && draft.lines.every((line) => line.font === heads.font)
    : /\p{L}{4}/u.test(text) && draft.lines.every((line) => line.uniform && styleOf(line) === heads.style);
}

function looksLikeHeading(draft: Draft, body: Body): boolean {
  const text = words(draft);
  if (draft.lines.length > 4 || text.length > 170 || (text.length < 3 && !MAIN.test(text)) || !/\p{L}{2}/u.test(text) || isGrid(draft)) return false;
  if (MAIN.test(named(text)) || isLikeTheOthers(draft, text, body)) return true;
  // A section can be called "SQuAD v1.1". Behind its number that is no formula.
  if (isEquation(draft) || (text.length > 40 && !/\s/.test(text)) || /@|https?:/.test(text) || (text !== text.toUpperCase() && wording(text).share < 0.25 && !FIRMLY_NUMBERED.test(text))) return false;
  if (/[,;，、；：。]$/.test(text) || (/\.$/.test(text) && !NUMBERED.test(text)) || /^(?:[a-z]|[^\p{L}\p{N}“"‘'«¿¡[§])/u.test(text)) return false;
  // One point of a list, or a sentence with the number of its source behind it.
  if (BULLET.test(text) || /\p{L}{2}\.\d[\d,–-]*$/u.test(text)) return false;
  // Several sentences in a type of their own are something quoted.
  if ((text.match(/\p{Ll}{3}[.!?]["”’]?\s+\p{Lu}/gu)?.length ?? 0) > 1) return false;
  const size = sizeOf(draft);
  return size > body.size * 1.07 || (size > body.size * 0.94 && draft.lines.every((line) => line.uniform && line.font !== body.font));
}

/** Whether `draft` is one more paragraph in the type of the one right above it: a box can have type of its own for all its text. */
const goesOnBelow = (above: Draft | undefined, draft: Draft) => above?.kind === "paragraph" && above.column === draft.column && words(above).length > 120 && styleOf(above.lines.at(-1)!) === styleOf(draft.lines[0]!) && top(draft) - foot(above) < sizeOf(draft);

/** One line at the right edge of its column, as the name under a motto is. */
function isAtTheRight({ lines, column }: Draft, columns: readonly Column[]): boolean {
  const { left, right } = columns[column] ?? { left: -Infinity, right: Infinity };
  return lines.length === 1 && lines[0]!.right > right - 3 && lines[0]!.x > left + 0.4 * (right - left);
}

const styleOf = (line: Line) => `${round(line.size, 0.5)} ${line.font} ${line.text === line.text.toUpperCase() ? "capitals" : ""}`;

/** What the main headings of this paper look like, judged by the ones every paper has. */
interface HeadingStyle { style?: string; size: number; roman: boolean }

function headingLevel(draft: Draft, main: HeadingStyle): 1 | 2 | 3 {
  const text = words(draft);
  const number = NUMBERED.exec(text);
  const { size } = draft.lines[0]!;
  // Where sections are I, II and III, their parts are A, B and C.
  if (number && !number[3]) return Math.min(3, (number[2]?.split(".").length ?? 1) + (main.roman && /^[A-HJ-UWYZ]$/.test(number[1]!) ? 1 : 0)) as 1 | 2 | 3;
  if (number || styleOf(draft.lines[0]!) === main.style || size > main.size * 1.04) return 1;
  return MAIN.test(named(text)) && size > main.size * 0.9 ? 1 : 2;
}

function captionLabel(text: string): string | undefined {
  const match = CAPTION.exec(text);
  if (!match) return undefined;
  const name = match[1]!.replace(/\.$/, "").toLowerCase().replace(/^fig$|^[図图圖]$/, "figure").replace(/ fig$/, " figure").replace(/^表$/, "table");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${match[2]}`;
}

// ── The first page ──────────────────────────────────────────────────────────

/** Names in a row, with only room between them, get a comma. The letters of the ORCID sign behind a name go. */
function nameLine(line: Line, next: Line | undefined): Line {
  const [out, seen] = [{ ...line, text: "" }, [0]];
  for (let at = 0; at < line.text.length; at++) {
    const sign = /\p{Ll}$/u.test(line.text.slice(0, at)) && /^ID(?!\p{L})/u.test(line.text.slice(at));
    if (!sign) out.text += line.text[at];
    seen.push(out.text.length);
    if (sign) seen.push(out.text.length), at++;
  }
  if (next && near(next.y, line.y, 0.3 * line.size) && next.x > line.right && /\p{L}[\d*∗†‡§]*$/u.test(out.text) && /^\p{Lu}/u.test(next.text)) out.text += ",";
  const moved = (spans: Line["raised"]) => spans.map(([start, end]): [number, number] => [seen[start]!, seen[end]!]);
  return { ...out, raised: moved(line.raised), lowered: moved(line.lowered) };
}

/** Finds the title, and gives what stands between it and the first section to the byline. */
function readFront(sheet: Sheet, body: Body, marked: ReadonlySet<string>): void {
  const flow = sheet.drafts.filter((draft) => draft.column !== MARGIN);
  const begins = (draft: Draft) => {
    const text = words(draft);
    // The names of many authors do too.
    if ((text.match(/, /g)?.length ?? 0) > text.length / 40 && (text.match(/(?<=\s)\p{Ll}/gu)?.length ?? 0) < text.length / 60) return false;
    // Where many authors work takes up as much room as a paragraph does.
    if (/^1\s*\p{Lu}/u.test(text) && (text.match(/\b(?:Universit|Institut|Department|School|Hospital|Centre|Center|Laborator|College|Foundation|Museum)/g)?.length ?? 0) > 2) return false;
    return MAIN.test(named(text)) || marked.has(letters(text)) || /^(?:abstract|summary)\b/i.test(text)
      || (isProse(draft, body) && text.length > 260) || (text.length > 420 && !isGrid(draft));
  };
  const start = Math.min(...flow.filter(begins).map(top), sheet.page.height * 0.6);
  const above = flow.filter((draft) => foot(draft) <= start + 2 && words(draft).length > 8);
  const largest = Math.max(0, ...above.map((draft) => draft.lines[0]!.size));
  // Some papers print their title no larger than the text, in a font of its own.
  const plain = largest < body.size * 1.12;
  const title = plain ? above.find((draft) => top(draft) === Math.min(...above.map(top)) && !MAIN.test(named(words(draft))) && looksLikeHeading(draft, body)) : above.find((draft) => near(draft.lines[0]!.size, largest, 0.4));
  if (!title) return;
  title.kind = "title";
  for (const draft of above) {
    if (plain || draft === title || !near(draft.lines[0]!.size, largest, 0.4) || top(draft) - foot(title) > 1.5 * largest) continue;
    title.lines.push(...draft.lines);
    draft.lines = [];
  }
  // Above the title stand the name of the journal and what kind of article this is.
  sheet.drafts = [title, ...sheet.drafts.filter((draft) => alive(draft) && draft !== title && (draft.column === MARGIN || foot(draft) > top(title)))];
  for (const draft of sheet.drafts) if (!draft.kind && draft.column !== MARGIN && foot(draft) <= start + 2) draft.kind = "byline";
  const order = (draft: Draft) => draft.kind === "title" ? 0 : draft.kind === "byline" ? 1 : 2;
  // The last line of the addresses is often short enough to fit in the first column.
  for (const [at, draft] of sheet.drafts.entries()) {
    const wide = sheet.drafts[at - 1];
    const line = draft.lines[0]!;
    if (draft.kind !== "byline" || draft.column !== 0 || draft.lines.length > 1 || wide?.kind !== "byline" || wide.column !== ACROSS || !/^1\s*\p{Lu}/u.test(words(wide)) || !/^\p{L}/u.test(line.text)) continue;
    if (!near(line.size, sizeOf(wide), 0.07 * line.size) || line.y - wide.lines.at(-1)!.y > 1.5 * line.size) continue;
    wide.lines.push(line);
    draft.lines = [];
  }
  sheet.drafts = sheet.drafts.filter(alive);
  const names = sheet.drafts.filter((draft) => draft.kind === "byline");
  for (const draft of names) draft.lines = draft.lines.map((line, at, all) => nameLine(line, all[at + 1]));
  // Authors may stand side by side, each with an address. What crosses the columns comes before or after all of them.
  const across = names.filter((draft) => draft.column === ACROSS).map(top);
  const band = (draft: Draft) => across.filter((y) => y <= top(draft)).length;
  sheet.drafts.sort((a, b) => order(a) - order(b) || (a.kind === "byline" ? band(a) - band(b) || a.column - b.column || top(a) - top(b) : 0));
}

// ── The printed list of contents ────────────────────────────────────────────

const LEADERS = /(?:\.\s?){5,}/;
const PAGE_NUMBER = /^(?:\d{1,3}|[ivxl]{1,6})$/;

/**
 * Makes one picture of a printed list of contents, and of its rest on the pages
 * after it. Its names look like headings, and its page numbers stand far from
 * them. The reader has the sections of the paper to choose from anyway.
 */
function readContents(sheets: readonly Sheet[]): void {
  let open: boolean = false;
  for (const sheet of sheets) {
    const lines = sheet.drafts.flatMap((draft) => draft.lines);
    const heading: Draft | undefined = open ? undefined : sheet.drafts.find((draft) => /^(?:table of )?contents$/i.test(words(draft).trim()));
    if (!open && !heading) continue;
    const from: number = heading ? foot(heading) : -Infinity;
    const isEntry = (line: Line): boolean => line.y > from && (LEADERS.test(line.text) || (/\p{L}{3}/u.test(line.text) && (/\s(?:\d{1,3}|[ivxl]{1,6})$/.test(line.text) || lines.some((other) => PAGE_NUMBER.test(other.text) && other.x > line.right && near(other.y, line.y, 0.4 * line.size)))));
    const entries = lines.filter(isEntry);
    // Whatever stands between two entries belongs to them. Text under the list does not.
    const to = Math.max(-Infinity, ...entries.map((line) => line.y));
    const held: Draft[] = sheet.drafts.filter((draft) => draft !== heading && top(draft) >= from - 2 && draft.lines.some((line) => line.y <= to + 2));
    const all = held.flatMap((draft) => draft.lines).filter((line) => /\p{L}{3}/u.test(line.text));
    open = entries.length > 4 && entries.length > all.length * 0.6;
    if (!open) continue;
    const list: Draft = { kind: "figure", column: ACROSS, lines: held.flatMap((draft) => draft.lines) };
    sheet.drafts = sheet.drafts.flatMap((draft) => draft === held[0] ? [list] : held.includes(draft) ? [] : [draft]);
  }
}

// ── Pictures ────────────────────────────────────────────────────────────────

/** Marks captions, with the lines that belong to them wherever the page put those. */
function readCaptions(sheet: Sheet, body: Body): void {
  for (const [at, draft] of [...sheet.drafts].entries()) {
    const label = draft.kind || !alive(draft) ? undefined : captionLabel(words(draft));
    if (!label) continue;
    draft.kind = "caption";
    draft.label = label;
    // The first row of a table may follow its caption as closely as the next line would.
    const row = draft.lines.findIndex((line, at) => at > 0 && draft.lines[at + 1] && Math.abs(draft.lines[at + 1]!.y - line.y) < 0.75 * line.size);
    if (row > 0) sheet.drafts.splice(at + 1, 0, { lines: draft.lines.splice(row), column: draft.column });
    const { size } = draft.lines[0]!;
    if (/table/i.test(label)) {
      // The second line of its title, set in the middle under the first. A row of cells has others beside it.
      const next = sheet.drafts[at + 1];
      const line = next?.lines[0];
      if (next && line && !next.kind && next.lines.length === 1 && (next.column === draft.column || draft.column === ACROSS) && line.y - draft.lines.at(-1)!.y < 1.6 * size && near(line.size, size, 0.07 * size) && line.font === draft.lines.at(-1)!.font
        && /^\p{Ll}/u.test(line.text) && !ENDS_SENTENCE.test(words(draft)) && !sheet.drafts.some((other) => other !== next && other.lines.some((beside) => near(beside.y, line.y, 0.5 * size)))) {
        draft.lines.push(line);
        next.lines = [];
      }
      continue;
    }
    if (isBody(draft, body)) continue;
    const follows = (next: Draft) => alive(next) && !next.kind && near(next.lines[0]!.size, size, 0.07 * size) && !captionLabel(words(next)) && !isGrid(next);
    // Its first sentence may be set apart from the rest, and the rest may go on in the next column.
    for (const next of sheet.drafts.slice(at + 1)) {
      if (next.column !== draft.column || top(next) - foot(draft) > 0.9 * body.size || !follows(next)) break;
      draft.lines.push(...next.lines);
      next.lines = [];
    }
    const start = top(draft);
    const beside = sheet.drafts.find((next) => next.column === draft.column + 1 && draft.column >= 0 && follows(next) && near(top(next), start, 1.2 * size) && wording(words(next)).count > 3);
    if (beside) { draft.lines.push(...beside.lines); beside.lines = []; }
  }
  sheet.drafts = sheet.drafts.filter(alive);
}

/** On which side of its caption a paper sets its tables, told by those that have cells on one side only. */
function tableSide(sheets: readonly Sheet[], body: Body, frameOf: (page: number) => Frame): Side | undefined {
  const sides: Side[] = [];
  for (const sheet of sheets) readPictures({ ...sheet, drafts: sheet.drafts.map((draft) => ({ ...draft })) }, body, frameOf(sheet.page.number), undefined, sides);
  const over = sides.filter((side) => side === "over").length;
  return over * 2 === sides.length ? undefined : over * 2 > sides.length ? "over" : "under";
}

/** What the rest of the document says about one page. */
interface Frame {
  /** Headings on it that the file's contents list names. */
  marked: ReadonlySet<string>;
  /** Where the text of the other pages begins. Above it stands only what a journal prints there. */
  ceiling: number;
}

/** Gives each caption the area it describes, and takes the labels and cells inside that area out of the text. `sure` hears where a table can only be. */
function readPictures(sheet: Sheet, body: Body, { marked, ceiling }: Frame, usual?: Side, sure?: Side[]): Picture[] {
  const { page, columns } = sheet;
  const pictures: Picture[] = [];
  const highest = Math.max(page.height * 0.045, Math.min(ceiling, ...sheet.drafts.map(top)) - 1.2 * body.size);
  const all: Column = { left: Math.min(page.width, ...columns.map((column) => column.left)), right: Math.max(0, ...columns.map((column) => column.right)) };
  const solid = (draft: Draft) => marked.has(letters(words(draft))) || draft.kind === "caption" || draft.kind === "title" || draft.kind === "byline" || isProse(draft, body)
    || (looksLikeHeading(draft, body) && sizeOf(draft) > body.size * 0.97 && (MAIN.test(named(words(draft))) || FIRMLY_NUMBERED.test(words(draft))));
  for (const caption of sheet.drafts.filter((draft) => draft.kind === "caption")) {
    const kind = /figure|scheme|chart|plate/i.test(caption.label!) ? "figure" as const : "table" as const;
    const [first] = caption.lines;
    const own = { left: Math.min(...caption.lines.map((line) => line.x)), right: Math.max(...caption.lines.map((line) => line.right)) };
    const others = sheet.drafts.filter((draft) => draft !== caption);
    const firm = others.filter(solid).flatMap((draft) => draft.lines);
    const meets = (line: { x: number; right: number }, span: Column) => line.right > span.left + 2 && line.x < span.right - 2;
    const beside = (line: Line) => line.y > first!.y - first!.size && line.y < foot(caption);
    // It may cross two of three columns, with text in the third beside it.
    const crossed = columns.filter((column) => meets({ x: own.left, right: own.right }, column));
    const partly = crossed.length > 0 && firm.some((line) => beside(line) && !crossed.some((column) => meets(line, column)));
    const some = partly ? crossed : columns;
    const wide = caption.column < 0 || columns.length < 2 || (partly && crossed.length > 1) ? { left: Math.min(own.left, ...some.map((column) => column.left)), right: Math.max(own.right, ...some.map((column) => column.right)) } : columns[caption.column]!;
    // Text that runs down beside a caption goes round its picture too.
    const wrapped = own.right - own.left < 0.62 * (wide.right - wide.left)
      && firm.some((line) => beside(line) && meets(line, wide) && !meets(line, own));

    const measure = (span: Column) => {
      const walls = [...firm.filter((line) => meets(line, span)).map((line) => ({ top: line.y - 0.85 * line.size, foot: line.y + 0.25 * line.size })),
        ...pictures.filter(({ box }) => meets({ x: box.x + 7, right: box.x + box.width - 7 }, span)).map(({ box }) => ({ top: box.y, foot: box.y + box.height }))];
      const above = Math.max(highest, ...walls.filter((wall) => wall.foot <= top(caption) + 2).map((wall) => wall.foot));
      const below = Math.min(page.height * 0.955, ...walls.filter((wall) => wall.top >= foot(caption) - 2).map((wall) => wall.top));
      const inside = (from: number, to: number) => others.filter((draft) => alive(draft) && !solid(draft) && top(draft) >= from - 3 && foot(draft) <= to + 3 && draft.lines.some((line) => meets(line, span)));
      return [{ from: above, to: top(caption), held: inside(above, top(caption)) }, { from: foot(caption), to: below, held: inside(foot(caption), below) }] as const;
    };
    const count = (drafts: readonly Draft[]) => drafts.reduce((sum, draft) => sum + draft.lines.length, 0);
    const choose = ([over, under]: ReturnType<typeof measure>) => {
      const deep = (side: { from: number; to: number }) => side.to - side.from > 2.4 * body.size;
      // A figure stands above its caption and need not hold any text. A table stands on the side where its cells are.
      if (kind === "figure") return deep(over) ? over : deep(under) && count(under.held) > 1 ? under : undefined;
      const [up, down] = [deep(over) ? count(over.held) : 0, deep(under) ? count(under.held) : 0];
      if (up + down === 0) return undefined;
      // With cells on both sides, one of them belongs to another table.
      if (up > 0 && down > 0) return usual ? (usual === "over" ? over : under) : down >= up ? under : over;
      sure?.push(up ? "over" : "under");
      return up ? over : under;
    };
    let span = first!.aside ? first!.room! : wrapped ? { left: own.left - 4, right: own.right + 4 } : wide;
    let area = choose(measure(span));
    if (area && !wrapped && caption.column >= 0 && columns.length > 1) {
      // A drawing may cross every column while its caption keeps to one.
      const { from, to } = area;
      const outside = others.filter((draft) => !draft.lines.some((line) => meets(line, span)) && top(draft) < to - 2 && foot(draft) > from + 2);
      if (outside.length > 0 && !outside.some((draft) => solid(draft))) {
        span = all;
        area = choose(measure(span)) ?? area;
      }
    }
    if (!area) continue;
    // Journals with a wide outer margin let their pictures run into it.
    const { from, to } = area;
    const margin = others.filter((draft) => alive(draft) && !solid(draft) && top(draft) >= from - 3 && foot(draft) <= to + 3).flatMap((draft) => draft.lines).concat(caption.lines);
    const outward = (line: Line) => span.right >= all.right - 2 && line.right > span.right || span.left <= all.left + 2 && line.x < span.left;
    if (caption.column >= 0 && !first!.aside && margin.some(outward)) {
      const reached = margin.filter(outward);
      span = { left: Math.min(span.left, ...(span.left <= all.left + 2 ? reached.map((line) => line.x) : [])), right: Math.max(span.right, ...(span.right >= all.right - 2 ? reached.map((line) => line.right) : [])) };
      area = { ...area, held: measure(span)[area.from < top(caption) ? 0 : 1].held };
    }
    for (const draft of area.held) draft.lines = [];
    sheet.drafts = sheet.drafts.filter(alive);
    const x = Math.max(0, span.left - 6);
    pictures.push({ caption, label: caption.label!, kind, box: { x, y: area.from + 2, width: Math.min(page.width, span.right + 6) - x, height: area.to - area.from - 4 } });
  }
  return pictures;
}

/** One displayed formula is drawn in many pieces: fractions, limits, braces and what is written under them each stand on a line of their own. */
function joinEquations(sheet: Sheet, body: Body): void {
  const free = (draft: Draft | undefined): draft is Draft => draft !== undefined && !draft.kind && draft.column !== MARGIN && !looksLikeHeading(draft, body);
  /** It stands in from the margin, as formulas do and text does not, and is no sentence of the paper. */
  const inset = (draft: Draft) => {
    const text = words(draft);
    const left = sheet.columns[draft.column]?.left ?? -Infinity;
    return text.length < 600 && draft.lines.every((line) => line.x > left + 2 * body.size) && !BULLET.test(text) && !NUMBERED_ITEM.test(text)
      && (SPREADS.test(text) || (sizeOf(draft) < body.size * 0.85 ? text.length < 130 : MATHS.test(text) && !/\p{L}{3,}(?:,? \p{L}{2,}){5}/u.test(text)));
  };
  const close = (draft: Draft, next: Draft) => next.column === draft.column && top(next) - foot(draft) < 1.1 * body.size;
  for (const [at, draft] of sheet.drafts.entries()) {
    // The last words of a paragraph can be a formula too. Those begin at the margin, right below it.
    const last = sheet.drafts[at - 1];
    if (last && free(last) && free(draft) && isEquation(draft) && last.lines.at(-1)!.text.length > 40 && last.column === draft.column && !/[.:;?!]$/.test(words(last))
      && near(draft.lines[0]!.x, sheet.columns[draft.column]?.left ?? -Infinity, 1) && draft.lines[0]!.y - last.lines.at(-1)!.y < 1.5 * body.size) { last.lines.push(...draft.lines); draft.lines = []; }
  }
  const drafts = sheet.drafts.filter(alive);
  const sure = new Set(drafts.filter((draft) => free(draft) && (isEquation(draft) || inset(draft) && /[=≤≥∼≈]/.test(words(draft)) && !/(?:\p{L}{3,},? ){3}/u.test(words(draft)))));
  // What stands next to a formula and is set like one is part of it.
  const part = new Set(sure);
  for (const order of [drafts, [...drafts].reverse()]) {
    for (const [at, draft] of order.entries()) {
      const last = order[at - 1];
      if (last && part.has(last) && free(draft) && inset(draft) && (order === drafts ? close(last, draft) : close(draft, last))) part.add(draft);
    }
  }
  let open: Draft | undefined;
  for (const draft of drafts) {
    if (!part.has(draft)) open = undefined;
    else if (open && close(open, draft)) {
      open.lines.push(...draft.lines);
      draft.lines = [];
    } else {
      draft.kind = "equation";
      open = draft;
    }
  }
  // A lone sign that belongs to no formula is a stray mark on the page.
  sheet.drafts = drafts.filter((draft) => alive(draft) && (draft.kind !== "equation" || MATHS.test(words(draft)) || words(draft).length > 5));
}

/** Splits a column of references into its entries, which hang from the margin or begin with a number. */
function entriesOf(drafts: readonly Draft[]): Draft[] {
  const lines = drafts.flatMap((draft) => draft.lines);
  const left = Math.min(...lines.map((line) => line.x));
  const hanging = lines.filter((line) => line.x > left + 0.6 * line.size).length > lines.length * 0.15;
  const numbered = lines.filter((line) => /^\[?\d{1,3}[\].]?(?:\s|$)/.test(line.text)).length > lines.length * 0.15;
  // Without either, the space between them has already told them apart.
  if (!hanging && !numbered) return drafts.map((draft) => ({ ...draft, kind: "reference" }));
  const entries: Draft[] = [];
  for (const line of lines) {
    const atMargin = near(line.x, left, 0.35 * line.size);
    const starts = numbered ? /^\[?\d{1,3}[\].]?(?:\s+\D|$)/.test(line.text) && line.x < left + 1.6 * line.size : atMargin;
    // Without a number at the margin of a numbered list stands something else: a publisher's note, a licence.
    const kind = numbered && hanging && !starts && atMargin ? "note" : "reference";
    if (starts || !entries.length || (kind === "note" && entries.at(-1)!.kind !== "note")) entries.push({ lines: [line], column: drafts[0]!.column, kind });
    else entries.at(-1)!.lines.push(line);
  }
  return entries;
}

/** Where a numbered list of references begins that has no heading, as in Nature and Physical Review: small type that counts up from 1 and names years. */
function bareReferences(sheets: readonly Sheet[], body: Body): Draft | undefined {
  const lines = sheets.flatMap(({ drafts }) => drafts.filter((draft) => !draft.kind && draft.column !== MARGIN).flatMap((draft) => draft.lines.map((line) => ({ draft, line }))));
  return lines.find(({ draft, line }, at) => {
    if (entryNumber(line) !== 1 || draft.lines[0] !== line || line.size > body.size * 0.97) return false;
    let [next, since, years] = [2, 0, 0];
    for (const { line: following } of lines.slice(at + 1)) {
      if (/\((?:19|20)\d\d\)|\b(?:19|20)\d\d\./.test(following.text)) years += 1;
      if (entryNumber(following) === next) [next, since] = [next + 1, 0];
      else if ((since += 1) > 14) break;
      if (next > 8 && years > 3) return true;
    }
    return false;
  })?.draft;
}

// ── Text ────────────────────────────────────────────────────────────────────

const KEPT_HYPHEN = /(?:^|[^\p{L}])(?:self|non|well|high|low|semi|cross|long|short|large|small|two|three|four|five|half|full|quasi|[a-z])$/iu;

/** What often stands after a hyphen, behind a word of its own: "rule-based", "task-specific". */
const SECOND_HALF = /^(?:assisted|associated|aware|based|blinded|centred|centered|confined|controlled|dependent|dimensional|directed|driven|free|frequency|funded|generated|guided|induced|initiated|layer|level|matched|mediated|order|oriented|paced|rated|recorded|related|reported|scale|shaped|specific|sponsored|term|trained|tuned|weighted)$/i;

/** What often stands before one: "slow-flowing", "single-subject". The words that only begin so end as in `NO_HALF`: "multiplicative", "singleton". */
const FIRST_HALF = /^(?:fast|multi|single|slow)$/i;
const NO_HALF = /^(?:pl|tud)|^(?:est|ing|ness|tons?)$/i;

interface Vocabulary { whole: Set<string>; hyphenated: Set<string> }

/** Every word written inside a line, with and without a hyphen: they settle what a hyphen at the end of a line was. */
function vocabularyOf(lines: readonly Line[]): Vocabulary {
  const whole = new Set<string>();
  const hyphenated = new Set<string>();
  for (const line of lines) {
    for (const [word] of line.text.replace(/[\p{L}-]+-$/u, "").matchAll(/\p{L}+(?:-\p{L}+)+|\p{L}{4,}/gu)) (word.includes("-") ? hyphenated : whole).add(word.toLowerCase());
  }
  return { whole, hyphenated };
}

/** What stands between two lines of one paragraph: a space, nothing, or the hyphen that was there. */
function joint(before: string, after: string, { whole, hyphenated }: Vocabulary): { drop: number; add: string } {
  if (/\u00ad$/.test(before)) return { drop: 1, add: "" };
  if (UNSPACED.test(before.at(-1) ?? "") && UNSPACED.test(after.at(0) ?? "")) return { drop: 0, add: "" };
  const chain = /((?:\p{L}+[-‐])*)(\p{L}+)[-‐]$/u.exec(before);
  const right = /^\p{Ll}+/u.exec(after)?.[0];
  if (!chain || !right) return { drop: 0, add: /\S[-‐–/]$/.test(before) && /^[\p{L}\p{N}]/u.test(after) ? "" : " " };
  const [, earlier, left] = chain;
  if (whole.has((left + right).toLowerCase())) return { drop: 1, add: "" };
  // "middle- and high-school"
  if (/^(?:and|or|to)\s/.test(after) && (whole.has(left!.toLowerCase()) || /^\p{Ll}+\s\p{L}+[-‐]\p{L}/u.test(after))) return { drop: 0, add: " " };
  // "state-" before "of-the-art" is the start of a compound; "devel-" before "opment-based" is not.
  const kept = earlier !== "" || /^(?:of|to|in|on|by|and|the|up|out|off|at|for|or)[-‐]\p{L}/u.test(after) || hyphenated.has(`${left}-${right}`.toLowerCase()) || (right.length > 3 && KEPT_HYPHEN.test(before.slice(0, -1)))
    || (SECOND_HALF.test(right) ? whole.has(left!.toLowerCase()) : FIRST_HALF.test(left!) && !NO_HALF.test(right) && whole.has(right.toLowerCase()));
  return { drop: kept ? 0 : 1, add: "" };
}

type Written = Pick<Block, "text" | "raised" | "lowered">;

/** Adds one stretch of text to another, keeping track of which letters are raised or lowered. */
function append(first: Written, next: Written, vocabulary: Vocabulary): void {
  const { drop, add } = joint(first.text, next.text, vocabulary);
  first.text = first.text.slice(0, first.text.length - drop) + add;
  const from = first.text.length;
  first.text += next.text;
  for (const side of ["raised", "lowered"] as const) {
    if (next[side]?.length) first[side] = [...(first[side] ?? []), ...next[side].map(([start, end]): [number, number] => [from + start, from + end])];
  }
}

function written(drawn: readonly Line[], vocabulary: Vocabulary): Written {
  // A hat over a letter is a line of its own, in the middle of the one it belongs to. The reader sees it in the formula as printed.
  const lines = drawn.length > 1 ? drawn.filter((line) => !/^[\^ˆ~˜¯]$/.test(line.text)) : drawn;
  const [first, ...rest] = lines.length ? lines : drawn;
  const out: Written = { text: first!.text, ...(first!.raised.length ? { raised: [...first!.raised] } : {}), ...(first!.lowered.length ? { lowered: [...first!.lowered] } : {}) };
  for (const line of rest) append(out, line, vocabulary);
  return out;
}

/** Fonts in which every letter is as wide as the next, and how wide that is for its height. */
function typewriters(pages: readonly PageText[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const [font, runs] of grouped(pages.flatMap((page) => page.runs).filter((run) => run.text.length > 2 && run.size >= 1), (run) => run.font)) {
    const widths = runs.map((run) => run.width / (run.text.length * run.size));
    if (new Set(runs.map((run) => run.text)).size > 2 && widths[0]! > 0.4 && widths.every((width) => near(width, widths[0]!, 0.004))) out.set(font, widths[0]!);
  }
  return out;
}

/** Lines of a program, as far as they go on from the first of `drafts`: several in such a font, which is not that of the text. */
function listingOf(drafts: readonly Draft[], body: Body, fixed: ReadonlyMap<string, number>): Draft[] {
  const [first] = drafts;
  const { font, size } = first!.lines[0]!;
  if (font === body.font || !fixed.has(font)) return [];
  const same = (draft: Draft) => !draft.kind && draft.column === first!.column && draft.lines.every((line) => line.uniform && line.font === font && near(line.size, size, 0.05 * size));
  let end = 0;
  while (drafts[end] && same(drafts[end]!) && (end === 0 || Math.abs(top(drafts[end]!) - foot(drafts[end - 1]!)) < 2 * size)) end += 1;
  return drafts.slice(0, end).flatMap((draft) => draft.lines).length > 2 ? drafts.slice(0, end) : [];
}

/** A program as it stands on the page: every line on its own, set in as far as it is there. */
function asPrinted(lines: readonly Line[], fixed: ReadonlyMap<string, number>): string {
  const left = Math.min(...lines.map((line) => line.x));
  const rows: Line[][] = [];
  for (const line of lines) if (rows.length && near(line.y, rows.at(-1)![0]!.y, 0.3 * line.size)) rows.at(-1)!.push(line); else rows.push([line]);
  return rows.map((row) => row.reduce((text, line) => text.padEnd(Math.round((line.x - left) / (fixed.get(line.font)! * line.size))) + line.text, "")).join("\n");
}

const tidy = (value: number) => Math.round(value * 10) / 10;

function boxOf(draft: Draft): Box {
  const x = Math.min(...draft.lines.map((line) => line.x));
  const y = top(draft);
  return { x: tidy(x), y: tidy(y), width: tidy(Math.max(...draft.lines.map((line) => line.right)) - x), height: tidy(foot(draft) - y) };
}

/** The space a displayed formula has: sums and braces are taller than the letters that a file gives for them, and what they stand on may have no letters at all. */
function roomOf(draft: Draft, { drafts, columns }: Sheet, pictures: readonly Picture[]): Box {
  const own = boxOf(draft);
  const end = own.y + own.height;
  const others = [...drafts.filter((other) => other !== draft && (other.column === draft.column || other.column === ACROSS || draft.column === ACROSS)).map(boxOf), ...pictures.map((picture) => picture.box)]
    .filter((box) => box.x < own.x + own.width && box.x + box.width > own.x);
  const from = Math.max(0, own.y - 9, ...others.map((box) => box.y + box.height).filter((y) => y <= own.y + 2));
  const to = Math.min(end + 12, ...others.map((box) => box.y - 2).filter((y) => y >= end - 4));
  const column = columns[draft.column] ?? { left: own.x, right: own.x + own.width };
  const [left, right] = [Math.min(own.x, column.left) - 3, Math.max(own.x + own.width, column.right) + 3];
  return { x: tidy(Math.max(0, left)), y: tidy(from), width: tidy(right - Math.max(0, left)), height: tidy(Math.max(to, end) - from) };
}

/** Where the lines that `test` holds for follow each other, as `[from, to]`. A single other line between them does not part them. */
function runsOf(lines: readonly Line[], test: (line: Line, at: number) => boolean): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [at, line] of lines.entries()) {
    if (!test(line, at)) continue;
    const last = out.at(-1);
    if (last && at - last[1] < 2) last[1] = at + 1; else out.push([at, at + 1]);
  }
  return out;
}

/** A line without its roots over one letter or number, with its index, where it is plain that they end there: a sign follows, or the small letters of a fraction stop. */
const plainRoots = ({ text, raised, lowered }: Line) => text.replace(/√(?:\p{L}|\d+)/gu, (root, at: number) => {
  const end = lowered.find(([from]) => from === at + root.length)?.[1] ?? at + root.length;
  let small = at;
  for (const [from, to] of [...raised, ...lowered].sort((a, b) => a[0] - b[0])) if (from <= small && to > small) small = to;
  return (small > at ? small === end : /^\s*(?:[,.;:)\]]|$)/.test(text.slice(end))) ? "" : root;
});

/** The printed lines of a paragraph whose formulas do not survive as a row of letters. */
function formulasOf(draft: Draft, { drafts, columns }: Sheet): Box[] {
  const { lines, column } = draft;
  const { left, right } = columns[column] ?? { left: Math.min(...lines.map((line) => line.x)), right: Math.max(...lines.map((line) => line.right)) };
  // A sign that stands in the space of a printed line, and came apart from it.
  const shared = (line: Line, other: Line | undefined) => other !== undefined && Math.abs(line.y - other.y) < 0.7 * Math.max(line.size, other.size) && Math.min(line.text.length, other.text.length) < 12 && (Math.min(line.right, other.right) - Math.max(line.x, other.x) > 0.5 || MATHS.test(line.text + other.text) && Math.abs(line.y - other.y) > 0.15 * Math.max(line.size, other.size));
  const out: Box[] = [];
  const lost = (line: Line, at: number) => (line.piled === true && /[\d=[(+]/.test(line.text)) || SPREADS.test(plainRoots(line)) || [at - 2, at - 1, at + 1, at + 2].some((other) => shared(line, lines[other]));
  const clean = [...lines.filter((line, at) => !lost(line, at)), ...drafts.flatMap((other) => other === draft ? [] : other.lines.filter((line) => line.right > left && line.x < right))];
  const size = Math.max(...lines.map((line) => line.size));
  for (const [first, last] of runsOf(lines, lost)) {
    const [high, low] = [Math.min(...lines.slice(first, last).map((line) => line.y)), Math.max(...lines.slice(first, last).map((line) => line.y))];
    // As much room as a fraction needs, but nothing of the lines before and after.
    const from = Math.max(high - size * 1.2, ...clean.filter((line) => line.y < high - 0.5 * size).map((line) => line.y + line.size * 0.25));
    const to = Math.min(low + size * 0.7, ...clean.filter((line) => line.y > low + 0.5 * size).map((line) => line.y - line.size * 0.74));
    out.push({ x: Math.max(0, left - 3), y: from, width: right - left + 6, height: to - from });
  }
  return out.map((box) => ({ x: tidy(box.x), y: tidy(box.y), width: tidy(box.width), height: tidy(box.height) }));
}

/** Gives the first letters of `block` to the word that the page before broke off. */
function finishWord(last: Block, block: Block, vocabulary: Vocabulary): void {
  const end = /[-‐]$/.test(last.text) ? /^\p{Ll}[^\s–—]*(?=\s\S)/u.exec(block.text)?.[0].length : undefined;
  if (!end) return;
  const part = (from: number, to: number): Written => {
    const spans = (side: "raised" | "lowered") => (block[side] ?? []).filter((span) => span[1] > from && span[0] < to).map(([start, stop]): [number, number] => [Math.max(start, from) - from, Math.min(stop, to) - from]);
    return { text: block.text.slice(from, to), ...(spans("raised").length ? { raised: spans("raised") } : {}), ...(spans("lowered").length ? { lowered: spans("lowered") } : {}) };
  };
  const [first, rest] = [part(0, end), part(end + 1, block.text.length)];
  append(last, first, vocabulary);
  delete block.raised;
  delete block.lowered;
  Object.assign(block, rest);
}

const APART: ReadonlySet<BlockKind> = new Set(["note", "figure", "table", "caption"]);

/** Moves `block` past the notes and figures on one side of it, when nothing else stands there. The heading above it goes along. */
function moveTo(end: "first" | "last", block: Block, blocks: Block[]): void {
  const at = blocks.indexOf(block);
  const beyond = end === "first" ? blocks.slice(0, at) : blocks.slice(at + 1);
  if (!beyond.length || !beyond.every(({ kind }) => APART.has(kind))) return;
  let from = at;
  while (blocks[from - 1]?.kind === "heading") from--;
  const moved = blocks.splice(from, at + 1 - from);
  if (end === "first") blocks.unshift(...moved); else blocks.push(...moved);
}

const FULL_STOP = /[.?!:]["”’')\]\d]*$/;
/** A paragraph that stops in the middle of a sentence. */
const breaksOff = ({ kind, text }: Block) => kind === "paragraph" && text.length > 120 && !FULL_STOP.test(text) && /[\p{L}\p{N},)\]-]$/u.test(text);

/** Puts the box before `block`, which stands at the top of the page inside the text, behind the section that it interrupts. */
function moveBox(block: Block, blocks: Block[]): void {
  const at = blocks.indexOf(block);
  const box = blocks.slice(0, at);
  if (!box.some(({ kind }) => kind === "heading")) return;
  const next = blocks.findIndex(({ kind }, index) => index > at && kind === "heading");
  const rest = blocks.splice(at, (next < 0 ? blocks.length : next) - at);
  blocks.unshift(...rest);
}

/** Whether a paragraph further down begins in the middle of a sentence that nothing before it on this page started. It goes on from the page before, and `block` belongs to a box above it. */
function restBelow(block: Block, blocks: readonly Block[]): boolean {
  const own = blocks.slice(blocks.indexOf(block)).filter(({ kind }) => kind === "paragraph");
  return own.some(({ text }, at) => at > 0 && /^\p{Ll}{2}/u.test(text) && FULL_STOP.test(own[at - 1]!.text));
}

const ENTRY_NUMBER = /^\[?\d{1,3}[\].]/;

/** Joins what a column or a figure split. Of what a page split, the two parts come to stand next to each other. */
function joinParagraphs(pages: PaperPage[], vocabulary: Vocabulary, body: Body, sizes: ReadonlyMap<Block, number>): void {
  let open: { block: Block; page: PaperPage } | undefined;
  /** Paragraphs that broke off, the last one last. A box, or a sentence printed large, may stand between one and its end. */
  const broken: Array<{ block: Block; page: PaperPage }> = [];
  const across: Array<{ from: PaperPage; last: Block; to: PaperPage; block: Block }> = [];
  let above: Block | undefined;
  for (const page of pages) {
    const all = page.blocks;
    page.blocks = all.filter((block, at) => {
      const before = above;
      const isFirst = all.slice(0, at).every(({ kind }) => APART.has(kind));
      if (!APART.has(block.kind)) above = block;
      if (block.kind !== "paragraph" && block.kind !== "reference") {
        // What a formula or a list follows has not lost its end.
        if (open && open === broken.at(-1) && all[at - 1] === open.block && (block.kind === "equation" || block.kind === "listing" || block.kind === "item")) broken.pop();
        if (block.kind === "heading" || block.kind === "equation" || block.kind === "listing") open = undefined;
        if (block.kind === "item") open = { block, page };
        return true;
      }
      // A numbered entry is a new one, whatever the entry before it ended with.
      const goesOn = (one: typeof open) => {
        const last = one?.block;
        const alike = last?.kind === block.kind || (last?.kind === "item" && block.kind === "paragraph" && /^\p{Ll}/u.test(block.text));
        // Only the entries of a numbered list that are cut by a column begin without a number.
        if (last?.kind === "reference" && block.kind === "reference" && ENTRY_NUMBER.test(last.text) && !ENTRY_NUMBER.test(block.text)) return true;
        return last && alike && !FULL_STOP.test(last.text) && !(block.kind === "reference" && ENTRY_NUMBER.test(block.text))
          && (/^[\p{Ll}\d(,–]/u.test(block.text) || /[-‐,&]$/.test(last.text) || /\b(?:the|of|and|a|in|to|for|with|by|that|is|are|as|from|et)$/i.test(last.text)
            // A name can come first in a new column: "larger than those at", "Laetoli".
            || (last.text.length > 120 && block.kind === "paragraph" && near(sizes.get(last)!, sizes.get(block)!, 0.07 * body.size) && !(one!.page !== page && restBelow(block, page.blocks)) && /[\p{L}\p{N}]$/u.test(last.text) && (one!.page !== page || block.box.y < last.box.y + last.box.height - body.size)));
      };
      let running = goesOn(open);
      // The end of a sentence that broke off further back. It begins in the middle, and what stands before it is complete.
      const stopped = broken.at(-1);
      if (!running && stopped && block.kind === "paragraph" && /^\p{Ll}{2}/u.test(block.text) && (isFirst || (before?.kind === "paragraph" && FULL_STOP.test(before.text))) && page.number - stopped.page.number < (isFirst ? 3 : 2)) {
        open = stopped;
        running = true;
      }
      if (running && open === stopped) broken.pop();
      const last = open?.block;
      if (running && last && open!.page === page) {
        append(last, block, vocabulary);
        if (block.formulas) last.formulas = [...(last.formulas ?? []), ...block.formulas];
        if (breaksOff(last)) broken.push(open!);
        return false;
      }
      if (running && last) {
        block.continues = true;
        across.push({ from: open!.page, last, to: page, block });
      }
      open = { block, page };
      if (breaksOff(block)) broken.push(open);
      return true;
    });
  }
  for (const { from, last, to, block } of across) {
    if (block.kind !== "reference") finishWord(last, block, vocabulary);
    moveTo("last", last, from.blocks);
    moveTo("first", block, to.blocks);
    moveBox(block, to.blocks);
  }
}

// ── All of it ───────────────────────────────────────────────────────────────

/** A file whose contents list is one title with everything under it has its main sections one level down. */
function levelled(bookmarks: readonly Bookmark[]): readonly Bookmark[] {
  const roots = bookmarks.filter((bookmark) => bookmark.depth === 1);
  return roots.length === 1 && bookmarks.length > 2 ? bookmarks.filter((bookmark) => bookmark !== roots[0]).map((bookmark) => ({ ...bookmark, depth: bookmark.depth - 1 })) : bookmarks;
}

/** Reads a whole document: what is a heading on one page depends on what ordinary text looks like on the others. */
export function readLayout(pages: readonly PageText[], contents: readonly Bookmark[] = []): PaperPage[] {
  const read = mended(rooted(decoded(accented(plainLetters(pages))))).map((page) => ({ page, lines: linesOf(page.runs) }));
  const every = read.flatMap(({ lines }) => lines);
  if (every.length === 0) return pages.map(({ number, width, height }) => ({ number, width, height, blocks: [] }));

  const long = every.filter((line) => isLong(line));
  const size = commonest((long.length ? long : every).map((line) => [round(line.size, 0.25), line.text.length] as const))!;
  const body: Body = { size, font: commonest(every.filter((line) => near(line.size, size, size * 0.07)).map((line) => [line.font, line.text.length] as const)) ?? every[0]!.font };
  withoutFurniture(read, body);
  const all = read.flatMap(({ lines }) => lines);
  const vocabulary = vocabularyOf(all);
  const fixed = typewriters(pages);

  // Left and right pages can have their margins on different sides.
  const sides = [0, 1].map((side) => columnsOf(read.filter(({ page }) => page.number % 2 === side).flatMap(({ lines }) => lines), body, true));
  const laid = read.map(({ page, lines }) => {
    const own = columnsOf(lines, body);
    const usual = sides[page.number % 2]!.length ? sides[page.number % 2]! : sides[1 - page.number % 2]!;
    // A page can fill a column with small print alone. It is a column all the same.
    const missed = lines.filter((line) => isLong(line) && columnOf(line, own) === MARGIN && columnOf(line, usual) >= 0).length;
    // The first page of some journals is set wide, across where the columns are, with editors and dates in small type beside it.
    const wide = page.number === 1 && own.length === 1 && columnOf({ x: own[0]!.left, right: own[0]!.right } as Line, usual) === ACROSS && own[0]!.left > usual[0]!.left + 4 * body.size;
    return { page, lines, columns: own.length && (own.length >= usual.length || missed < 6 || wide) ? own : usual };
  });
  for (const { lines, columns } of laid) readWraps(lines, columns, body);
  const steps: Array<readonly [number, number]> = [];
  let flush = 0;
  let measured = 0;
  for (const { lines, columns } of laid) {
    const ordinary = lines.filter((line) => near(line.size, body.size, body.size * 0.07));
    for (const [at, line] of ordinary.entries()) {
      const column = columns[columnOf(line, columns)];
      if (column && line.text.length > 30) { measured += 1; if (near(line.right, column.right, 2.5)) flush += 1; }
      const step = (line.y - (ordinary[at - 1]?.y ?? line.y)) / body.size;
      if (step > 0.9 && step < 2.4) steps.push([round(step, 0.02), 1]);
    }
  }
  const setting: Setting = { body, pitch: commonest(steps) ?? 1.2, justified: measured > 0 && flush / measured > 0.55 };

  const bookmarks = levelled(contents);
  const marks = new Map([...grouped(bookmarks, (bookmark) => bookmark.page)].map(([page, own]) => [page, new Map(own.map((bookmark) => [letters(bookmark.title), bookmark]))]));
  const sheets: Sheet[] = laid.map(({ page, lines, columns }) => ({ page, columns, drafts: inReadingOrder(draftsOf(lines, columns, setting), columns, body) }));
  if (sheets[0]) readFront(sheets[0], body, new Set(marks.get(1)?.keys()));

  readContents(sheets);

  const known = sheets.flatMap(({ drafts }) => drafts.filter((draft) => !draft.kind && draft.lines.length < 3 && /^(?:introduction|background|methods?|materials? and methods|results?|results and discussion|discussion|conclusions?|references|bibliography)$/i.test(named(words(draft)))));
  const main: HeadingStyle = {
    style: commonest(known.map((draft) => [styleOf(draft.lines[0]!), 1] as const)),
    size: commonest(known.map((draft) => [draft.lines[0]!.size, 1] as const)) ?? body.size,
    roman: known.some((draft) => ROMAN.test(words(draft))),
  };
  const [head] = known.flatMap(({ lines: [line] }) => styleOf(line!) === main.style ? [line!] : []);
  if (head) {
    const capitals = head.text === head.text.toUpperCase();
    if (capitals || head.font !== body.font || !near(head.size, body.size, body.size * 0.07)) body.heads = { style: main.style!, font: head.font, capitals: capitals && head.font === body.font };
  }

  const bare = known.some((draft) => REFERENCES.test(named(words(draft)))) ? undefined : bareReferences(sheets, body);
  let inReferences = false;
  /** Some journals set their methods in small type. That is no footnote, wherever on the page it stands. */
  let inMethods = false;
  /** The last entry of such a list. Some papers go on with it after their methods. */
  let counted = 0;
  const ceiling = quantile(sheets.slice(1).flatMap(({ drafts }) => { const prose = drafts.filter((draft) => isProse(draft, body)); return prose.length ? [Math.min(...prose.map(top))] : []; }), 0.2) ?? 0;
  const frameOf = (page: number): Frame => ({ marked: new Set(marks.get(page)?.keys()), ceiling });
  for (const sheet of sheets) readCaptions(sheet, body);
  const usual = tableSide(sheets, body, frameOf);
  const sizes = new Map<Block, number>();
  const out = sheets.map((sheet): PaperPage => {
    const { page } = sheet;
    const pictures = readPictures(sheet, body, frameOf(page.number), usual);
    joinEquations(sheet, body);
    const lowest = Math.max(0, ...sheet.drafts.filter((draft) => isProse(draft, body)).map(foot));
    const bounds = new Map(sheet.drafts.filter((draft) => draft.kind === "equation").map((draft) => [draft, roomOf(draft, sheet, pictures)] as const));
    const blocks: Block[] = [];
    const queue = [...sheet.drafts];
    let said: Draft | undefined;
    while (queue.length) {
      const draft = queue.shift()!;
      if (draft.kind === "figure") { blocks.push({ kind: "figure", text: "", box: boxOf(draft) }); continue; }
      // A list without a heading has no other end than its last number.
      if (bare && !draft.kind) inReferences = counted > 0 ? [draft, ...queue].flatMap((next) => next.lines).slice(0, 16).some((line) => entryNumber(line) === counted + 1) : draft === bare;
      const listed = (next: Draft | undefined) => next !== undefined && !next.kind && next.column === draft.column && draft.column !== MARGIN && !looksLikeHeading(next, body);
      if (inReferences && listed(draft)) {
        const column = [draft];
        while (listed(queue[0])) column.push(queue.shift()!);
        if (bare) {
          // What stands apart below its last number is something else: who the authors are, a licence.
          let end = column.length;
          while (end > 1 && !column[end - 1]!.lines.some((line) => entryNumber(line))) end -= 1;
          while (end < column.length && top(column[end]!) - foot(column[end - 1]!) < 0.9 * sizeOf(column[end]!)) end += 1;
          queue.unshift(...column.splice(end));
        }
        const entries = entriesOf(column);
        if (bare) counted = Math.max(counted, ...entries.map((entry) => entryNumber(entry.lines[0]) || 0));
        queue.unshift(...entries);
        continue;
      }
      const listing = listingOf([draft, ...queue], body, fixed);
      if (listing.length) {
        queue.splice(0, listing.length - 1);
        const whole: Draft = { ...draft, lines: listing.flatMap((part) => part.lines) };
        blocks.push({ kind: "listing", text: asPrinted(whole.lines, fixed), box: boxOf(whole) });
        continue;
      }
      const text = words(draft);
      const prior = said;
      said = draft;
      const mark = marks.get(page.number)?.get(letters(text));
      if (!draft.kind) {
        // A raised sign in front says what it is, also where it holds a formula or the methods are in small type. So does the note right above.
        const signed = draft.lines[0]!.raised[0]?.[0] === 0 && SIGNED.test(text)
          || prior?.kind === "note" && prior.column === draft.column && near(sizeOf(prior), sizeOf(draft), 0.07 * body.size) && draft.lines[0]!.y - prior.lines.at(-1)!.y < 1.5 * sizeOf(draft);
        const small = Math.max(sizeOf(draft), ...draft.lines.map((line) => line.tallest ?? 0)) < body.size * 0.93 && (top(draft) > lowest || top(draft) > page.height * 0.75)
          && (signed || !isGrid(draft) && !(inMethods && text.length > 70 && wording(text).share > 0.36));
        if (draft.column === MARGIN || JUST_AN_ADDRESS.test(text) || (page.number === 1 && !near(sizeOf(draft), body.size, 0.3) && IMPRINT.test(text)) || (page.number === 1 && text.length < 60 && DATED.test(text))) draft.kind = "note";
        else if (mark || (looksLikeHeading(draft, body) && !isAtTheRight(draft, sheet.columns) && !goesOnBelow(prior, draft) && (!inReferences || MAIN.test(named(text)) || styleOf(draft.lines[0]!) === main.style))) {
          draft.kind = "heading";
          draft.level = mark ? Math.min(3, Math.max(1, mark.depth)) as 1 | 2 | 3 : headingLevel(draft, main);
          inReferences = REFERENCES.test(named(text));
          if (draft.level === 1) inMethods = /\bmethods\b|\bprocedures\b/i.test(text);
        } else if (inReferences) draft.kind = "reference";
        else if (small) draft.kind = "note";
        else draft.kind = BULLET.test(text) || NUMBERED_ITEM.test(text) ? "item" : "paragraph";
      }
      if (draft.kind === "note") {
        // Footnotes stand close together. Each begins with its raised sign.
        const next = draft.lines.findIndex((line, at) => at > 0 && line.raised[0]?.[0] === 0 && /^(?:\d{1,2}|[*∗†‡§¶])/u.test(line.text));
        if (next > 0) queue.unshift({ ...draft, lines: draft.lines.splice(next) });
      }
      const block: Block = { kind: draft.kind, ...written(draft.lines, vocabulary), box: bounds.get(draft) ?? boxOf(draft), ...(draft.level ? { level: draft.level } : {}), ...(draft.label ? { label: draft.label } : {}) };
      sizes.set(block, sizeOf(draft));
      const formulas = ["paragraph", "item", "caption", "note"].includes(draft.kind) ? formulasOf(draft, sheet) : [];
      if (formulas.length) block.formulas = formulas;
      const picture = pictures.find((entry) => entry.caption === draft);
      const shown: Block[] = picture ? [{ kind: picture.kind, text: "", box: picture.box, label: picture.label }] : [];
      blocks.push(...(picture && picture.box.y < block.box.y ? [...shown, block] : [block, ...shown]));
    }
    return { number: page.number, width: page.width, height: page.height, ...(page.turned ? { turned: page.turned } : {}), blocks };
  });
  joinParagraphs(out, vocabulary, body, sizes);
  // A page that could not be read is still there to be seen. When that is all of them, the file is a scan.
  const unread = out.filter((page) => page.blocks.every((block) => block.kind === "note") && page.blocks.reduce((sum, block) => sum + block.text.length, 0) < 200);
  if (unread.length < out.length) for (const { blocks, width, height } of unread) blocks.unshift({ kind: "figure", text: "", box: { x: 0, y: 0, width, height } });
  return out;
}
