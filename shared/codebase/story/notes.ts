/** What a line of a changelog or of a release page says: how much it matters, the words to quote from it, and a title made of them. */
import { effect, type Change } from "./changes.js";
import { codeShare, DOING } from "./cues.js";
import type { ChangelogEntry, ChangelogItem } from "./documents.js";
import { shortTitle } from "./messages.js";
import type { Note } from "./reasons.js";
import type { Sources } from "./sources.js";
import { fitQuote, holdsPrivate, isTornOff, isWhole, leansBack, plainLine, quoteAround, readability, readable, sentencesOf } from "./text.js";
import { shared } from "./topics.js";

/** References at the end of a changelog item: ":pr:`2352`", "(#1799, #1810)", "by @name in https://…". */
const LAST_REFERENCES = /(?:[\s,;(]+(?::(?:pr|issue|gh\w*|ticket|pull|user)s?:`[^`]*`|(?:gh-|#)\d+|\[(?:gh-|#)?\d+\](?:\([^)\s]*\))?|by @[\w-]+|(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}|(?:in )?https?:\/\/\S+))+[\s).,;]*$/i;
/** A changelog item without the references in front of it and behind it: `[BUG #820](https://…): `. The rest stays as it was written. */
export const withoutReference = (text: string) => text.replace(LAST_REFERENCES, "").replace(/^(?:\[[^\]]{1,60}\]\([^)]{1,300}\)|\*\*\[?[^*]{1,60}\]?(?:\([^)]{1,300}\))?\*\*|\[?(?:gh-|#)\d+\]?|[A-Z]{3,12} #?\d+|(?=[0-9a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}(?=:))\s*[:.–-]?\s+/, "");

/** Items of a changelog by the number they name, ready to be quoted. */
export function notesByNumber(changelogs: readonly ChangelogEntry[], sources: Sources): ReadonlyMap<string, Note[]> {
  const found = new Map<string, Note[]>();
  for (const { path, version, items } of changelogs) for (const { text, line, endLine, numbers } of items) for (const number of numbers.slice(0, 5)) {
    const note: Note = { text: withoutReference(text), weight: 0.95, source: () => sources.lines("document", path, line, endLine, version ? `Version ${version}` : "Not released yet") };
    const list = found.get(number);
    if (list) list.push(note); else found.set(number, [note]);
  }
  return found;
}

/** What an item says without the ones around it: "remove:" has to be read with the thing that was removed. "change: `req.params` is now an object" can do without. */
const isVerb = (label: string) => !/^(?:breaking|chang\w*)$/i.test(label) && new RegExp(`^(?:${DOING}|new|deprecate|(?:\\w+(?:ed|es|ing)))$`, "i").test(label);

/** How much a new reader would want to know of an item, from about -1 to 6; below 0 for one that cannot be read on its own. */
export function itemWorth(item: ChangelogItem, changes: readonly Change[], intro: string | null): number {
  const text = withoutReference(item.text);
  const first = sentencesOf(readable(text), true)[0]?.text ?? text;
  if (/^(?:deps?|dependenc(?:y|ies))\b|^[\w./@-]+@[~^]?\d/i.test(first)) return -1;
  const whole = item.lead && isVerb(item.lead.label) ? `${item.lead.label} ${first}` : first;
  if (!readability(first) && !readability(whole)) return -1;
  const linked = item.numbers.length ? changes.filter(({ pull, closes }) => (pull && item.numbers.includes(pull)) || closes.some((number) => item.numbers.includes(number))) : [];
  const under = `${item.under} ${item.lead?.label ?? ""}`;
  return (/break|incompatib|highlight|major|important/i.test(under) ? 1.5 : /feature|added|new|change/i.test(under) ? 0.8 : /fix|bug|internal|deprecat/i.test(under) ? -0.4 : 0)
    + (/\b(?:drop(?:s|ped)?|remov\w+|rewr\w+|new|introduc\w+|replac\w+|now|no longer|requires?|support(?:s|ed)?|add(?:s|ed)?|default)\b/i.test(whole) ? 0.6 : 0)
    + (/\b(?:because|so that|in order to|to avoid|instead of)\b/i.test(text) ? 0.7 : 0)
    // What the notes say first about the whole version is what it was about.
    + (intro ? Math.min(2, shared(intro, whole)) * 0.9 : 0)
    + Math.min(2.5, linked.reduce((sum, change) => sum + effect(change), 0)) + (first.length > 200 ? -0.5 : 0) - (/^(?:in order|when|if|while|because|since|as|after|before|to|for)\b/i.test(first) ? 0.8 : 0) + (/\b(?:typo|docs?|documentation|lint|ci)\b/i.test(first) ? -0.8 : 0);
}

/** The words to quote for an item, with the line they begin on when that is above it. */
export function itemQuote(item: ChangelogItem): { text: string; line?: number } | null {
  if (item.lead && isVerb(item.lead.label)) {
    const whole = readable(item.lead.text);
    return whole.length <= 320 && isWhole(whole) && !holdsPrivate(whole) && !whole.includes("\u0000") ? { text: whole, line: item.lead.line } : null;
  }
  const text = readable(withoutReference(item.text));
  // "This also means …" goes on from words that would be left out.
  const first = sentencesOf(text, true).find((sentence) => !sentence.isCut && readability(sentence.text) >= 0.4 && !leansBack(sentence.text));
  const quote = first ? fitQuote(first.text) : null;
  return quote ? { text: quote } : null;
}

/** The sentence that says what a version is about, from what its notes say before they list anything. */
export function introQuote(raw: string): string | null {
  const sentences = sentencesOf(raw).slice(0, 25);
  const best = sentences.map((sentence, at) => ({
    at, worth: (readability(sentence.text) >= 0.6 ? 0 : -9) - at * 0.12 + (/\b(?:headlin\w+|notabl[ey]|highlight\w*|biggest|most (?:important|significant|notable)|main (?:change|feature|goal|focus)|focus\w*|brings?|introduc\w+|rewr\w+|drop(?:s|ped)?|first (?:stable|public)?\s*(?:version|release))\b/i.test(sentence.text) ? 2 : 0)
      + (/\b(?:because|so that|in order to|goal|reason|motivat\w+|which means)\b/i.test(sentence.text) ? 1.2 : 0) + (/\b(?:new|feature|support|breaking|performance|faster)\b/i.test(sentence.text) ? 0.6 : 0)
      - (/:$/.test(sentence.text) ? 3 : 0) - (/\b(?:thank|sponsor|download|install|upgrade (?:guide|now)|see (?:the|below)|changelog|bug fix(?:es)? release|if you|please|released on|patch release|release process|th(?:is|e) (?:entry|changelog|document|file|page|section))\b/i.test(sentence.text) ? 2.5 : 0),
  })).sort((a, b) => b.worth - a.worth)[0];
  const quote = best && best.worth > 1 ? quoteAround(raw, sentences, best.at) : null;
  return quote && !isTornOff(quote, sentences, best!.at) ? quote : null;
}

/** The start of a changelog item as part of a title. */
export function itemTitle({ text: raw, lead }: ChangelogItem, max: number): string {
  const said = (sentencesOf(readable(withoutReference(raw)), true)[0]?.text ?? raw).replace(/\s+/g, " ");
  const plain = plainLine(lead && isVerb(lead.label) ? `${lead.label} ${said}` : said, 400)
    .replace(/[\s,(]*:(?:pr|issue|ghpr|ghissue|gh|pull|ticket|user)s?:`[^`]*`\)?/gi, "").replace(/:[a-z]+:`~?([^`<]+?)(?:\s*<[^>]*>)?`/gi, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_]{2}([^*_]+)[*_]{2}/g, "$1").replace(/`{2}([^`]+)`{2}/g, "`$1`")
    .replace(/^\W*(?:\[?#\d+\]?|(?:BUG|FEATURE|PERF|BREAKING CHANGES?|Feature|Bug)\s*(?:#?\d+)?)\s*[:.]?\s*/i, "").replace(/^(?:\*\*)?[\w /-]{2,20}(?:\*\*)?:\s+/, "").replace(/\s*\(?#\d+\)?/g, "").trim();
  // A title made of paths and names from the code says nothing to someone who is new to it.
  if (plain.split(/\s+/).length < 2 || codeShare(plain) > 0.3) return "";
  const title = shortTitle(lowerFirst(plain), Math.max(20, max));
  // What is cut off must not take back what is left: "is still part of the API, but …".
  const isCut = title.length < plain.replace(/[.\s]+$/, "").length;
  if (isCut && !/\s/.test(title)) return "";
  return codeShare(title) > (title.split(/\s+/).length < 8 ? 0.26 : 0.2) || !isWhole(title) || (isCut && /\b(?:but|except|unless|however|only)\b/i.test(plain)) ? "" : title;
}

/** A title as it goes on after a colon. */
export const lowerFirst = (text: string) => /^[A-Z][a-z]+(?:\s|$)/.test(text) && !/^(?:I|Python|Windows|Linux|Rust|Node|Git|React|Docker|Go|Java|Ruby|Swift|English|Chrome|Safari|Firefox|Mac)\b/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;
