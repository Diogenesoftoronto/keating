/**
 * The open index of papers: what each file in `web/public/papers/` holds, and
 * the checks a file passes before anyone sees it. The same checks run in the
 * script that makes the index, in the tests and in the page that reads it.
 */
import { integer, isWebAddress, list, oneOf, prose, shape, text, words, type Check } from "../codebase/validate.js";
import { isOpenLicence, readLicence, type PaperLicence } from "./licence.js";
import { PAPER_SOURCES, paperKey, refFromPath } from "./ref.js";
import { PAPER_QUESTION_KINDS, type PaperQuestion } from "./types.js";

export const INDEX_VERSION = 1;

/** Who a paper is for: 1 is a good first paper, 2 helps from some background, 3 is written for people of the field. */
export type PaperLevel = 1 | 2 | 3;

/** Who wrote what is said about a paper, and the day. */
export interface CardWriter { name: string; is: "model" | "person"; on: string }
/** A person who read the card with the paper beside them, and the day. */
export interface CardReader { name: string; on: string }

export interface IndexedPaper {
  /** Name of the paper's folder. */
  slug: string;
  /** The key it opens under, such as `doi:10.1371/journal.pone.0120644`. */
  key: string;
  /** Other keys of the same paper. */
  also: string[];
  title: string;
  authors: string[];
  year: number;
  venue: string;
  field: string;
  /** What it asks and how, in our words. Not what it found, so that a reader can guess first. */
  summary: string;
  /** The licence, the page it was read from, and the day. */
  licence: PaperLicence & { readAt: string; checked: string };
  /** The paper's page at its source. */
  source: string;
  /** The file the page numbers and passages are from. */
  pdf: { url: string; bytes: number; sha256: string };
  pages: number;
  words: number;
  level: PaperLevel;
  /** What to know before reading it. */
  before: string[];
  /** What someone can explain after reading it. */
  after: string[];
  /** Public repositories with its code or data. */
  code: string[];
  /** How many questions `questions.json` holds. */
  questions: number;
  writer: CardWriter;
  /** Empty until a person has read the card against the paper. A program that looks up quotes is no reader. */
  readers: CardReader[];
}

export interface PaperGroup {
  id: string;
  /** A question all its papers bear on. */
  question: string;
  about: string;
  /** Slugs, in the order we suggest reading them. */
  papers: string[];
}

export interface OpenPaperIndex {
  version: typeof INDEX_VERSION;
  title: string;
  about: string;
  /** The licence of the index itself. Each paper has its own. */
  licence: PaperLicence;
  /** The latest day on which a licence in it was checked. */
  checked: string;
  groups: PaperGroup[];
  papers: IndexedPaper[];
}

export interface PaperOutline {
  version: typeof INDEX_VERSION;
  slug: string;
  /** Who the authors are to this question, and what made them ask it. Only what the paper itself says. */
  about: { who: string; why: string };
  sections: Array<{ title: string; number?: string; page: number; back?: true; /** What the section does, in our words. */ says?: string }>;
  terms: Array<{ term: string; meaning: string; page: number }>;
  figures: Array<{ label: string; page: number; /** What to look for in it, in our words. */ says?: string }>;
}

export interface PaperQuestions {
  version: typeof INDEX_VERSION;
  slug: string;
  questions: PaperQuestion[];
}

const isVersion: Check = (value) => value === INDEX_VERSION;
const isDay: Check = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value));
/** Folder names never look like the start of an address, so `/papers/doi/…` stays free. */
export const isSlug: Check = (value) => typeof value === "string" && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(value) && value.length <= 60 && !(PAPER_SOURCES as readonly string[]).includes(value);
const isKey: Check = (value) => {
  if (typeof value !== "string") return false;
  const ref = refFromPath(value.replace(":", "/"));
  return ref !== undefined && paperKey(ref) === value;
};
const page = integer(1, 2000);
const licence = { id: text(40), name: text(60), url: isWebAddress };

export const isWriter: Check = shape({ name: text(80), is: oneOf(["model", "person"]), on: isDay });
export const isReaders: Check = list(shape({ name: text(80), on: isDay }), 20);

const indexed = shape({
  slug: isSlug, key: isKey, also: list(isKey, 6), title: text(400), authors: list(text(200), 1200, 1), year: integer(1500, 2200), venue: text(300), field: text(80), summary: words(900),
  licence: shape({ ...licence, readAt: isWebAddress, checked: isDay }), source: isWebAddress,
  pdf: shape({ url: isWebAddress, bytes: integer(1000), sha256: (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) }),
  pages: page, words: integer(100), level: oneOf([1, 2, 3]), before: list(words(200), 6), after: list(words(300), 6, 1), code: list(isWebAddress, 4), questions: integer(0, 100),
  writer: isWriter, readers: isReaders,
});
const index = shape({
  version: isVersion, title: text(120), about: words(600), licence: shape(licence), checked: isDay,
  groups: list(shape({ id: isSlugWord, question: text(160), about: words(500), papers: list(isSlug, 40, 1) }), 40, 1),
  papers: list(indexed, 2000, 1),
});
const outline = shape({
  version: isVersion, slug: isSlug, about: shape({ who: words(700), why: words(900) }),
  sections: list(shape({ title: text(300), page }, { number: text(12), back: (value) => value === true, says: words(400) }), 200, 1),
  terms: list(shape({ term: text(80), meaning: words(400), page }), 40),
  figures: list(shape({ label: text(40), page }, { says: words(400) }), 200),
});

