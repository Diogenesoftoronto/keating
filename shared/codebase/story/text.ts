/**
 * Text that strangers wrote, made safe to keep and cut into sentences that can
 * be quoted exactly. Nothing here changes a word of a quote: a sentence that
 * holds an address, a key or a hidden character is passed over instead.
 */
import { clip } from "../analyse/source-text.js";
import { normaliseNewlines } from "../hash.js";
import { ADDRESS_REMOVED, cleanWords, KEY_REMOVED, plainText, redact } from "../plain.js";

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
  return clip(withoutPrivate(first).replace(/\s+/g, " ").trim(), max);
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
}

/** A text ready to be cut into sentences: no more of it than is worth reading, and a gap where HTML comments were. */
export function readable(raw: string, max = MAX_READ): string {
  return normaliseNewlines(raw.slice(0, max)).replaceAll(GAP, " ").replace(/<!--[\s\S]*?(?:-->|$)/g, `\n${GAP}\n`);
}

/** Lines that name things for programs, not for readers: trailers, and references alone on their line. */
const TRAILER = /^(?:[A-Z][A-Za-z]*(?:-[A-Za-z]+)*-by|Entire-[\w-]+|Change-Id|PiperOrigin-RevId|Cr-Commit-Position|git-svn-id|PR-URL|Reviewed-on|Reviewed|Signed off|Bug|Issues?|Tracking issue|Refs?|References?|Close[sd]?|Fix(?:e[sd])?|Resolve[sd]?|Related(?: to)?|See(?: also)?|Link|Links|Cc|Part of|Follow[- ]?up (?:to|of)|Backports?(?: of)?|Version|Tested|Topic|Date|Author|From|To|Subject|X-[\w-]+)\s*:\s/i;
const REFERENCE = /^(?:(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|references|see(?: also)?|part of|related to|supersedes|replaces|depends on|follow[- ]?up (?:to|of)|gh|issue|pr|cc)?[\s:]*(?:[\w.-]+\/[\w.-]+)?(?:#|gh-|!)\d+|https?:\/\/\S+|\(cherry picked from.*\)|[,;&]|and|\.)(?:[\s,;&.]|and)*$/i;
const NOT_PROSE = /^(?:#{1,6}(?:\s|$)|[|>]|<\/?[a-z!][^>]*>|\[[^\]]+\]:|!\[|[=*_~#-]{3,}\s*$|\$ |>>> |\.\.\s|:\w+:|@@ |diff --git|index [0-9a-f]{6,}|[+-]{3} |commit [0-9a-f]{7,}|Merge:? |Traceback |File ".*", line|\s*at \S+ ?\()/i;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+/;
/** A box to tick belongs to a form, not to the author's words. */
const CHECKBOX = /^\s*(?:[-*+•]|\d+[.)])\s+\[[ xX]?\]/;

const ABBREVIATION = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp|esp|Dr|Mr|Mrs|Ms|St|No|Fig|Inc|Ltd|al|viz|aka|ca|jr|sr|dept|vol|pp?)|\b[A-Z])\.$/i;

/**
 * The sentences of a text that a person could be quoted with, in order. Code,
 * tables, forms, trailers, headings and what others said (`> …`) are left out.
 */
