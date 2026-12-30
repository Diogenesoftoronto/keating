/**
 * Text that strangers wrote, made safe to keep and cut into sentences that can
 * be quoted exactly. Nothing here changes a word of a quote: a sentence that
 * holds an address, a key or a hidden character is passed over instead.
 */
import { clip } from "../analyse/source-text.js";
import { normaliseNewlines } from "../hash.js";
import { ADDRESS_REMOVED, cleanWords, KEY_REMOVED, plainText, redact } from "../plain.js";
import type { CutEnds } from "../types.js";
import { DOING } from "./cues.js";

/** Most of one message, description or document that is looked at. */
export const MAX_READ = 24_000;
export const MAX_QUOTE = 400;
export const MAX_TITLE = 200;

/** Stands where something was taken out, so that no sentence can run across the gap. */
const GAP = "\u0000";

/** Parts of an address that follow the reader about and name no page. */
const FOLLOWING = "utm_\\w+|fbclid|gclid|dclid|msclkid|mc_[ce]id|igshid|ref_src|ref_url|_hs(?:enc|mi)|vero_\\w+|yclid|spm|si|trk|cmpid|ncid";
const TRACKING = new RegExp(`^(?:${FOLLOWING})$`, "i");
const TRACKED = new RegExp(`[?&](?:${FOLLOWING})=[^\\s&#"'<>)\\]]*`, "gi");

/** Whether a text holds an e-mail address, a key, an address that follows its reader, or a character that nobody sees. */
export function holdsPrivate(text: string): boolean {
  return cleanWords(text) !== text || text.search(TRACKED) >= 0;
}

/** A text without the addresses and keys in it, for names and titles, which cannot be left out as a sentence can. */
export function withoutPrivate(text: string): string {
  return redact(text).replaceAll(ADDRESS_REMOVED, "…").replaceAll(KEY_REMOVED, "…").replace(/\s*<\s*…\s*>/g, "").replace(TRACKED, "");
}

