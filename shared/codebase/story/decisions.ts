/** What a decision record says: the problem, what was decided and why, and what was turned down. */
import type { StoryQuote, StoryReason } from "../story-types.js";
import type { DecisionRecord } from "./documents.js";
import { isSameQuote, type Sources } from "./sources.js";
import { fitQuote, holdsPrivate, MAX_QUOTE, openingOf, plainLine, quoteAround, readability, readable, sentencesOf } from "./text.js";

const CONTEXT = /^(?:\d+[.)]?\s*)?(?:context|problem|motivation|background|issue|introduction|why|forces|summary|abstract)\b/i;
const DECISION = /^(?:\d+[.)]?\s*)?(?:the )?(?:decision|resolution|outcome|proposal|solution|rationale)\b/i;
const OPTIONS = /^(?:\d+[.)]?\s*)?(?:considered (?:options|alternatives)|alternatives?|options?|other (?:options|approaches)|rejected|pros and cons|what else)\b/i;
/** A section begins with what matters most in it, so its opening is quoted when it is not too long. */
const OPENING = MAX_QUOTE;
const BECAUSE = /\b(?:because|so that|in order to|to (?:avoid|prevent|ensure|allow|keep|make)|since|as (?:it|this|we)|therefore|due to|instead of|rather than)\b/i;

export interface RecordReasoning {
  problem: StoryQuote | null;
  reasons: StoryReason[];
  turnedDown: StoryQuote[];
  /** Ids of the sections it was taken from, the decision first. */
  sources: string[];
}

export function decisionReasoning(record: DecisionRecord, sources: Sources): RecordReasoning {
  const cited: string[] = [];
  type Section = DecisionRecord["sections"][number] & { source: () => string };
  const sections = record.sections.map((section): Section => {
    let id: string | null = null;
    return { ...section, text: readable(section.text), source: () => { id ??= sources.lines("document", record.path, section.line, Math.min(section.endLine, section.line + 60), section.title ? `${record.title}: ${lower(section.title)}` : record.title, record.date); if (!cited.includes(id)) cited.push(id); return id; } };
  });
  const context = sections.find(({ title }) => CONTEXT.test(title));
  // What a decision was weighed by comes after what was decided.
  const isDriver = ({ title }: Section) => /\bdrivers?\b|\bforces\b|\bcriteria\b/i.test(title);
  const decisions = sections.filter(({ title }) => DECISION.test(title)).sort((a, b) => Number(isDriver(a)) - Number(isDriver(b)));
  const options = sections.filter(({ title }) => OPTIONS.test(title));

  const pick = (section: Section, wants: RegExp): string | null => {
    const sentences = sentencesOf(section.text);
    const opening = openingOf(section.text, sentences, OPENING);
    if (opening && (opening.length >= section.text.trim().length * 0.6 || wants.test(opening))) return opening;
    const scored = sentences.slice(0, 40).map((sentence, at) => ({ at, score: (readability(sentence.text) >= 0.5 && sentence.text.length >= 30 ? 1 : -9) + (wants.test(sentence.text) ? 2 : 0) - at * 0.08 - (/[?:]$/.test(sentence.text) ? 0.8 : 0) }));
    const best = scored.sort((a, b) => b.score - a.score)[0];
    return best && best.score > 0 ? quoteAround(section.text, sentences, best.at, wants) : null;
  };

  let reasons: StoryReason[] = [];
  const quotes: StoryQuote[] = [];
  for (const section of decisions) {
    if (quotes.length >= 2) break;
    const text = pick(section, BECAUSE);
    if (text && !quotes.some((quote) => isSameQuote(quote, { text }))) quotes.push({ text, source: section.source() });
  }
  if (quotes.length) reasons = [{ kind: "design", basis: "stated", text: `The project wrote this decision down${record.status === "superseded" || record.status === "deprecated" ? ", and later changed its mind" : /^(?:rejected|declined|withdrawn)$/.test(record.status) ? " and did not go ahead with it" : ""}.`, quotes }];
  const trouble = context ? pick(context, /\b(?:need|problem|cannot|can't|difficult|hard|should|must|want|issue|currently|no longer|lack|missing|how)\b/i) : null;
  const problem = context && trouble && !quotes.some((quote) => isSameQuote(quote, { text: trouble })) ? { text: trouble, source: context.source() } : null;

  /* Options by name, except the one that was taken. What stands further in describes an option. */
  const taken = new Set(wordsIn(decisions.filter((section) => !isDriver(section)).map(({ text }) => text.trim().slice(0, 500)).join("\n")));
  const turnedDown: StoryQuote[] = [];
  for (const section of options) {
    const items = [...section.text.matchAll(/^( {0,3})(?:([-*+])|\d{1,2}[.)])\s+(\S.*)$/gm)];
    const top = Math.min(...items.map(([, indent]) => indent!.length));
    const isNumbered = items.some(([, indent, mark]) => indent!.length === top && !mark);
    for (const [, indent, mark, item] of items) {
      if (turnedDown.length >= 3) break;
      if (indent!.length > top || (isNumbered && mark)) continue;
      const text = item!.trim();
      const name = plainLine(text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`"]/g, ""), 120).toLowerCase().replace(/^(?:option|alternative)\s*\w{1,2}\s*[:.)-]\s*/, "").replace(/[.;:]$/, "");
      const said = fitQuote(text);
      const words = wordsIn(name);
      if (said === null || !words.length || /^(?:good|bad|pro|con|neutral|\+|-)\b/i.test(name) || name.length < 6 || text.length > 300 || holdsPrivate(text) || /\]\(|https?:/.test(text)) continue;
      if (words.filter((word) => taken.has(word)).length / words.length > 0.85 || turnedDown.some((quote) => isSameQuote(quote, { text }))) continue;
      turnedDown.push({ text: said, source: section.source() });
    }
  }
  return { problem, reasons, turnedDown, sources: cited };
}

const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_.+]{2,}/gu)?.map((word) => word.replace(/[.+]+$/, "")).filter((word) => !/^(?:the|an?|of|to|in|on|for|and|or|with|by|as|is|be)$/.test(word)) ?? [];
const lower = (title: string) => /^[A-Z][a-z]/.test(title) ? title[0]!.toLowerCase() + title.slice(1) : title;
