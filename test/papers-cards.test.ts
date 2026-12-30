import { describe, expect, test } from "bun:test";
import { gradeQuestionResponse } from "@keating/learner-contracts";
import { assembleIndex, CardError, prepareCard, type CardQuestion, type IndexCard, type PaperCard, type PaperFacts } from "../shared/papers/cards.js";
import { answerResolves, validateOpenIndex, validateOutline, validateQuestions, type Block, type BlockKind, type PaperPage } from "../shared/papers/index.js";

const block = (kind: BlockKind, text: string, more: Partial<Block> = {}): Block => ({ kind, text, box: { x: 60, y: 60, width: 400, height: 20 }, ...more });
const page = (number: number, ...blocks: Block[]): PaperPage => ({ number, width: 600, height: 800, blocks });
const RESTED = "Visitors who had rested placed fourteen of twenty streets correctly.";
const JUDGES = "The judges did not know which break a visitor had taken, so their hopes could not change the count.";
const LATER = "We tested everyone after one hour, and nobody came back on another day.";
const filler = (about: string) => Array.from({ length: 12 }, (_, at) => `This sentence number ${at + 1} says a little more about ${about}.`).join(" ");
const PAGES = [
  page(1, block("title", "What a quiet break does for a map"), block("heading", "1 Introduction", { level: 1 }), block("paragraph", `Rest protects lists of words. A quiet break may do the same for a map. ${filler("maps")}`)),
  page(2, block("heading", "2 Method", { level: 1 }), block("paragraph", `${JUDGES} ${filler("the breaks")}`), block("figure", "", { label: "Figure 1" }), block("caption", "Figure 1. The two breaks.", { label: "Figure 1" })),
  page(3, block("heading", "3 Results", { level: 1 }), block("paragraph", `${RESTED} ${LATER} ${filler("the count")}`), block("heading", "References", { level: 1 }), block("reference", "Example A (2001) Counting streets that were never there. Journal 1: 2.")),
  page(4, block("paragraph", LATER)),
];
const passage = (id: string, change: Partial<CardQuestion> = {}) => ({
  id, kind: "passage", ask: "What could go wrong if the judges knew?", options: ["Their hopes could change the count", "They would need far more time for it", "The visitors would draw other maps"], why: "They were kept from knowing it for that reason.", quotes: [JUDGES], ...change,
}) as CardQuestion;
const CARD: PaperCard = {
  key: "doi:10.1000/break", writer: { name: "Ada Example", is: "person", on: "2026-12-29" }, readers: [], field: "Psychology", level: 1, summary: "Does rest help people to remember a map?",
  before: ["What a control group is for"], after: ["Why the judges knew nothing"], about: { who: "Two people.", why: "Nobody had tried a map." },
  sections: { Method: "Says who did what." }, terms: [{ term: "quiet break", meaning: "Ten minutes of nothing." }], figures: { "Figure 1": "Find what differs." },
  questions: [
    { id: "guess", kind: "predict", ask: "What do you expect?", options: ["Rest helps", "Rest does nothing", "Rest harms"], why: "It helped.", quotes: [RESTED] },
    passage("judges"), passage("time"), passage("hopes"),
    { id: "order", kind: "argument", ask: "Put it in order.", steps: ["Words are protected", "A map could be too", "So maps are tested", "And counted by judges"], why: "Each needs the one before.", quotes: [JUDGES] },
    { id: "claims", kind: "claims", ask: "What rests on what?", pairs: [["Rest helps", "The count of streets"], ["The count is fair", "What the judges knew"], ["It may not last", "When people were tested"]], why: "The passages say so.", quotes: [RESTED] },
    { id: "limits", kind: "limits", ask: "What was shown?", groups: { "What they found": ["More streets after an hour", "Fewer after a story"], "What it cannot show": ["What is left next week"] }, why: "Nobody came back.", quotes: [{ page: 3, quote: LATER }] },
  ],
};
const FACTS: PaperFacts = {
  also: ["doi:10.1000/break", "pmc:PMC1234567"], title: "What a quiet break does for a map", authors: ["Ada Example"], year: 2026, venue: "Journal", source: "https://doi.org/10.1000/break",
  licence: { id: "cc-by-4.0", name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/", readAt: "https://api.crossref.org/works/10.1000/break", checked: "2026-12-29" },
  pdf: { url: "https://example.org/break.pdf", bytes: 5000, sha256: "b".repeat(64) },
};
const prepare = (change: Partial<PaperCard> = {}, slug = "example-2026") => prepareCard(slug, { ...CARD, ...change }, FACTS, PAGES);
/** All that is said to be wrong with a card. */
function problems(change: Partial<PaperCard>, slug?: string): readonly string[] {
  try { prepare(change, slug); } catch (error) { if (error instanceof CardError) return error.problems; throw error; }
  return [];
}
const withQuestion = (question: CardQuestion): Partial<PaperCard> => ({ questions: [...CARD.questions, question] });

describe("a good card", () => {
  const { entry, outline, questions: { questions } } = prepare();

  test("gives an entry, an outline and questions that the index accepts", () => {
    expect(validateOutline(outline)).toBe(true);
    expect(validateQuestions({ version: 1, slug: "example-2026", questions })).toBe(true);
    expect(entry).toMatchObject({ also: ["pmc:PMC1234567"], pages: 4, questions: 7, writer: CARD.writer, readers: [], code: [] });
    expect(entry.words).toBeGreaterThan(300);
  });

  test("takes its pages, sections and figures from the paper", () => {
    expect(outline.sections).toEqual([{ title: "Introduction", number: "1", page: 1 }, { title: "Method", number: "2", page: 2, says: "Says who did what." }, { title: "Results", number: "3", page: 3 }, { title: "References", page: 3, back: true }]);
    expect(outline.terms).toEqual([{ term: "quiet break", meaning: "Ten minutes of nothing.", page: 1 }]);
    expect(outline.figures).toEqual([{ label: "Figure 1", page: 2, says: "Find what differs." }]);
    expect(questions.find((question) => question.id === "judges")).toMatchObject({ section: 1, passages: [{ page: 2, quote: JUDGES }] });
    expect(questions.find((question) => question.id === "limits")!.passages).toEqual([{ page: 3, quote: LATER }]);
  });

  test("mixes what a learner chooses from, the same way every time, and still knows what is right", () => {
    expect(prepare().questions.questions).toEqual(questions);
    expect(questions.every(({ question }) => answerResolves(question))).toBe(true);
    const right = Object.fromEntries(questions.map(({ question }) => [question.id, question]));
    expect(right.judges!.choices!.find((choice) => choice.id === right.judges!.correctAnswer)!.label).toBe("Their hopes could change the count");
    // Not every question may have its right option in the same place.
    expect(new Set(["judges", "time", "hopes", "guess"].map((id) => right[id]!.correctAnswer)).size).toBeGreaterThan(1);
    expect(right.order!.items).not.toEqual(right.order!.correctAnswers);
    expect([...right.order!.items!].sort()).toEqual([...right.order!.correctAnswers!].sort());
    for (const { items = [], choices = [], correctMatches = [], kind } of [right.claims!, right.limits!]) {
      const told = Object.fromEntries(items.map((item, at) => [item, choices.find((choice) => choice.id === correctMatches[at])!.label]));
      expect(told).toEqual(kind === "matching" ? { "Rest helps": "The count of streets", "The count is fair": "What the judges knew", "It may not last": "When people were tested" }
        : { "More streets after an hour": "What they found", "Fewer after a story": "What they found", "What is left next week": "What it cannot show" });
    }
    const { items, correctMatches, id } = right.claims!;
    expect(gradeQuestionResponse(right.claims!, { questionId: id, type: "rows", rows: items!.map((item, at) => ({ item, optionId: correctMatches![at]! })) })).toBe(1);
  });
});

describe("what is wrong with a card is said", () => {
  test.each<[string, Partial<PaperCard>, RegExp]>([
    ["no writer", { writer: undefined }, /^Say who wrote the card/],
    ["no word about readers", { readers: undefined }, /^Say who has read the card with the paper beside them/],
    ["a reader without a day", { readers: [{ name: "Ben" } as never] }, /^Say who has read the card/],
    ["a section the paper has not", { sections: { Discussion: "Says more." } }, /no section “Discussion”\. The paper has: Introduction, Method, Results, References/],
    ["a figure the paper has not", { figures: { "Figure 2": "Look." } }, /no “Figure 2”\. The paper has: Figure 1/],
    ["a word the paper does not use", { terms: [{ term: "savings", meaning: "Time spared." }] }, /“savings” is not in the paper/],
    ["a long dash", { summary: "Does rest help — or not?" }, /^summary uses a long dash/],
    ["an exclamation mark deep inside", withQuestion(passage("loud", { why: "They did not know!" })), /^questions\.7\.why uses/],
    ["a quote that is not in the paper", withQuestion(passage("made-up", { quotes: ["The judges knew everything about every visitor."] })), /^made-up: the paper does not say “The judges knew/],
    ["a quote on another page", withQuestion(passage("elsewhere", { quotes: [{ page: 1, quote: JUDGES }] })), /^elsewhere: .* on page 1\.$/],
    ["a quote from the references", withQuestion(passage("listed", { quotes: ["Counting streets that were never there."] })), /^listed: the paper does not say/],
    ["a quote that stands on two pages", withQuestion(passage("twice", { quotes: [LATER] })), /^twice: .* stands on pages 3 and 4\. Name the page\.$/],
    ["a quote too short to settle anything", withQuestion(passage("short", { quotes: ["The judges did not know"] })), /^short: .* too short/],
    ["an option called by its letter", withQuestion(passage("letter", { why: "Option B is wrong." })), /^letter: options are mixed/],
    ["a pair called by its place", withQuestion({ ...CARD.questions[5]!, id: "place", why: "The last pair rests on the day." } as CardQuestion), /^place: pairs and statements are mixed/],
    ["two guesses", withQuestion({ ...CARD.questions[0]!, id: "again" } as CardQuestion), /^A card asks for one guess/],
    ["too few passages", { questions: CARD.questions.filter((question) => question.id !== "time") }, /at least three questions that one passage settles/],
    ["nothing about the whole argument", { questions: CARD.questions.slice(0, 4) }, /needs a question about the whole argument/],
    ["right options that give themselves away", { questions: CARD.questions.map((question) => question.kind === "passage" ? { ...question, options: ["Their hopes could change what they count without noticing", "Too slow", "Other maps"] } : question) }, /right option is the longest in 3 of 4/],
    ["the same option twice", withQuestion(passage("double", { options: ["Their hopes", "Their hopes", "Their time"] } as never)), /^Its questions are not in the form/],
  ])("%s", (_, change, expected) => {
    const found = problems(change);
    expect(found.filter((problem) => expected.test(problem))).toHaveLength(1);
    expect(found).toHaveLength(1);
  });

  test("all of it at once", () => {
    expect(problems({ summary: "Yes!", terms: [{ term: "savings", meaning: "Time." }], figures: { "Table 9": "Look." } }, "Example")).toHaveLength(4);
  });
});

describe("the list", () => {
  const { entry } = prepare();
  const list: IndexCard = { title: "Papers", about: "Papers worth learning from.", licence: "https://creativecommons.org/licenses/by/4.0/", groups: [{ id: "rest", question: "Does rest help?", about: "One paper.", papers: ["example-2026"] }] };

  test("holds every card in the order of the groups, with the latest day a licence was read", () => {
    const second = { ...entry, slug: "other-2026", key: "doi:10.1000/other", also: [], licence: { ...entry.licence, checked: "2027-01-05" } };
    const index = assembleIndex({ ...list, groups: [{ ...list.groups[0]!, papers: ["other-2026", "example-2026"] }] }, new Map([["example-2026", entry], ["other-2026", second]]));
    expect(validateOpenIndex(index)).toBe(true);
    expect(index.papers.map((paper) => paper.slug)).toEqual(["other-2026", "example-2026"]);
    expect(index.checked).toBe("2027-01-05");
  });

  test.each<[string, IndexCard, Map<string, typeof entry>, RegExp]>([
    ["a group that names a paper without a card", { ...list, groups: [{ ...list.groups[0]!, papers: ["example-2026", "gone-2020"] }] }, new Map([["example-2026", entry]]), /names gone-2020, which has no card/],
    ["a card in no group", list, new Map([["example-2026", entry], ["lost-2021", { ...entry, slug: "lost-2021" }]]), /No group holds lost-2021/],
    ["a licence that nobody knows", { ...list, licence: "https://example.org/mine" }, new Map([["example-2026", entry]]), /not in its own form/],
  ])("is refused with %s", (_, card, entries, expected) => { expect(() => assembleIndex(card, entries)).toThrow(expected); });
});
