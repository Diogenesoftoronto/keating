/**
 * Text that strangers wrote, made safe to keep and cut into sentences that can
 * be quoted exactly. Nothing here changes a word of a quote: a sentence that
 * holds an address, a key or a hidden character is passed over instead.
 */
import { clip } from "../analyse/source-text.js";
import { normaliseNewlines } from "../hash.js";

/** Most of one message, description or document that is looked at. */
export const MAX_READ = 24_000;
export const MAX_QUOTE = 400;
export const MAX_TITLE = 200;

/** Control characters, and characters that show nothing or turn the text around them. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
/** Stands where something was taken out, so that no sentence can run across the gap. */
const GAP = "\u0000";

const ADDRESS = /[\p{L}\p{N}._%+'-]+(?:@|\s?[[({<]\s?at\s?[\])}>]\s?)[\p{L}\p{N}-]+(?:(?:\.|\s?[[({<]\s?dot\s?[\])}>]\s?)[\p{L}\p{N}-]+)*(?:\.|\s?[[({<]\s?dot\s?[\])}>]\s?)[\p{L}]{2,}|[\w.+-]+@(?:localhost|[\w-]+\.local)\b/giu;
const SECRET = new RegExp([
  "-----BEGIN [A-Z ]*PRIVATE KEY",
  "\\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[abeoprs]-|sk-|sk_live_|sk_test_|rk_live_|pk_live_|whsec_|shpat_|dop_v1_|figd_|lin_api_|phc_|phx_|pypi-|sntrys_|AGE-SECRET-KEY-)[A-Za-z0-9_-]{12,}",
  "\\b(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{14,}\\b", "\\bAIza[A-Za-z0-9_-]{30,}", "\\bya29\\.[A-Za-z0-9_-]{20,}", "\\bSG\\.[A-Za-z0-9_-]{16,}",
  "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", "\\b(?:Bearer|Basic) +[A-Za-z0-9+/._~=-]{16,}",
  "\\b(?:pass(?:word|wd|phrase)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[\"']? ?[:=] ?[\"']?[^\\s\"'`<>,;]{8,}",
  "\\b[a-z][a-z0-9+.-]*://[^\\s/:@]+:[^\\s/@]+@",
].join("|"), "gi");
/** A long run without a break that mixes letters of both cases with digits, as keys do and words do not. */
const LONG_RUN = /[A-Za-z0-9_+/=-]{28,}/g;

function isKeyLike(run: string): boolean {
  if (/^[0-9a-f]+$/i.test(run)) return run.length !== 40 && run.length !== 64 && run.length >= 32;
  if (run.includes("/") && /[a-z]{3,}\/|\/[a-z]{3,}/.test(run)) return false;
  const digits = run.match(/\d/g)?.length ?? 0;
  return digits >= 4 && /[a-z]/.test(run) && /[A-Z]/.test(run) && !/^[A-Za-z]+(?:[-_][A-Za-z]+)+\d*$/.test(run);
}

/** Whether a text holds an e-mail address or anything that looks like a key, a password or a token. */
export function holdsPrivate(text: string): boolean {
  if (text.search(ADDRESS) >= 0 || text.search(SECRET) >= 0) return true;
  for (const [run] of text.matchAll(LONG_RUN)) if (isKeyLike(run)) return true;
  return false;
}

/** A text without the addresses and keys in it, for names and titles, which cannot be left out as a sentence can. */
export function withoutPrivate(text: string): string {
  return text.replace(SECRET, "…").replace(/<\s*[^<>\s]*@[^<>\s]*\s*>/g, "").replace(ADDRESS, "…").replace(LONG_RUN, (run) => isKeyLike(run) ? "…" : run);
}

const TRACKING = /^(?:utm_\w+|fbclid|gclid|dclid|msclkid|mc_[ce]id|igshid|ref_src|ref_url|_hs(?:enc|mi)|vero_\w+|yclid|spm|si|trk|cmpid|ncid)$/i;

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
  const first = normaliseNewlines(raw.slice(0, MAX_READ)).replace(/<!--[\s\S]*?(?:-->|$)/g, " ").replace(HIDDEN, "").trim().split("\n")[0]!;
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
}

/**
 * A text ready to be cut into sentences: no more of it than is worth reading,
 * and a gap where HTML comments and hidden characters were.
 */
export function readable(raw: string, max = MAX_READ): string {
  return normaliseNewlines(raw.slice(0, max)).replace(/<!--[\s\S]*?(?:-->|$)/g, `\n${GAP}\n`).replace(HIDDEN, GAP);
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
    const { start, end } = open;
    open = null;
    paragraph += 1;
    for (const [from, to] of splitSentences(text.slice(start, end))) found.push({ text: text.slice(start + from, start + to), start: start + from, end: start + to, paragraph, section });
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
    if (item) {
      close();
      open = { start: start + item[0].length, end: start + line.trimEnd().length, indent: indent + 1 };
    } else if (open) (open as { end: number }).end = start + line.trimEnd().length;
    else open = { start: start + indent, end: start + line.trimEnd().length, indent: 0 };
  }
  close();
  return found;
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
const LEANS_BACK = /^(?:[-–—]\s*)?(?:th(?:is|at|ese|ose)|it|they|so|thus|therefore|hence|otherwise|but|however|instead|also|then|here|such|and|or|nor|yet|as (?:a result|such)|because of (?:this|that|it)|for (?:this|that) reason|in (?:that|this|these|those) cases?|in either case|either way|which|whereas|both|neither|doing so|again|likewise|similarly|consequently|additionally|furthermore|moreover)\b/i;

/**
 * The words to quote for one sentence: the sentence itself, with the one before
 * it when it cannot be understood alone, cut at the ends to fit. An exact part
 * of the text. Null when nothing there can be quoted.
 */
export function quoteAround(text: string, sentences: readonly Sentence[], at: number, cue?: RegExp): string | null {
  const sentence = sentences[at];
  if (!sentence || !readability(sentence.text)) return null;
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
