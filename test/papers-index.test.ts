import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { gradeQuestionResponse, type UiQuestion, type UiQuestionGroupResponse } from "@keating/learner-contracts";
import { findQuote, isOpenLicence, paperPage, validateOpenIndex, validateOutline, validateQuestions, type OpenPaperIndex, type PaperOutline, type PaperQuestions } from "../shared/papers/index.js";

const published = new URL("../web/public/papers/", import.meta.url);
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, published), "utf8")) as T;
/** The text of the listed papers, page by page, without their references. */
const text = JSON.parse(brotliDecompressSync(readFileSync(new URL("fixtures/papers/open-papers.json.br", import.meta.url))).toString()) as Record<string, string[][]>;

const index = read<OpenPaperIndex>("index.json");
const papers = index.papers.map((paper) => [paper.slug, paper] as const);
function rightAnswer({ id: questionId, correctAnswer = "", correctAnswers = [], correctMatches, items = [] }: UiQuestion): UiQuestionGroupResponse {
  if (correctMatches) return { questionId, type: "rows", rows: correctMatches.map((optionId, at) => ({ item: items[at]!, optionId })) };
  return correctAnswers.length ? { questionId, type: "order", items: correctAnswers } : { questionId, type: "choice", optionIds: [correctAnswer] };
}
const stands = (slug: string, page: number, quote: string) => (text[slug]?.[page - 1] ?? []).some((block) => findQuote(block, quote));

describe("the published index", () => {
  test("is whole, and lists every folder beside it", () => {
    expect(validateOpenIndex(index)).toBe(true);
    expect(readdirSync(published, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort()).toEqual(index.papers.map(({ slug }) => slug).sort());
  });

  test("offers no paper that may not be shared, and says when its licence was read", () => {
    for (const { slug, licence } of index.papers) {
      expect([slug, isOpenLicence(licence)]).toEqual([slug, true]);
      expect(licence.checked).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(licence.readAt).toStartWith("https://");
    }
  });

  test("holds no PDF", () => {
    expect(readdirSync(published, { recursive: true }).filter((name) => !/(?:^|\/)[a-z0-9-]+(?:\.json)?$/.test(String(name)))).toEqual([]);
  });

  test("opens each paper at an address of its own", () => {
    const pages = index.papers.map(({ key }) => paperPage(key));
    expect(pages.every((page) => page?.startsWith("/papers/"))).toBe(true);
    expect(new Set(pages).size).toBe(pages.length);
  });
});

describe.each(papers)("%s", (slug, paper) => {
  const outline = read<PaperOutline>(`${slug}/outline.json`);
  const { questions, ...rest } = read<PaperQuestions>(`${slug}/questions.json`);

  test("has a whole outline and whole questions of its own", () => {
    expect(validateOutline(outline)).toBe(true);
    expect(validateQuestions({ questions, ...rest })).toBe(true);
    expect([outline.slug, rest.slug, questions.length]).toEqual([slug, slug, paper.questions]);
    expect(outline.sections.every(({ page }) => page <= paper.pages)).toBe(true);
    expect(questions.every(({ section = 0 }) => section < outline.sections.length)).toBe(true);
  });

  test("quotes only what stands on the page it names", () => {
    const quotes = questions.flatMap(({ id, passages }) => passages.map(({ page, quote }) => ({ id, page, quote })));
    expect(questions.every(({ passages }) => passages.length > 0)).toBe(true);
    expect(quotes.filter(({ page, quote }) => !stands(slug, page, quote))).toEqual([]);
  });

  test("explains only words that the page uses", () => {
    expect(outline.terms.filter(({ term, page }) => !stands(slug, page, term)).map(({ term }) => term)).toEqual([]);
  });

  test("gives full marks for the answer it holds to be right", () => {
    for (const { question } of questions) expect([question.id, gradeQuestionResponse(question, rightAnswer(question))]).toEqual([question.id, 1]);
  });
});
