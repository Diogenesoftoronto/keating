/**
 * From a card, which someone wrote about a paper, to what the open index holds.
 * A card quotes the paper; here every quote is looked up in the paper's own
 * text, given its page, and refused when it is not there. The page numbers, the
 * sections and the counts come from the paper, never from the card.
 */
import { seededRandom, shuffled } from "../codebase/hash.js";
import { readLicence, type PaperLicence } from "./licence.js";
import { INDEX_VERSION, isReaders, isSlug, isWriter, validateOpenIndex, validateOutline, validateQuestions, type CardReader, type CardWriter, type IndexedPaper, type OpenPaperIndex, type PaperGroup, type PaperLevel, type PaperOutline, type PaperQuestions } from "./open-index.js";
import { findQuote, isWritten } from "./passage.js";
import { countWords, readFigures, readSections, sectionAt } from "./sections.js";
import type { PaperPage, PaperQuestion, PaperQuestionPayload, PaperSection, Passage } from "./types.js";

interface CardQuestionBase {
  /** Kept for good: answers are stored under it. */
  id: string;
  ask: string;
  /** Why the quotes settle it. */
  why: string;
  /** Words of the paper that settle it. With a page only when they stand on more than one. */
  quotes: Array<string | Passage>;
}
export type CardQuestion = CardQuestionBase & (
  /** The first option is the right one. They are mixed before anyone sees them. */
  | { kind: "predict" | "passage"; options: string[] }
  /** The steps of the argument, in order. */
  | { kind: "argument"; steps: string[] }
  /** Claims, each with the evidence the paper gives for it. */
  | { kind: "claims"; pairs: Array<[claim: string, evidence: string]> }
  /** Statements under the heading they belong to, such as "What they found" and "What it cannot show". */
  | { kind: "limits"; groups: Record<string, string[]> }
);

/** What is written about one paper: `data/open-papers/<slug>.json`. */
export interface PaperCard {
  key: string;
  writer: CardWriter;
  /** People who read this card with the paper beside them. Empty as long as nobody has. */
  readers: CardReader[];
  field: string;
  level: PaperLevel;
  summary: string;
  before: string[];
  after: string[];
  code?: string[];
  /** The page that states the licence, when the registers of papers do not hold it. */
  licence?: { url: string; readAt: string };
  about: { who: string; why: string };
  /** What each section does, under its title. */
  sections?: Record<string, string>;
  terms: Array<{ term: string; meaning: string }>;
  /** What to look for in a figure or table, under its label. */
  figures?: Record<string, string>;
  questions: CardQuestion[];
}

/** What the paper's source says about it, and the file its pages are counted in. */
export type PaperFacts = Pick<IndexedPaper, "also" | "title" | "authors" | "year" | "venue" | "licence" | "source" | "pdf">;

/** Everything wrong with a card at once, so that it can be put right in one go. */
export class CardError extends Error {
  constructor(readonly slug: string, readonly problems: readonly string[]) { super(`${slug}: ${problems.join(" ")}`); }
}

const HEADINGS: Record<CardQuestion["kind"], [question: PaperQuestionPayload["level"], items?: string, choices?: string]> = {
  predict: ["analysis"], passage: ["comprehension"], argument: ["analysis"], claims: ["comprehension", "Claim", "Evidence"], limits: ["analysis", "Statement", "What it is"],
};
const letters = "abcdefgh";
/** "The last pair", "the first rests on": places that change when the pairs are mixed. */
const BY_PLACE = /\bthe (?:first|second|third|fourth|fifth|last|former|latter)\b/i;

