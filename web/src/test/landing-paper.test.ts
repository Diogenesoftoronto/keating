import { expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { findQuote, mentionReader, type OpenPaperIndex, type PaperOutline, type PaperQuestion } from "../../../shared/papers/index.js";
import { pageAddress, PAPER, PAPER_FILE, paperWithCode, paperWords, saidBack, type LandingPaper } from "../components/landing-paper";
import { quoteFrom } from "../keating/papers/reading";
import { readerPath } from "../lib/address-reader";

const published = resolve(import.meta.dir, "../../public");
const read = <T>(path: string): T => JSON.parse(readFileSync(resolve(published, path.slice(1)), "utf8")) as T;
const paper = read<LandingPaper>(PAPER_FILE);
const index = read<OpenPaperIndex>("/papers/index.json");
const entry = index.papers.find(({ slug }) => slug === PAPER.slug)!;
const page = paper.pages[PAPER.page - 1]!;

it("names the paper, its authors and its licence as the index does", () => {
  expect(entry).toMatchObject({ key: PAPER.key, title: PAPER.title, venue: PAPER.venue, year: PAPER.year, pages: PAPER.pages, source: PAPER.source });
  expect(entry.licence).toMatchObject(PAPER.licence);
  expect<string>(PAPER.authors).toBe(`${entry.authors[0]} and ${entry.authors.length - 1} others`);
  expect(readerPath("paper", PAPER.source)).toEqual({ path: PAPER.address });
  expect(pageAddress(13)).toBe("/papers/doi/10.1371/journal.pone.0088329?page=13");
});

it("shows the page word for word as the index read it", () => {
  const proof = JSON.parse(brotliDecompressSync(readFileSync(resolve(import.meta.dir, "../../../test/fixtures/papers/open-papers.json.br"))).toString()) as Record<string, string[][]>;
  expect(paper.pages).toHaveLength(PAPER.pages);
  expect(page.blocks.map((block) => block.text).filter(Boolean)).toEqual(proof[PAPER.slug]![PAPER.page - 1]!.filter(Boolean));
});

it("asks the questions of the index, and the page settles each of them", () => {
  const { questions } = read<{ questions: PaperQuestion[] }>(`/papers/${PAPER.slug}/questions.json`);
  expect(paper.questions).toEqual(PAPER.asks.map((id) => questions.find((question) => question.id === id)!));
  for (const { question, passages: [proof] } of paper.questions) {
    expect(question.choices!.map(({ id }) => id)).toContain(question.correctAnswer!);
    expect(proof!.page).toBe(PAPER.page);
    expect(page.blocks.filter((block) => findQuote(block.text, proof!.quote))).toHaveLength(1);
    expect(quoteFrom(PAPER.key, PAPER.page, paper.section, proof!.quote)!.exact).toBe(proof!.quote);
  }
});

it("keeps every source and figure that the page points to", () => {
  const mentions = mentionReader(paper.pages);
  const pointed = page.blocks.flatMap((block) => mentions(block.text, block.raised));
  expect(pointed.length).toBeGreaterThan(10);
  for (const { kind, page: at, block, text } of pointed) {
    const target = paper.pages[at - 1]!.blocks[block]!;
    // A caption is told without its number.
    expect(target.text).toEndWith(text);
    if (kind === "figure") expect(paper.pages[at - 1]!.blocks.some((other) => other.kind === "figure" && other.label === target.label)).toBe(true);
  }
  const drawn = paper.pages.filter(({ blocks }) => blocks.some(({ kind }) => kind === "figure")).map(({ number }) => number);
  expect(Object.keys(paper.pictures).map(Number)).toEqual(drawn);
  for (const { file } of Object.values(paper.pictures)) expect(existsSync(resolve(published, file.slice(1)))).toBe(true);
});

it("takes its words, its passage and its pair of paper and code from the index", () => {
  const { terms } = read<PaperOutline>(`/papers/${PAPER.slug}/outline.json`);
  for (const word of paperWords) expect(terms).toContainEqual(word);
  expect(page.blocks.some((block) => findQuote(block.text, saidBack.passage))).toBe(true);
  const other = index.papers.find(({ title }) => title === paperWithCode.title)!;
  expect(other.year).toBe(paperWithCode.year);
  expect(readerPath("paper", other.source)).toEqual({ path: paperWithCode.address });
  expect(other.code.map((address) => readerPath("repository", address))).toEqual([{ path: paperWithCode.codeAddress }]);
});