/** An address fit to put behind a link: `https`, no account in it and nothing that follows the reader about. Null for anything else. */
export function webAddress(raw: string): string | null {
  if (raw.length > 2000 || !/^https?:\/\/[^\s"'<>\\`{}|]+$/i.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || !/\.[a-z]{2,}$/i.test(url.hostname)) return null;
  url.protocol = "https:";
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  const clean = url.href;
  return clean.length <= 2000 && !holdsPrivate(decodeSafely(clean)) ? clean : null;
}

function decodeSafely(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

/** One line of a stranger's words, for a title or a name: no hidden characters, addresses or keys. */
export function plainLine(raw: string, max = MAX_TITLE): string {
  const first = plainText(raw.slice(0, MAX_READ)).replace(/<!--[\s\S]*?(?:-->|$)/g, " ").normalize("NFC").trim().split("\n")[0]!;
  return clip(withoutPrivate(first.replace(/\s+/g, " ").slice(0, 2000)).replace(/\s+/g, " ").trim(), max);
}

/** What somebody goes by. Null when they gave nothing, or nothing but an address. */
export function plainName(raw: unknown): string | null {
  const name = typeof raw === "string" ? plainLine(raw, 100) : "";
  return /[\p{L}\p{N}]/u.test(name) ? name : null;
}

export interface Sentence {
  /** Exactly as written, line breaks included. */
  text: string;
  /** Offsets into the text `readable` returned. */
  start: number;
  end: number;
  /** Sentences of one paragraph or list item share a number. */
  paragraph: number;
  /** Title of the section it stands in; "" before the first heading. */
  section: string;
  /** It is an item of a list, or part of one. */
  isItem: boolean;
  /** It goes on in a line that is not prose, or began in one, so that these words are only a part of it. */
  isCut: boolean;
}

const labelKey = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
/** `[label]: https://…` on a line of its own. `[^1]: …` is a footnote. */
const DEFINITION = /^ {0,3}\[(?!\^)([^[\]\n]{1,200})\]:[ \t]*\S/gm;
/** `[text][label]`, `[label][]` and `[label]`, but no image, no link that carries its address, and nothing in code. */
const BY_REFERENCE = /(`{1,3})[^`]{1,400}\1(?!`)|(!?)\[([^[\]]{1,300})\](?:\[([^[\]]{0,200})\])?(?![(:])/g;

/**
 * A text without the brackets of links whose address it gives elsewhere, which
 * a quote could not take along. Every line stays where it was, and "[1]" stays
 * too, because the number says nothing without them.
 */
export function withoutReferences(text: string): string {
  const labels = new Set([...text.matchAll(DEFINITION)].map(([, label]) => labelKey(label!)));
  if (!labels.size) return text;
  return text.replace(BY_REFERENCE, (whole, _code, image: string | undefined, words: string | undefined, label: string | undefined) =>
    words === undefined || image || !labels.has(labelKey(label || words)) || (!label && /^\W*\d+\W*$/.test(words)) ? whole : words);
}

/** A text ready to be cut into sentences: no more of it than is worth reading, and a gap where HTML comments were. */
export function readable(raw: string, max = MAX_READ): string {
  return normaliseNewlines(withoutReferences(raw).slice(0, max)).replaceAll(GAP, " ").replace(/<!--[\s\S]*?(?:-->|$)/g, `\n${GAP}\n`);
}

/** Lines that name things for programs, not for readers: trailers, and references alone on their line. */
const TRAILER = /^(?:[A-Z][A-Za-z]*(?:-[A-Za-z]+)*-by|Entire-[\w-]+|Change-Id|PiperOrigin-RevId|Cr-Commit-Position|git-svn-id|PR-URL|Reviewed-on|Reviewed|Signed off|Bug|Issues?|Tracking issue|Refs?|References?|Close[sd]?|Fix(?:e[sd])?|Resolve[sd]?|Related(?: to)?|See(?: also)?|Link|Links|Cc|Part of|Follow[- ]?up (?:to|of)|Backports?(?: of)?|Version|Tested|Topic|Date|Author|From|To|Subject|X-[\w-]+)\s*:\s/i;
const REFERENCE = /^(?:(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|references|see(?: also)?|part of|related to|supersedes|replaces|depends on|follow[- ]?up (?:to|of)|gh|issue|pr|cc)?[\s:]*(?:[\w.-]+\/[\w.-]+)?(?:#|gh-|!)\d+|https?:\/\/\S+|\(cherry picked from.*\)|[,;&]|and|\.)(?:[\s,;&.]|and)*$/i;
const NOT_PROSE = /^(?:#{1,6}(?:\s|$)|[|>]|<\/?[a-z!][^>]*>|\[[^\]]+\]:|!\[|[=*_~#-]{3,}\s*$|\$ |>>> |\.\.\s|:[\w ]+:(?:\s|$)|@@ |diff --git|index [0-9a-f]{6,}|[+-]{3} |commit [0-9a-f]{7,}|Merge:? |Traceback |File ".*", line|\s*at \S+ ?\()/i;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+/;
/** A box to tick belongs to a form, not to the author's words. */
const CHECKBOX = /^\s*(?:[-*+•]|\d+[.)])\s+\[[ xX]?\]/;

const ABBREVIATION = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp|esp|Dr|Mr|Mrs|Ms|St|No|Fig|Inc|Ltd|al|viz|aka|ca|jr|sr|dept|vol|pp?)|\b[A-Z])\.$/i;

/**
 * The sentences of a text that a person could be quoted with, in order. Code,
 * tables, forms, trailers, headings and what others said (`> …`) are left out.
 * In the text of a list item, whose lines after the first stand further in,
 * those lines belong to it and are no code.
 */
export function sentencesOf(text: string, isInItem = false): Sentence[] {
  const found: Sentence[] = [];
  let paragraph = 0;
  let section = "";
  let fence = "";
  /** `depth`: how far in the words of a list item begin; 0 for a paragraph. */
  let open: { start: number; end: number; depth: number; isListed: boolean; isLate: boolean } | null = null;
  /** The line just above was left out, and no empty line stands between. */
  let isBelow = false;
  const close = (isGoingOn = false) => {
    if (!open) return;
    const { start, end, isListed, isLate } = open;
    open = null;
    paragraph += 1;
    const pieces = splitSentences(text.slice(start, end));
    pieces.forEach(([from, to], position) => {
      const said = text.slice(start + from, start + to);
      const isCut = (isLate && position === 0 && /^[\p{Ll}\d]/u.test(said) && !HAS_SUBJECT.test(said)) || (position === pieces.length - 1 && (LEFT_OPEN.test(said) || (isGoingOn && !/[.!?:…]["')\]”’*_]*$/.test(said) && !(/,$/.test(said) && !/^(?:if|when|while|because|since|as|after|before|for)\b/i.test(said)))));
      found.push({ text: said, start: start + from, end: start + to, paragraph, section, isItem: isListed, isCut });
    });
  };
  const lines = text.split("\n");
  let offset = 0;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const start = offset;
    offset += line.length + 1;
    const wasBelow = isBelow;
    isBelow = false;
    const mark = /^\s{0,8}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) { fence = ""; isBelow = true; } continue; }
    if (mark) { close(true); fence = mark; continue; }
    const trimmed = line.trim();
    if (!trimmed || trimmed === GAP) { close(isExample(lines, at)); continue; }
    const isUnderlined = /^\s{0,3}(?:={3,}|-{3,}|~{3,})\s*$/.test(lines[at + 1] ?? "") && !ITEM.test(line) && trimmed.length < 120;
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? (isUnderlined ? trimmed : /^\*\*([^*]{1,79}[^*.!?])\*\*:?$/.exec(trimmed)?.[1] ?? null);
    if (heading !== null) {
      close();
      section = heading.replace(/[*_`:]/g, "").trim().slice(0, MAX_TITLE);
      // The line under it belongs to it, so that what follows is a beginning and not the rest of something.
      if (isUnderlined) { at += 1; offset += lines[at]!.length + 1; }
      continue;
    }
    const item = ITEM.exec(line);
    const indent = /^\s*/.exec(line)![0].length;
    // Indented text is an example, unless it carries on a list item.
    const isCode = indent >= (isInItem ? 8 : 4) && !item && !(open && (open as { depth: number }).depth > 0);
    const isReference = TRAILER.test(trimmed) || REFERENCE.test(trimmed.replace(/^(?:[-*+•]|\d+[.)])\s+/, ""));
    if (isCode || isReference || CHECKBOX.test(line) || NOT_PROSE.test(trimmed)) { close(!isReference); isBelow = true; continue; }
    if (!item && open && isBreak(lines, at)) close();
    if (item) {
      close();
      open = { start: start + item[0].length, end: start + line.trimEnd().length, depth: item[0].length, isListed: true, isLate: false };
    } else if (open) (open as { end: number }).end = start + line.trimEnd().length;
    else open = { start: start + indent, end: start + line.trimEnd().length, depth: isInItem ? 1 : 0, isListed: false, isLate: wasBelow };
  }
  close();
  return found;
}

