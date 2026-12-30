import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { answerResolves, sayWho, validateOpenIndex, validateOutline, validateQuestions, type IndexedPaper, type OpenPaperIndex, type PaperQuestion } from "../shared/papers/index.js";

const paper: IndexedPaper = {
  slug: "example-2015", key: "doi:10.1371/journal.pone.0120644", also: ["pmc:PMC4492928"], title: "An example", authors: ["Ada Example"], year: 2015, venue: "PLOS ONE", field: "Psychology",
  summary: "Someone learned lists of words and measured what was left.", licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://api.crossref.org/works/10.1371/journal.pone.0120644", checked: "2026-12-29" },
  source: "https://doi.org/10.1371/journal.pone.0120644", pdf: { url: "https://example.org/a.pdf", bytes: 5000, sha256: "a".repeat(64) }, pages: 12, words: 5000, level: 1,
  before: [], after: ["Why the curve bends"], code: [], questions: 1,
  writer: { name: "Ada Example", is: "person", on: "2026-12-29" }, readers: [],
};
const index: OpenPaperIndex = {
  version: 1, title: "Papers", about: "Papers worth learning from.", licence: { id: "cc0-1.0", name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" }, checked: "2026-12-29",
  groups: [{ id: "learning", question: "How do people learn?", about: "Start here.", papers: ["example-2015"] }], papers: [paper],
};
const choice: PaperQuestion = {
  id: "example-1", kind: "passage", section: 0, passages: [{ page: 1, quote: "Something the paper says." }],
  question: { id: "example-1", kind: "multiple_choice", prompt: "What did they find?", choices: [{ id: "a", label: "This" }, { id: "b", label: "That" }], correctAnswer: "a", explanation: "The paper says so." },
};
const withPaper = (change: Partial<IndexedPaper>) => ({ ...index, papers: [{ ...paper, ...change }] });

describe("the index", () => {
  test("is accepted when it is whole", () => { expect(validateOpenIndex(index)).toBe(true); });

  test.each<[string, unknown]>([
    ["nothing", null],
    ["another version", { ...index, version: 2 }],
    ["a field nobody knows", { ...index, extra: 1 }],
    ["a paper under a licence that does not let it be shared", withPaper({ licence: { ...paper.licence, id: "cc-by-nc-4.0", name: "CC BY-NC 4.0", url: "https://creativecommons.org/licenses/by-nc/4.0/" } })],
    ["a licence whose name and address disagree", withPaper({ licence: { ...paper.licence, url: "https://creativecommons.org/licenses/by-nc/4.0/" } })],
    ["a licence that leads somewhere else", withPaper({ licence: { ...paper.licence, url: "https://example.org/licence" } })],
    ["arXiv's own licence", withPaper({ licence: { ...paper.licence, id: "arxiv", name: "arXiv", url: "https://arxiv.org/licenses/nonexclusive-distrib/1.0/" } })],
    ["an address that runs a script", withPaper({ source: "javascript:alert(1)" })],
    ["a folder name that is a source", withPaper({ slug: "arxiv" })],
    ["a folder name that climbs out", withPaper({ slug: "../secrets" })],
    ["a key that opens nothing", withPaper({ key: "doi:nothing" })],
    ["a key written another way", withPaper({ key: "doi:10.1371/JOURNAL.pone.0120644" })],
    ["a card that somebody unknown wrote", withPaper({ writer: { name: "", is: "person", on: "2026-12-29" } })],
    ["a card written by something else", withPaper({ writer: { name: "Ada", is: "company" as "person", on: "2026-12-29" } })],
    ["a reader without a day", withPaper({ readers: [{ name: "Ada" } as never] })],
    ["a group with a paper that is not there", { ...index, groups: [{ ...index.groups[0], papers: ["example-2015", "missing-2020"] }] }],
    ["a paper in no group", { ...index, papers: [paper, { ...paper, slug: "other-2016", key: "doi:10.1000/other", also: [] }] }],
    ["the same paper twice", { ...index, groups: [{ ...index.groups[0], papers: ["example-2015", "example-2016"] }], papers: [paper, { ...paper, slug: "example-2016" }] }],
  ])("is refused with %s", (_, value) => { expect(validateOpenIndex(value)).toBe(false); });

  test("says who wrote what stands beside a paper and who has compared it with the paper", () => {
    const model = { name: "Claude", is: "model", on: "2026-12-29" } as const;
    expect(sayWho({ writer: model, readers: [] })).toBe("An AI model, Claude, wrote this page from the text of the paper. No person has read it with the paper beside them yet.");
    expect(sayWho({ writer: model, readers: [{ name: "Ada Example", on: "2027-01-15" }] })).toBe("An AI model, Claude, wrote this page from the text of the paper. Ada Example compared it with the paper on 2027-01-15.");
    expect(sayWho({ writer: paper.writer, readers: [{ name: "Ben", on: "2027-02-01" }, { name: "Cleo", on: "2027-01-15" }] })).toBe("Ada Example wrote this page. Ben and Cleo compared it with the paper, most recently on 2027-02-01.");
  });

  test("no made-up document passes or throws", () => {
    fc.assert(fc.property(fc.jsonValue({ maxDepth: 5 }), (value) => {
      expect(validateOpenIndex(value)).toBe(false);
      expect(validateOutline(value)).toBe(false);
      expect(validateQuestions(value)).toBe(false);
    }));
  });

  test("one changed field is enough to refuse it", () => {
    const fields = Object.keys(paper) as Array<keyof IndexedPaper>;
    fc.assert(fc.property(fc.constantFrom(...fields), fc.constantFrom<unknown>(null, undefined, -1, {}, true, "\u0000", [null]), (field, value) => {
      expect(validateOpenIndex(withPaper({ [field]: value }))).toBe(false);
    }));
  });
});

describe("outlines and questions", () => {
  test("sections stand in the order of their pages", () => {
    const outline = { version: 1, slug: "example-2015", about: { who: "Two people at one university.", why: "Nobody had repeated the study." }, sections: [{ title: "Abstract", page: 1 }, { title: "Results", page: 4, says: "What they found." }], terms: [{ term: "savings", meaning: "Time spared when learning again.", page: 2 }], figures: [{ label: "Figure 1", page: 3 }] };
    expect(validateOutline(outline)).toBe(true);
    expect(validateOutline({ ...outline, sections: [...outline.sections].reverse() })).toBe(false);
  });

  test("a question needs a passage, a place and a key that names real options", () => {
    const set = (entry: unknown) => ({ version: 1, slug: "example-2015", questions: [entry] });
    expect(validateQuestions(set(choice))).toBe(true);
    expect(validateQuestions(set({ ...choice, passages: [] }))).toBe(false);
    expect(validateQuestions(set({ ...choice, section: undefined }))).toBe(false);
    expect(validateQuestions(set({ ...choice, kind: "predict" }))).toBe(false);
    expect(validateQuestions(set({ ...choice, id: "other" }))).toBe(false);
    expect(validateQuestions(set({ ...choice, question: { ...choice.question, correctAnswer: "c" } }))).toBe(false);
    expect(validateQuestions({ version: 1, slug: "example-2015", questions: [choice, choice] })).toBe(false);
  });

  test("each form of question is checked in its own way", () => {
    const base = { id: "q", prompt: "?", explanation: "Because." };
    const options = [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }];
    expect(answerResolves({ ...base, kind: "ordering", items: ["one", "two", "three"], correctAnswers: ["two", "one", "three"] })).toBe(true);
    // Shown in the right order already, it asks nothing.
    expect(answerResolves({ ...base, kind: "ordering", items: ["one", "two", "three"], correctAnswers: ["one", "two", "three"] })).toBe(false);
    expect(answerResolves({ ...base, kind: "matching", items: ["one", "two"], choices: options, correctMatches: ["a", "b"] })).toBe(true);
    expect(answerResolves({ ...base, kind: "matching", items: ["one", "two"], choices: options, correctMatches: ["a", "a"] })).toBe(false);
    expect(answerResolves({ ...base, kind: "classification", items: ["one", "two", "three"], choices: options, correctMatches: ["a", "a", "b"] })).toBe(true);
    expect(answerResolves({ ...base, kind: "classification", items: ["one", "two", "three"], choices: options, correctMatches: ["a", "a", "a"] })).toBe(false);
    expect(answerResolves({ ...base, kind: "multi_select", choices: options, correctAnswers: ["a", "c"] })).toBe(true);
    expect(answerResolves({ ...base, kind: "multi_select", choices: options, correctAnswers: ["a", "b", "c"] })).toBe(false);
    expect(answerResolves({ ...base, kind: "multiple_choice", choices: [options[0]!, { id: "b", label: "A" }], correctAnswer: "a" })).toBe(false);
  });
});