export function sentencesOf(text: string): Sentence[] {
  const found: Sentence[] = [];
  let paragraph = 0;
  let section = "";
  let fence = "";
  let open: { start: number; end: number; indent: number } | null = null;
  const close = () => {
    if (!open) return;
    const { start, end, indent } = open;
    open = null;
    paragraph += 1;
    for (const [from, to] of splitSentences(text.slice(start, end))) found.push({ text: text.slice(start + from, start + to), start: start + from, end: start + to, paragraph, section, isItem: indent > 0 });
  };
  const lines = text.split("\n");
  let offset = 0;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const start = offset;
    offset += line.length + 1;
    const mark = /^\s{0,8}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ""; continue; }
    if (mark) { close(); fence = mark; continue; }
    const trimmed = line.trim();
    if (!trimmed || trimmed === GAP) { close(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? (/^\s{0,3}(?:={3,}|-{3,}|~{3,})\s*$/.test(lines[at + 1] ?? "") && !ITEM.test(line) && trimmed.length < 120 ? trimmed : /^\*\*([^*]{2,80})\*\*:?$/.exec(trimmed)?.[1] ?? null);
    if (heading !== null) { close(); section = heading.replace(/[*_`:]/g, "").trim().slice(0, MAX_TITLE); continue; }
    const item = ITEM.exec(line);
    const indent = /^\s*/.exec(line)![0].length;
    // Indented text is an example, unless it carries on a list item.
    const isCode = indent >= 4 && !item && !(open && (open as { indent: number }).indent > 0);
    if (isCode || CHECKBOX.test(line) || NOT_PROSE.test(trimmed) || TRAILER.test(trimmed) || REFERENCE.test(trimmed.replace(/^(?:[-*+•]|\d+[.)])\s+/, ""))) { close(); continue; }
    if (!item && open && isBreak(lines, at)) close();
    if (item) {
      close();
      open = { start: start + item[0].length, end: start + line.trimEnd().length, indent: indent + 1 };
    } else if (open) (open as { end: number }).end = start + line.trimEnd().length;
    else open = { start: start + indent, end: start + line.trimEnd().length, indent: 0 };
  }
  close();
  return found;
}

/** Whether a line ends early on purpose: the first word of the next one would have fitted, so what follows is a new note and not the same sentence. */
function isBreak(lines: readonly string[], at: number): boolean {
  const above = lines[at - 1]!.trimEnd();
  if (/(?:[,(–—-]|\b(?:and|or|the|an?|of|to|in|for|with|that|by|on|is|are|as|from))$/i.test(above)) return false;
  let [from, to] = [at - 1, at];
  while (from > 0 && lines[from - 1]!.trim() && at - from < 40) from -= 1;
  while (to + 1 < lines.length && lines[to + 1]!.trim() && to - at < 40) to += 1;
  const widest = Math.min(100, Math.max(...lines.slice(from, to + 1).map((line) => line.trimEnd().length)));
  return above.length + 1 + (/^\s*(\S+)/.exec(lines[at]!)?.[1]?.length ?? 0) <= Math.max(42, widest - 14);
}

/** Where each sentence of a paragraph starts and ends. */
function splitSentences(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  let from = 0;
  for (const match of text.matchAll(/[.!?]+["')\]”’*_]*(?=\s+["'“‘([*_`]?[\p{Lu}\p{N}`])/gu)) {
    const to = match.index + match[0].length;
    if (ABBREVIATION.test(text.slice(from, match.index + 1)) || /\b\d+\.$/.test(text.slice(Math.max(from, match.index - 3), match.index + 1)) && to - from < 6) continue;
    found.push([from, to]);
    from = to + /^\s*/.exec(text.slice(to))![0].length;
  }
  if (from < text.length) found.push([from, text.length]);
  return found;
}

const MARK_UP = /\]\(|https?:\/\/|<\/?(?:a|b|br|p|em|img|div|sub|sup|kbd|code|table|strong|script|style|iframe|svg|details|summary|h[1-6])\b|:[a-z_]+:/i;

/** How easy a sentence is to read on its own, from 0 for one that cannot be quoted to 1 for plain prose. */
export function readability(sentence: string): number {
  if (sentence.includes(GAP) || holdsPrivate(sentence)) return 0;
  const count = sentence.replace(/`[^`]*`/g, "x").split(/\s+/).filter((word) => /[\p{L}]{2}/u.test(word)).length;
  if (count < 4 || !/[\p{L}]/u.test(sentence)) return 0;
  const marks = sentence.replace(/`[^`]*`/g, "").match(/[{}<>=;|\\$^~]|\(\)|::|->/g)?.length ?? 0;
  if (marks > count / 3) return 0;
  return (MARK_UP.test(sentence) ? 0.45 : 1) * (sentence.length > MAX_QUOTE ? 0.7 : 1) * (count < 7 ? 0.8 : 1) * (marks ? 0.85 : 1);
}

/** Words that only make sense after the sentence before them. */
const LEANS_BACK = /^(?:[-–—]\s*)?(?:(?:if|when|since|because|although|though|while|unless|until|once|as) (?:it|this|that|they|these|those|so|not)|th(?:is|at|ese|ose)|it|they|so|thus|therefore|hence|otherwise|but|however|instead|also|then|here|such|and|or|nor|yet|as (?:a result|such)|because of (?:this|that|it)|for (?:this|that) reason|in (?:that|this|these|those) cases?|in either case|either way|which|whereas|both|neither|doing so|again|likewise|similarly|consequently|additionally|furthermore|moreover)\b/i;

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
  if (!sentence || !readability(sentence.text)) return null;
  const around = sentences.filter(({ paragraph }) => paragraph === sentence.paragraph);
  if (around.length > 1 && around.length < 4 && around.at(-1)!.end - around[0]!.start <= SHORT_PARAGRAPH && around.every((one) => readability(one.text) >= 0.6)) {
    const whole = text.slice(around[0]!.start, around.at(-1)!.end);
    if (!holdsPrivate(whole)) return whole;
  }
  const before = sentences[at - 1];
  if (LEANS_BACK.test(sentence.text) && before?.paragraph === sentence.paragraph && sentence.end - before.start <= MAX_QUOTE) {
    const both = text.slice(before.start, sentence.end);
    if (!both.includes(GAP) && !holdsPrivate(both)) return both;
  }
  return fitQuote(sentence.text, cue);
}

/** Cut a text at its ends, between words, so that it fits a quote and still holds what `cue` finds. */
export function fitQuote(text: string, cue?: RegExp): string {
  if (text.length <= MAX_QUOTE) return text;
  const found = cue ? Math.max(0, text.search(cue)) : 0;
  // Begin at a clause before the telling words when they stand far in.
  let start = 0;
  if (found > MAX_QUOTE * 0.6) {
    const clause = text.slice(0, found).search(/[,;:–—(][^,;:–—(]*$/);
    start = clause >= 0 && found - clause < MAX_QUOTE * 0.6 ? clause + 1 : found;
    start += /^\s*/.exec(text.slice(start))![0].length;
  }
  const cut = text.slice(start, start + MAX_QUOTE);
  const space = cut.search(/\s\S*$/);
  return (start + MAX_QUOTE < text.length && space > MAX_QUOTE * 0.6 ? cut.slice(0, space) : cut).trimEnd();
}