/** After an example, a line in lower case goes on with the sentence before it, unless it is a clause of its own: "we must be careful not to …". */
const HAS_SUBJECT = /^(?:we|it|you|i|they|this|that|these|there|the|an?)\b/;

/** Ends on a word or a mark that something has to follow. */
const LEFT_OPEN = /(?:[(–—-]|\b(?:and|or|but|the|an?|of|to|into|in|on|at|for|with|that|which|where|by|via|from|as|if|when|while|because|since|so|is|are|was|were|not|than|then|such as|like|e\.g\.?|i\.e\.?))[,:]?$/i;

/** Whether the first line after a gap is an example that belongs to the words before it. */
function isExample(lines: readonly string[], at: number): boolean {
  for (let next = at + 1; next < Math.min(lines.length, at + 3); next += 1) { const line = lines[next]!; if (line.trim()) return /^(?:\s{4,}\S|\s{0,3}(?:`{3,}|~{3,}|>|\||\$ |>>> ))/.test(line); }
  return false;
}

/** A note of its own begins with what was done, or with a capital letter. */
const NEW_NOTE = new RegExp(`^(?:[\\p{Lu}\\d]|(?:${DOING})\\b)`, "u");
const GOES_ON = /^(?:on|in|at|of|to|for|with|and|or|but|that|which|when|if|because|so|from|by|as|the|an?|is|are|was|were|be|it|its|this|than|then|into|not)\b/i;

/** Whether a line ends early on purpose: the first word of the next one would have fitted, so what follows is a new note and not the same sentence. */
function isBreak(lines: readonly string[], at: number): boolean {
  const above = lines[at - 1]!.trimEnd();
  const next = lines[at]!.trim();
  if (/(?:[,(–—-]|\b(?:and|or|the|an?|of|to|in|for|with|that|by|on|is|are|as|from))$/i.test(above)) return false;
  let [from, to] = [at - 1, at];
  while (from > 0 && lines[from - 1]!.trim() && at - from < 40) from -= 1;
  while (to + 1 < lines.length && lines[to + 1]!.trim() && to - at < 40) to += 1;
  const block = lines.slice(from, to + 1).map((line) => line.trimEnd());
  // An address cannot be broken, so a line with one says nothing about how wide the text was meant to be.
  const widest = Math.min(100, Math.max(0, ...block.filter((line) => !/https?:/.test(line)).map((line) => line.length)));
  // Text broken to a width fills every line but the last.
  const isFilled = above.length >= 60 || block.slice(0, -1).every((line) => line.length >= widest - 16);
  if (isFilled && !NEW_NOTE.test(next)) return false;
  // Notes put one below the other: short lines, none of which ends or goes on like a sentence.
  if (widest < 64 && !block.some((line) => /[.,;:!?]$/.test(line)) && !GOES_ON.test(next)) return true;
  return above.length + 1 + (/^\S+/.exec(next)?.[0].length ?? 0) <= Math.max(42, widest - 14);
}

const CLOSES: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{", "”": "“", "»": "«" };
/** A pair is not looked for further away than this; what is left open for longer was never meant as one. */
const MOST_BETWEEN = 1200;

/**
 * The brackets and quotation marks of a text that belong together, from the
 * opening one to behind the closing one, and whether any is left without its
 * other half. An apostrophe is neither: "users' data", "'90s".
 */
function pairsIn(text: string): { pairs: Array<[number, number]>; isWhole: boolean } {
  const pairs: Array<[number, number]> = [];
  const open: Array<{ mark: string; at: number }> = [];
  let isWhole = true;
  const close = (mark: string, at: number, length = 1): boolean => {
    let position = open.length - 1;
    while (position >= 0 && open[position]!.mark !== mark) position -= 1;
    if (position < 0 || at - open[position]!.at > MOST_BETWEEN) return false;
    // Whatever was opened inside and not closed stays without its other half.
    if (position < open.length - 1) isWhole = false;
    pairs.push([open[position]!.at, at + length]);
    open.length = position;
    return true;
  };
  for (const { 0: mark, index: at } of text.matchAll(/`+|\*\*|["'“”‘’«»()[\]{}]/g)) {
    const [before, after] = [text[at - 1] ?? " ", text[at + mark.length] ?? " "];
    if (open.at(-1)?.mark[0] === "`" && mark !== open.at(-1)!.mark) continue;
    if (mark[0] === "`" || mark === "**" || mark === "\"") { if (!close(mark, at, mark.length)) open.push({ mark, at }); continue; }
    if (mark === "'" || mark === "‘" || mark === "’") {
      const [opens, closes] = [!/[\p{L}\p{N}]/u.test(before) && /\S/.test(after), /\S/.test(before) && !/[\p{L}\p{N}]/u.test(after)];
      if (closes && close("'", at)) continue;
      if (opens && !/^(?:\d\ds|em|til|tis|twas|cause|n)\b/i.test(text.slice(at + 1, at + 6))) open.push({ mark: "'", at });
      // "Life!'" ends a quotation; "users'" only ends a word.
      else if (closes && /[.!?,;:)\]”"]/.test(before)) isWhole = false;
      continue;
    }
    // ":)" is a smile, and "a)" numbers a point.
    if (mark === ")" && (/[:;][-']?$/.test(text.slice(Math.max(0, at - 2), at)) || (!open.some((one) => one.mark === "(") && /(?:^|\s)\w{1,2}$/.test(text.slice(Math.max(0, at - 3), at))))) continue;
    if (mark === "(" && /[:;]-?$/.test(text.slice(Math.max(0, at - 2), at))) continue;
    if (mark in CLOSES) { if (!close(CLOSES[mark]!, at)) isWhole = false; } else open.push({ mark, at });
  }
  return { pairs, isWhole: isWhole && open.length === 0 };
}

/** Whether every bracket and quotation mark that opens in a text also closes in it, and the other way round. */
export const isWhole = (text: string): boolean => pairsIn(text).isWhole;

/** Where each sentence of a paragraph starts and ends. What stands in quotation marks or brackets is never cut. */
function splitSentences(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  const inside = new Uint8Array(text.length + 1);
  for (const [start, end] of pairsIn(text).pairs) if (end - start <= MOST_BETWEEN) inside.fill(1, start + 1, end);
  let from = 0;
  for (const match of text.matchAll(/[.!?]+["')\]”’*_]*(?=\s+["'“‘([*_`]?[\p{Lu}\p{N}`])/gu)) {
    const to = match.index + match[0].length;
    if (inside[to]) continue;
    if (ABBREVIATION.test(text.slice(Math.max(from, match.index - 12), match.index + 1)) || /\b\d+\.$/.test(text.slice(Math.max(from, match.index - 3), match.index + 1)) && to - from < 6) continue;
    found.push([from, to]);
    from = to + /^\s*/.exec(text.slice(to))![0].length;
  }
  if (from < text.length) found.push([from, text.length]);
  return found;
}

const MARK_UP = /\]\(|https?:\/\/|<\/?(?:a|b|br|p|em|img|div|sub|sup|kbd|code|table|strong|script|style|iframe|svg|details|summary|h[1-6])\b|:[a-z_]+:/i;

/** How easy a sentence is to read on its own, from 0 for one that cannot be quoted to 1 for plain prose. */
export function readability(sentence: string): number {
  if (sentence.includes(GAP) || holdsPrivate(sentence) || !isWhole(sentence) || /^test_\w+\(?/.test(sentence)) return 0;
  // What stands in code is a name, whatever signs it holds: "`db::Db::events` has been dropped".
  const plain = sentence.replace(/`[^`]*`/g, "x");
  const count = plain.split(/\s+/).filter((word) => /[\p{L}]{2}/u.test(word)).length;
  if (count < 4 || !/[\p{L}]/u.test(sentence)) return 0;
  const marks = plain.match(/[{}<>=;|\\$^~]|\(\)|::|->/g)?.length ?? 0;
  if (marks > count / 3) return 0;
  return (MARK_UP.test(plain) ? 0.45 : 1) * (sentence.length > MAX_QUOTE ? 0.7 : 1) * (count < 7 ? 0.8 : 1) * (marks ? 0.85 : 1);
}

/** Words that only make sense after the sentence before them. */
const LEANS_BACK = /^(?:[-–—]\s*)?(?:(?:if|when|since|because|although|though|while|unless|until|once|as) (?:it|this|that|they|these|those|so|not)|th(?:is|at|ese|ose)|its?|they|their|so|thus|therefore|hence|otherwise|but|however|instead|also|then|here|such|and|or|nor|yet|as (?:a result|such)|because of (?:this|that|it)|for (?:this|that) reason|in (?:that|this|these|those|such) \w+|in either case|either way|which|whereas|both|neither|doing so|each (?:one|of (?:them|these|those))|again|likewise|similarly|consequently|additionally|furthermore|moreover|still|even so|in part|partly|mainly|mostly|in particular|namely|the (?:latter|former|other)|(?:i|we) (?:want|need|did|do|added?|made|like|think|chose) (?:this|that|it|so))\b/i;

/** Whether a text speaks of something that stands before it. "This version" is what every note is about. */
export const leansBack = (text: string): boolean => LEANS_BACK.test(text) && !/^this (?:release|version)\b/i.test(text);

/** These begin a paragraph as well, and still speak of the end of the one before. */
const POINTS_UP = /^this (?:is because|is why|means|way|was because|happen(?:s|ed) (?:because|when|since))\b/i;

/** A paragraph this short is quoted whole: its sentences explain each other. */
const SHORT_PARAGRAPH = 240;

/**
 * The words to quote for one sentence: the sentence itself, with the rest of a
 * short paragraph or with the sentence before it when it cannot be understood
 * alone, cut at the ends to fit. An exact part of the text. Null when nothing
 * there can be quoted.
 */
export function quoteAround(text: string, sentences: readonly Sentence[], at: number, cue?: RegExp): string | null {
  const sentence = sentences[at];
  if (!sentence || sentence.isCut || !readability(sentence.text)) return null;
  const around = sentences.filter(({ paragraph }) => paragraph === sentence.paragraph);
  if (around.length > 1 && around.length < 4 && around.at(-1)!.end - around[0]!.start <= SHORT_PARAGRAPH && around.every((one) => !one.isCut && readability(one.text) >= 0.6)) {
    const whole = text.slice(around[0]!.start, around.at(-1)!.end);
    if (!holdsPrivate(whole) && isWhole(whole)) return whole;
  }
  const before = sentences[at - 1];
  if (before && belongTo(before, sentence) && !before.isCut && sentence.end - before.start <= MAX_QUOTE && !/[^\s]/.test(text.slice(before.end, sentence.start))) {
    const both = text.slice(before.start, sentence.end);
    if (!both.includes(GAP) && !holdsPrivate(both) && isWhole(both)) return withoutEnd(both);
  }
  const alone = fitQuote(sentence.text, cue);
  return alone && withoutEnd(alone);
}

/** As much of the beginning of a text as fits, up to the end of a sentence, when all of it can be quoted. Null when the first sentence already cannot. */
export function openingOf(text: string, sentences: readonly Sentence[], most: number): string | null {
  const [first] = sentences;
  if (!first || first.isCut || readability(first.text) < 0.4) return null;
  let end = first.end;
  for (const next of sentences.slice(1)) {
    // Nothing but space, or the mark of a list item, may lie between what is quoted.
    if (next.isCut || next.section !== first.section || next.end - first.start > most || readability(next.text) < 0.4 || !/^\s*(?:(?:[-*+•]|\d{1,3}[.)])\s+)?$/.test(text.slice(end, next.start))) break;
    end = next.end;
  }
  // A line that announces a list says nothing without it.
  const quote = text.slice(first.start, end);
  return quote.length <= MAX_QUOTE && isWhole(quote) && !holdsPrivate(quote) ? withoutEnd(quote) : fitQuote(first.text);
}

/** A colon or a comma at the end promises something that the quote does not show. */
const withoutEnd = (text: string) => text.replace(/\s*[:,;–—-]+$/, "");

/** Whether a sentence cannot be understood without the one before it. */
function belongTo(before: Sentence, { text, paragraph, section }: Sentence): boolean {
  const start = text.slice(0, 80).replace(/\s+/g, " ");
  return (LEANS_BACK.test(start) && before.paragraph === paragraph) || (POINTS_UP.test(start) && before.paragraph === paragraph - 1 && before.section === section);
}

/** Whether a quote leaves out the sentence before it, without which it cannot be understood. */
export function isTornOff(quote: string, sentences: readonly Sentence[], at: number): boolean {
  const [before, sentence] = [sentences[at - 1], sentences[at]];
  return before !== undefined && sentence !== undefined && belongTo(before, sentence) && !quote.startsWith(before.text.slice(0, 40));
}

/**
 * Cut a text at its ends, between words, so that it fits a quote and still holds
 * what `cue` finds. Null when that would leave a bracket or a quotation without
 * its other half.
 */
export function fitQuote(text: string, cue?: RegExp): string | null {
  if (text.length <= MAX_QUOTE) return isWhole(text) ? text : null;
  const found = cue ? Math.max(0, text.search(cue)) : 0;
  // Begin at a clause before the telling words when they stand far in.
  let start = 0;
  if (found > MAX_QUOTE * 0.6) {
    const clause = text.slice(0, found).search(/[,;:–—(][^,;:–—(]*$/);
    start = clause >= 0 && found - clause < MAX_QUOTE * 0.6 ? clause + 1 : found;
    start += /^\s*/.exec(text.slice(start))![0].length;
  }
  let cut = text.slice(start, start + MAX_QUOTE);
  if (start + MAX_QUOTE >= text.length) return isWhole(cut) ? cut.trimEnd() : null;
  for (let tries = 0; tries < 40; tries += 1) {
    const space = cut.search(/\s\S*$/);
    if (space < MAX_QUOTE * 0.5) return null;
    cut = cut.slice(0, space).trimEnd();
    if (isWhole(cut)) return cut;
  }
  return null;
}

/** References at the end of a changelog item: ":pr:`2352`", "(#1799, #1810)", "by @name in https://…". */
const LAST_REFERENCES = /(?:[\s,;(]+(?::(?:pr|issue|gh\w*|ticket|pull|user)s?:`[^`]*`|(?:gh-|#)\d+|\[(?:gh-|#)?\d+\](?:\([^)\s]*\))?|by @[\w-]+|(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}|(?:in )?https?:\/\/\S+))+[\s).,;]*$/i;
/** A changelog item without the references in front of it and behind it: `[BUG #820](https://…): `. The rest stays as it was written. */
export const withoutReference = (text: string) => text.replace(LAST_REFERENCES, "").replace(/^(?:\[[^\]]{1,60}\]\([^)]{1,300}\)|\*\*\[?[^*]{1,60}\]?(?:\([^)]{1,300}\))?\*\*|\[?(?:gh-|#)\d+\]?|[A-Z]{3,12} #?\d+|(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}(?=:))\s*[:.–-]?\s+/, "");

/** Finds out whether words were cut out of the middle of a sentence, from the text they were taken from. */
export function cutsOf(words: string, source: string): CutEnds {
  // A quote leaves out the brackets of a link, so the words can stand in the text only as it was read.
  const whole = source.includes(words) ? source : readable(source, Infinity);
  const at = whole.indexOf(words);
  if (at < 0) return {};
  const end = at + words.length;
  // Between quotation marks, as the description in a package file is, they are all there is.
  if (/["'`“]/.test(whole[at - 1] ?? "") && /["'`”]/.test(whole[end] ?? "")) return {};
  // Nothing far behind them can be a part of the same sentence.
  const sentences = sentencesOf(whole.slice(0, end + MOST_BETWEEN));
  const first = sentences.find((one) => one.start <= at && one.end > at);
  const last = sentences.find((one) => one.start < end && one.end >= end);
  // The number of a pull request in front of a sentence or behind it is no part of it, and what a sentence announces is.
  const isCutBefore = first !== undefined && /[\p{L}\p{N}]/u.test(withoutReference(`${whole.slice(first.start, at)}.`));
  const isCutAfter = last !== undefined && !ENDED.test(words) && (last.isCut || /[\p{L}\p{N}:]/u.test(withoutReference(`.${whole.slice(end, last.end)}`)));
  return { ...(isCutBefore ? { isCutBefore } : {}), ...(isCutAfter ? { isCutAfter } : {}) };
}

/** Whoever wrote it ended the sentence here. */
const ENDED = /[.!?…:;。！？]["'”’)\]*_`]*$/;

/** A quote as it is shown, with a mark where the sentence goes on without it. */
export function asShown({ text, isCutBefore, isCutAfter }: CutEnds & { text: string }): string {
  return `${isCutBefore ? "… " : ""}${text}${isCutAfter ? " …" : ""}`;
}