const option = shape({ id: (value) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value), label: text(500) });
const payload = shape(
  { id: text(80), kind: oneOf(["multiple_choice", "multi_select", "ordering", "matching", "classification"]), prompt: words(600), explanation: words(900) },
  {
    level: oneOf(["recall", "comprehension", "application", "analysis", "transfer"]), choices: list(option, 8, 2), items: list(text(500), 8, 2), correctAnswer: text(5000), correctAnswers: list(text(500), 8, 1),
    correctMatches: list(text(40), 8, 2), itemLabel: text(60), choiceLabel: text(60), uniqueMatches: (value) => typeof value === "boolean",
  },
);
const question = shape({ id: text(80), kind: oneOf(PAPER_QUESTION_KINDS), question: payload, passages: list(shape({ page, quote: words(900) }), 8, 1) }, { section: integer(0, 199) });
const bank = shape({ version: isVersion, slug: isSlug, questions: list(question, 100) });

function isSlugWord(value: unknown): boolean {
  return typeof value === "string" && /^[a-z][a-z0-9-]{1,40}$/.test(value);
}

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/** Whether a question's key names real options, so that a right answer can be recognised. */
export function answerResolves({ kind, choices = [], items = [], correctAnswer, correctAnswers, correctMatches }: PaperQuestion["question"]): boolean {
  const ids = choices.map((choice) => choice.id);
  if (!unique(ids) || !unique(items) || !unique(choices.map((choice) => choice.label))) return false;
  switch (kind) {
    case "multiple_choice": return ids.length > 1 && correctAnswer !== undefined && ids.includes(correctAnswer);
    case "multi_select": return ids.length > 2 && correctAnswers !== undefined && unique(correctAnswers) && correctAnswers.length > 0 && correctAnswers.length < ids.length && correctAnswers.every((id) => ids.includes(id));
    case "ordering": return items.length > 2 && correctAnswers !== undefined && [...correctAnswers].sort().join("\n") === [...items].sort().join("\n") && correctAnswers.some((item, at) => item !== items[at]);
    case "matching": return items.length > 1 && correctMatches?.length === items.length && unique(correctMatches) && correctMatches.every((id) => ids.includes(id));
    case "classification": return items.length > 2 && ids.length > 1 && correctMatches?.length === items.length && correctMatches.every((id) => ids.includes(id)) && new Set(correctMatches).size > 1;
  }
}

/** Whether a value is a well-formed index in which every group names papers it holds, and every paper may be listed. */
export function validateOpenIndex(value: unknown): value is OpenPaperIndex {
  if (!index(value)) return false;
  const { papers, groups } = value as OpenPaperIndex;
  const slugs = papers.map((paper) => paper.slug);
  const placed = groups.flatMap((group) => group.papers);
  return unique(slugs) && unique(groups.map((group) => group.id)) && unique(papers.flatMap((paper) => [paper.key, ...paper.also]))
    && unique(placed) && placed.length === slugs.length && placed.every((slug) => slugs.includes(slug))
    && papers.every((paper) => {
      const read = readLicence(paper.licence.url);
      return read !== undefined && read.id.startsWith(paper.licence.id) && isOpenLicence(paper.licence) && isOpenLicence(read);
    });
}

export function validateOutline(value: unknown): value is PaperOutline {
  if (!outline(value)) return false;
  const { sections } = value as PaperOutline;
  return sections.every((section, at) => at === 0 || section.page >= sections[at - 1]!.page);
}

/** Whether a value is a well-formed set of questions whose answers resolve. That each passage is in the paper is checked against its text. */
export function validateQuestions(value: unknown): value is PaperQuestions {
  if (!bank(value)) return false;
  const { questions } = value as PaperQuestions;
  return unique(questions.map((entry) => entry.id)) && questions.every((entry) => entry.id === entry.question.id && answerResolves(entry.question)
    && (entry.kind === "passage" || entry.kind === "place") === (entry.section !== undefined));
}

/** Who wrote what the index says about a paper and who has gone through it, in the words that stand beside it. `what` is the part a reader has in front of them. */
export function sayWho({ writer, readers }: Pick<IndexedPaper, "writer" | "readers">, what: "page" | "question" = "page"): string {
  const wrote = writer.is === "model" ? `An AI model, ${writer.name}, wrote this ${what} from the text of the paper.` : `${writer.name} wrote this ${what}.`;
  const names = readers.map((reader) => reader.name);
  const read = names.length ? `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} compared it with the paper${names.length > 1 ? ", most recently" : ""} on ${readers.map((reader) => reader.on).sort().at(-1)}.` : writer.is === "model" ? "No person has read it with the paper beside them yet." : "Nobody else has read it with the paper beside them yet.";
  return `${wrote} ${read}`;
}