function payload(slug: string, question: CardQuestion): PaperQuestionPayload {
  const { id, kind, ask, why } = question;
  const [level, itemLabel, choiceLabel] = HEADINGS[kind];
  const random = (what: string) => seededRandom(`${slug} ${id} ${what}`);
  const base = { id, prompt: ask, explanation: why, level };
  switch (kind) {
    case "predict": case "passage": {
      const mixed = shuffled(question.options, random("options"));
      return { ...base, kind: "multiple_choice", choices: mixed.map((label, at) => ({ id: letters[at]!, label })), correctAnswer: letters[mixed.indexOf(question.options[0]!)]! };
    }
    case "argument": {
      const mixed = shuffled(question.steps, random("steps"));
      return { ...base, kind: "ordering", items: mixed.every((step, at) => step === question.steps[at]) ? [...mixed.slice(1), mixed[0]!] : mixed, correctAnswers: question.steps };
    }
    case "claims": {
      const pairs = shuffled(question.pairs, random("claims"));
      const evidence = shuffled(question.pairs.map((pair) => pair[1]), random("evidence"));
      const matches = pairs.map((pair) => letters[evidence.indexOf(pair[1])]!);
      return { ...base, kind: "matching", itemLabel, choiceLabel, uniqueMatches: true, items: pairs.map((pair) => pair[0]), choices: evidence.map((label, at) => ({ id: letters[at]!, label })), correctMatches: matches, correctAnswer: pairs.map((pair, at) => `${pair[0]}:${matches[at]}`).join("; ") };
    }
    case "limits": {
      const names = Object.keys(question.groups);
      const items = shuffled(names.flatMap((name, at) => question.groups[name]!.map((label) => ({ label, group: letters[at]! }))), random("items"));
      return { ...base, kind: "classification", itemLabel, choiceLabel, items: items.map((item) => item.label), choices: names.map((label, at) => ({ id: letters[at]!, label })), correctMatches: items.map((item) => item.group), correctAnswer: items.map((item) => `${item.label}:${item.group}`).join("; ") };
    }
  }
}

/** Finds words of the paper outside its references, wherever they stand. */
function finder(pages: readonly PaperPage[]) {
  return (quote: string, page?: number): Array<Passage & { block: number }> => pages.filter((one) => page === undefined || one.number === page).flatMap((one) => one.blocks.flatMap((block, at) => {
    const span = isWritten(block) && block.kind !== "reference" ? findQuote(block.text, quote) : undefined;
    return span ? [{ page: one.number, block: at, quote: block.text.slice(span.start, span.end) }] : [];
  }));
}

const isWordsOnly = (text: string) => !/[—→←!]|\p{Extended_Pictographic}/u.test(text);

/** Makes a card into what the index holds, or throws a `CardError` that lists all that is wrong with it. */
export function prepareCard(slug: string, card: PaperCard, facts: PaperFacts, pages: readonly PaperPage[]): { entry: IndexedPaper; outline: PaperOutline; questions: PaperQuestions } {
  const problems: string[] = [];
  const say = (problem: string) => { problems.push(problem); };
  const find = finder(pages);
  const sections = readSections(pages);
  const drawn = readFigures(pages);

  if (!isSlug(slug)) say("The name of the file has to be words and numbers with hyphens, such as murre-2015.");
  if (!isWriter(card.writer)) say("Say who wrote the card: “writer” needs a name, whether that is a “person” or a “model”, and the day (“on”), such as 2026-12-29.");
  if (!isReaders(card.readers)) say("Say who has read the card with the paper beside them: “readers” is a list of people, each with a name and a day (“on”). Leave the list empty as long as nobody has.");
  for (const [path, text] of written(card)) if (!isWordsOnly(text)) say(`${path} uses a long dash, an arrow, an exclamation mark or an emoji.`);

  const titled = new Map<string, PaperSection>(sections.map((section) => [section.title, section]));
  for (const title of Object.keys(card.sections ?? {})) if (!titled.has(title)) say(`There is no section “${title}”. The paper has: ${sections.map((section) => section.title).join(", ")}.`);
  const labels = new Set(drawn.map((figure) => figure.label));
  for (const label of Object.keys(card.figures ?? {})) if (!labels.has(label)) say(`There is no “${label}”. The paper has: ${[...labels].join(", ") || "none"}.`);

  const terms = card.terms.flatMap(({ term, meaning }) => {
    const [first] = find(term);
    if (!first) say(`The word “${term}” is not in the paper.`);
    return first ? [{ term, meaning, page: first.page }] : [];
  });

  const questions = card.questions.map((question): PaperQuestion => {
    const passages: Array<Passage & { block: number }> = question.quotes.flatMap((entry) => {
      const { page, quote } = typeof entry === "string" ? { page: undefined, quote: entry } : entry;
      const found = find(quote, page);
      if (!found.length) say(`${question.id}: the paper does not say “${quote}”${page === undefined ? "" : ` on page ${page}`}.`);
      if (new Set(found.map((one) => one.page)).size > 1) say(`${question.id}: “${quote}” stands on pages ${found.map((one) => one.page).join(" and ")}. Name the page.`);
      if (quote.length < 25) say(`${question.id}: “${quote}” is too short to settle anything.`);
      return found.slice(0, 1);
    });
    if (/\b(?:[Oo]ption|[Aa]nswer|[Cc]hoice)s? [A-H]\b/.test(question.why)) say(`${question.id}: options are mixed, so the explanation cannot call one by its letter.`);
    if ((question.kind === "claims" || question.kind === "limits") && BY_PLACE.test(question.why)) say(`${question.id}: pairs and statements are mixed, so the explanation cannot call one by its place.`);
    const [first] = passages;
    return {
      id: question.id, kind: question.kind, ...(question.kind === "passage" && first ? { section: sectionAt(sections, first.page, first.block) } : {}),
      question: payload(slug, question), passages: passages.map(({ page, quote }) => ({ page, quote })),
    };
  });

  const kinds = card.questions.map((question) => question.kind);
  if (kinds.filter((kind) => kind === "predict").length !== 1) say("A card asks for one guess before reading.");
  if (kinds.filter((kind) => kind === "passage").length < 3) say("A card needs at least three questions that one passage settles.");
  if (!kinds.some((kind) => kind === "argument" || kind === "claims" || kind === "limits")) say("A card needs a question about the whole argument: its order, its claims and evidence, or its limits.");
  const chosen = card.questions.flatMap((question) => question.kind === "predict" || question.kind === "passage" ? [question.options] : []);
  const longest = chosen.filter(([right = "", ...others]) => others.every((other) => right.length > other.length * 1.1)).length;
  if (chosen.length > 3 && longest * 2 > chosen.length) say(`The right option is the longest in ${longest} of ${chosen.length} questions, so it can be told by its length.`);

  const outline: PaperOutline = {
    version: INDEX_VERSION, slug, about: card.about,
    sections: sections.map(({ title, number, page, back }) => ({ title, ...(number ? { number } : {}), page, ...(back ? { back } : {}), ...(card.sections?.[title] && titled.get(title)?.page === page ? { says: card.sections[title] } : {}) })),
    terms, figures: drawn.map(({ label, page }) => ({ label, page, ...(card.figures?.[label] ? { says: card.figures[label] } : {}) })),
  };
  const bank: PaperQuestions = { version: INDEX_VERSION, slug, questions };
  const entry: IndexedPaper = {
    slug, key: card.key, also: facts.also.filter((key) => key !== card.key), title: facts.title, authors: facts.authors, year: facts.year, venue: facts.venue, field: card.field, summary: card.summary,
    licence: facts.licence, source: facts.source, pdf: facts.pdf, pages: pages.length, words: countWords(pages, sections), level: card.level, before: card.before, after: card.after, code: card.code ?? [], questions: questions.length,
    writer: card.writer, readers: card.readers,
  };
  if (!problems.length && !validateOutline(outline)) say("Its sections, words or figures are not in the form the index holds: a text may be too long, or empty.");
  if (!problems.length && !validateQuestions(bank)) say("Its questions are not in the form the index holds: an option may appear twice, a list may be too long, or a text may be empty.");
  if (problems.length) throw new CardError(slug, problems);
  return { entry, outline, questions: bank };
}

/** Every text a card's writer put into words, and where it is. Quotes are the paper's own. */
function* written(value: unknown, path = ""): Generator<[path: string, text: string]> {
  if (typeof value === "string") { if (!/(?:^|\.)(?:quotes|key|licence|code|quote|writer|readers)\b/.test(path)) yield [path, value]; return; }
  if (typeof value !== "object" || value === null) return;
  for (const [key, inner] of Object.entries(value)) yield* written(inner, path ? `${path}.${key}` : key);
}

export interface IndexCard { title: string; about: string; licence: string; groups: PaperGroup[] }

/** Puts the entries together in the order of the groups. */
export function assembleIndex(card: IndexCard, entries: ReadonlyMap<string, IndexedPaper>): OpenPaperIndex {
  const licence: PaperLicence | undefined = readLicence(card.licence);
  const papers = card.groups.flatMap((group) => group.papers.map((slug) => {
    const entry = entries.get(slug);
    if (!entry) throw new CardError("index", [`The group “${group.question}” names ${slug}, which has no card.`]);
    return entry;
  }));
  const left = [...entries.keys()].filter((slug) => !papers.some((paper) => paper.slug === slug));
  if (left.length) throw new CardError("index", [`No group holds ${left.join(", ")}.`]);
  const index = { version: INDEX_VERSION, title: card.title, about: card.about, licence, checked: papers.map((paper) => paper.licence.checked).sort().at(-1), groups: card.groups, papers };
  if (!validateOpenIndex(index)) throw new CardError("index", ["The index is not in its own form: a text may be too long, a paper may stand in two groups, or a licence may not allow it here."]);
  return index;
}
