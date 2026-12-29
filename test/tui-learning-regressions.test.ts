import { expect, test } from "bun:test";
import { HostController, type HostSurface, type UiDocumentControl } from "../src/tui/host-controller.js";
import { recallCard } from "../src/tui/host/flows/common.js";
import { validateUiActionAgainstDocument, type UiDocument, type UiDocumentNode, type UiAction } from "../src/tui/learner-contracts.js";
import { gradeTerminalAnswer } from "../src/tui/ui/grading.js";
import { uiDocumentPresentation } from "../src/tui/ui/render.js";

export function lesson(nodes: UiDocumentNode[]): UiDocument {
  return { schemaVersion: 1, id: "regression-lesson", revision: 0, lifecycle: "ready", supportedSurfaces: ["terminal"], nodes,
    createdAt: "2026-09-07T00:00:00.000Z", updatedAt: "2026-09-07T00:00:00.000Z" };
}
function host(document: UiDocument) {
  let listener: (event: unknown) => void = () => {};
  let controls: readonly UiDocumentControl[] = [];
  let entries: any[] = [];
  const choices: string[][] = [];
  const actions: UiAction[] = [];
  const shown: Array<string | undefined> = [];
  const wire = `Before\n\n\`\`\`keating-ui\n${JSON.stringify(document)}\n\`\`\`\n\nAfter`;
  const messages: any[] = [{ role: "assistant", content: wire }];
  const surface: HostSurface = {
    hydrateEntries(value) { entries = value; }, appendEntry(value) { entries.push(value); },
    setStreaming() {}, setStatus() {}, setHeaderState() {}, setEditorText() {}, setWidget() {}, setTitle() {},
    setUiDocument(_document, value) { controls = value; },
    async presentSelect(_title, options, message) { choices.push(options); shown.push(message); return options[0]; },
    async presentChoices(_title, options) { choices.push(options); return options; },
    async presentInput() { return "An observed property"; }, async presentEditor() { return "My explanation"; },
    // As the terminal does it, over whatever lists the test has.
    presentCard: (title, back) => recallCard({ presentSelect: (heading, options, { message } = {}) => surface.presentSelect(heading, options, message) }, title, back),
    async presentConfirm() { return true; },
  };
  const controller = new HostController({ onEvent(next) { listener = next; }, async getMessages() { return messages; }, async getState() { return { sessionId: "test" }; } }, surface, {
    uiActionDispatcher: { async dispatch(action, source) {
      expect(validateUiActionAgainstDocument(action, source)).toBe(true); actions.push(action);
      return { schemaVersion: 1, documentId: source.id, sourceRevision: source.revision, actionIdempotencyKey: action.idempotencyKey, status: "accepted", documentLifecycle: source.lifecycle };
    } },
  });
  controller.attach();
  return { controller, choices, actions, shown, messages, surface, get controls() { return controls; }, get entries() { return entries; },
    activate() { listener({ type: "message_end", message: messages[0] }); } };
}

test("local grading compares multi-select sets and positional blanks, and defers explanations", () => {
  const question = { id: "q", prompt: "Primes", kind: "multi_select" as const, multiSelect: true,
    choices: [{ id: "two", label: "2" }, { id: "three", label: "3" }, { id: "four", label: "4" }], correctAnswers: ["two", "three"] };
  expect(gradeTerminalAnswer(question, ["three", "two"])).toBe(true);
  expect(gradeTerminalAnswer(question, "two, three")).toBe(true);
  expect(gradeTerminalAnswer(question, ["two"])).toBe(false);
  expect(gradeTerminalAnswer(question, ["two", "three", "four"])).toBe(false);
  expect(gradeTerminalAnswer({ id: "b", prompt: "Complete", kind: "blanks", correctAnswers: ["prior", "posterior"] }, ["prior", "posterior"])).toBe(true);
  expect(gradeTerminalAnswer({ id: "b", prompt: "Complete", kind: "blanks", correctAnswers: ["prior", "posterior"] }, ["posterior", "prior"])).toBe(false);
  expect(gradeTerminalAnswer({ id: "why", prompt: "Explain", kind: "short_answer", correctAnswer: "The reference wording" }, "The reference wording")).toBeNull();
  expect(gradeTerminalAnswer(order, ["early", "middle", "late"])).toBe(true);
  expect(gradeTerminalAnswer(order, ["middle", "early", "late"])).toBe(false);
  // A gap to be filled in one's own words has no wrong answer that a machine could tell.
  expect(gradeTerminalAnswer({ id: "gap", prompt: "The ___ comes first", kind: "fill_in", correctAnswer: "prior" }, ["belief"])).toBeNull();
  expect(gradeTerminalAnswer({ ...question, kind: "choice", multiSelect: false, correctAnswers: ["two"] }, ["two"])).toBe(true);
});

test("matching and classification collect every row and preserve reasons", async () => {
  for (const grouped of [false, true]) {
    const q = { id: "matching", kind: "matching" as const, prompt: "Match", items: ["salmon", "sparrow"], requireReasons: true,
      choices: [{ id: "fish", label: "Fish" }, { id: "bird", label: "Bird" }] };
    const h = host(lesson(grouped ? [{ type: "question-group", id: "group", questions: [q] }] : [{ ...q, type: "question" }]));
    h.activate(); await h.controls[0]!.run();
    expect(h.actions).toHaveLength(1);
    const action = h.actions[0]!;
    const rows = action.type === "submit-question-group" ? (action.responses[0] as any).rows : (action as any).answer;
    expect(rows).toEqual([{ item: "salmon", optionId: "fish", reason: "An observed property" }, { item: "sparrow", optionId: "bird", reason: "An observed property" }]);
    // An id that is only a name for the machine is not something to read.
    expect(h.choices[1]).toEqual(["Bird"]);
  }
});

const blanks = { id: "blanks", kind: "fill_in" as const, prompt: "Bayes turns a ___ into a ___", blanks: [{}, {}], correctAnswers: ["prior", "posterior"] };
const order = { id: "order", kind: "ordering" as const, prompt: "Which came when?", items: ["late", "early", "middle"], correctAnswers: ["early", "middle", "late"] };
const why = { id: "why", kind: "short_answer" as const, prompt: "Why?" };

/** A host whose learner writes `written` and puts early things first; `asked` is every dialog with what it said. */
function learner(node: UiDocumentNode, written: Array<string | undefined>) {
  const h = host(lesson([node]));
  const asked: string[] = [];
  const said = (title: string, message?: string) => { asked.push(message === undefined ? title : `${title}\n(${message})`); };
  h.surface.presentEditor = async (title, prefill, message) => { said(prefill === undefined ? title : `${title} <${prefill}>`, message); return written.shift(); };
  h.surface.presentSelect = async (title, options, message) => { said(title, message); return ["early", "middle"].find((item) => options.includes(item)); };
  h.activate();
  return { ...h, asked, act: (label: string) => h.controls.find((control) => control.label.startsWith(label))!.run(), get controls() { return h.controls; } };
}

test("blanks take a line each, items are put in order one by one, and each question says how far along it is", async () => {
  const sit = async (node: UiDocumentNode, written: string[]) => {
    const h = learner(node, written);
    await h.controls[0]!.run();
    return { asked: h.asked, action: h.actions[0] };
  };

  // One line too few is asked for again with what was written; empty lines at the end are nobody's answer.
  const group = await sit({ type: "question-group", id: "group", questions: [blanks, order, why] }, ["prior", " prior\nposterior\n\n", "Because.\nTwice."]);
  expect(group.asked).toEqual([
    "Question 1 of 3\nBayes turns a ___ into a ___\n(Write one line for each of the 2 blanks.)",
    "Question 1 of 3\nBayes turns a ___ into a ___ <prior>\n(That was 1 line. Write one for each of the 2 blanks.)",
    "Question 2 of 3\nWhich came when?\n(1. What comes first?)",
    "Question 2 of 3\nWhich came when?\n(1. early\n2. What comes next?)",
    "Question 3 of 3\nWhy?",
  ]);
  expect(group.action).toMatchObject({ type: "submit-question-group", responses: [
    { questionId: "blanks", type: "blanks", answers: ["prior", "posterior"] },
    { questionId: "order", type: "order", items: ["early", "middle", "late"] },
    { questionId: "why", type: "text", answer: "Because.\nTwice." },
  ] });

  const quiz = await sit({ type: "quiz", id: "quiz", title: "Quiz", questions: [blanks, order, why] }, ["Prior\nPosterior", "Because."]);
  expect(quiz.action).toMatchObject({ type: "complete-quiz", score: 2, partialCredits: { blanks: 1, order: 1, why: 0 }, pendingGradeQuestionIds: ["why"] });

  expect((await sit({ ...blanks, type: "question" }, ["prior\nposterior"])).action).toMatchObject({ type: "submit-answer", answer: ["prior", "posterior"] });
  expect((await sit({ ...order, type: "question" }, [])).action).toMatchObject({ type: "submit-answer", answer: ["early", "middle", "late"] });
  // A single blank needs no counting.
  const single = await sit({ id: "one", type: "question", kind: "fill_in", header: "Recall", prompt: "The ___ comes first" }, ["prior"]);
  expect(single.asked).toEqual(["Recall\nThe ___ comes first"]);
  expect(single.action).toMatchObject({ type: "submit-answer", answer: ["prior"] });
  const measured = await sit({ id: "how", type: "question", kind: "slider", prompt: "How sure are you?", min: 0, max: 10 }, ["7"]);
  expect(measured.asked).toEqual(["Your answer\nHow sure are you?\n(A number from 0 to 10.)"]);
});

test.each(["quiz", "question-group"] as const)("a %s left halfway keeps its answers, and can be gone on with or begun again", async (type) => {
  const questions = [why, { ...why, id: "how", prompt: "How?" }, { ...why, id: "when", prompt: "When?" }];
  const h = learner(type === "quiz" ? { type, id: "node", title: "Quiz", questions } : { type, id: "node", questions }, [
    "Because.", undefined, "Slowly.", undefined, "Another reason.", "Quickly.", "Now.",
  ]);
  const told: string[] = [];
  h.surface.setStatus = (text) => { told.push(text); };
  const list = () => h.controls.map(({ label, description }) => `${label} — ${description}`);
  const first = type === "quiz" ? "Take quiz" : "Submit question group";

  await h.act(first);
  expect(h.actions).toHaveLength(0);
  expect(told).toEqual(["1 of 3 answered · ^U goes on from there"]);
  expect(list()).toEqual([expect.stringMatching(/^(Take quiz: Quiz|Submit question group) — 1 of 3 answered$/), "Start again from the first question — undefined"]);
  await h.act(first);
  expect(h.asked).toEqual(["Question 1 of 3\nWhy?", "Question 2 of 3\nHow?", "Question 2 of 3\nHow?", "Question 3 of 3\nWhen?"]);
  expect(told.at(-1)).toBe("2 of 3 answered · ^U goes on from there");

  await h.act("Start again");
  expect(h.asked.slice(4)).toEqual(["Question 1 of 3\nWhy?", "Question 2 of 3\nHow?", "Question 3 of 3\nWhen?"]);
  expect(told).toHaveLength(2);
  expect(h.actions).toHaveLength(1);
  const [action] = h.actions;
  const given = action!.type === "complete-quiz" ? action.answers : action!.type === "submit-question-group" ? action.responses : [];
  expect(given.map((response) => "answer" in response && response.answer)).toEqual(["Another reason.", "Quickly.", "Now."]);
  // What has been sent is not gone on with.
  expect(h.controls.some(({ label }) => label.startsWith("Start again"))).toBe(false);
});

test("a question with several answers is asked once and sends the ids of what was marked", async () => {
  const choices = [{ id: "a", label: "A sheep" }, { id: "b", label: "A goat" }, { id: "a-cow", label: "A cow" }, { id: "another-cow", label: "A cow" }];
  const h = host(lesson([{ type: "question", id: "q", kind: "multi_select", prompt: "Which have horns?", choices }]));
  h.surface.presentChoices = async (_title, options) => {
    // Two that read the same can only be told apart by their ids.
    expect(options).toEqual(["a · A sheep", "b · A goat", "a-cow · A cow", "another-cow · A cow"]);
    return [options[3]!, options[1]!];
  };
  h.activate(); await h.controls[0]!.run();
  expect(h.actions).toMatchObject([{ type: "choose-option", optionIds: ["b", "another-cow"] }]);
});

test("reopening assistant OpenUI restores controls without exposing wire JSON", async () => {
  const document = lesson([{ type: "question", id: "q", prompt: "Explain the choice" }]);
  const h = host(document);
  h.messages.push({ role: "toolResult", toolName: "read", content: "Unrelated file" });
  await h.controller.initialize();
  expect(h.controller.getActiveUiDocument()).toEqual(document);
  expect(h.controls).toHaveLength(1);
  expect(h.entries.some((entry) => entry.body.includes('schemaVersion'))).toBe(false);
  await h.controls[0]!.run();
  expect(h.actions).toHaveLength(1);
});

test("quiz explanations and card backs stay hidden until explicit reveal", async () => {
  const document = lesson([
    { type: "quiz", id: "quiz", title: "Retrieval", questions: [{ id: "q", prompt: "Why?", explanation: "Secret solution" }] },
    { type: "deck", id: "deck", title: "Recall", topic: "Test", cards: [{ id: "card", front: "Prompt", back: "Secret back" }] },
  ]);
  const rendered = uiDocumentPresentation(document).body.join("\n");
  expect(rendered).not.toContain("Secret solution");
  expect(rendered).not.toContain("Secret back");
  const h = host(document); h.activate();
  await h.controls.find((control) => control.id === "deck-rate-deck-card")!.run();
  expect(h.choices.map(([first]) => first)).toEqual(["Reveal answer", "0 · Again"]);
  expect(h.shown).toEqual([undefined, "Secret back"]);
  expect(h.actions[0]).toMatchObject({ type: "rate-card", rating: 0 });
});

test("multi_select kind permits selecting multiple options without redundant flags", () => {
  const document = lesson([{ type: "question", id: "q", kind: "multi_select", prompt: "Select both", choices: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }]);
  expect(validateUiActionAgainstDocument({ schemaVersion: 1, type: "choose-option", documentId: document.id, documentRevision: 0, nodeId: "q", optionIds: ["a", "b"], idempotencyKey: "both" }, document)).toBe(true);
});

test("cancelling flashcard reveal never exposes its answer or records a rating", async () => {
  const h = host(lesson([{ type: "deck", id: "deck", title: "Deck", topic: "Recall", cards: [{ id: "card", front: "Prompt", back: "Secret answer" }] }]));
  const shown: unknown[] = [];
  h.surface.presentSelect = async (...asked) => { shown.push(asked); return "Stop here"; };
  h.activate(); await h.controls[0]!.run();
  expect(shown).toHaveLength(1);
  expect(JSON.stringify(shown)).not.toContain("Secret answer");
  expect(h.actions).toHaveLength(0);
});

test("a deck is gone through card by card, and one left halfway goes on where it stopped", async () => {
  const cards = ["One", "Two", "Three"].map((front) => ({ id: front.toLowerCase(), front, back: `${front}, the back` }));
  const h = host(lesson([{ type: "deck", id: "deck", title: "Counting", topic: "Numbers", cards }]));
  const asked: string[] = [];
  const told: string[] = [];
  const ratings = [2, undefined, 0, undefined, 3, 1, 2];
  h.surface.setStatus = (text) => { told.push(text); };
  h.surface.presentCard = async (title) => {
    asked.push(title);
    const rating = ratings.shift();
    return rating === undefined ? undefined : { rating: rating as 0 | 1 | 2 | 3, at: "2026-09-07T10:00:00.000Z" };
  };
  const list = () => h.controls.slice(0, 2).map(({ label, description }) => `${label} — ${description}`);
  h.activate();
  // Enter goes through all of them; a single card is further down.
  expect(list()).toEqual(["Complete deck: Counting — 3 cards, one after another", "Rate card: One — undefined"]);
  await h.controls[0]!.run();
  expect(told).toEqual(["1 of 3 rated · ^U goes on from there"]);
  expect(list()).toEqual(["Complete deck: Counting — 1 of 3 rated", "Start again from the first card — undefined"]);
  await h.controls[0]!.run();
  expect(asked).toEqual(["Card 1 of 3\nOne", "Card 2 of 3\nTwo", "Card 2 of 3\nTwo", "Card 3 of 3\nThree"]);
  expect(h.actions).toHaveLength(0);
  await h.controls[1]!.run();
  expect(h.actions).toMatchObject([{
    type: "complete-deck",
    // What the scheduler makes of a first review, not numbers of the terminal's own.
    ratings: [{ cardId: "one", rating: 3, appliedIntervalDays: 1, easeAfter: 2.65 }, { cardId: "two", rating: 1, appliedIntervalDays: 1, easeAfter: 2.35 }, { cardId: "three", rating: 2, appliedIntervalDays: 1, easeAfter: 2.5 }],
    summary: { reviewed: 3, lapses: 0 },
  }]);
  expect(list()[1]).toBe("Rate card: One — undefined");
});

test("a deck with nothing left in it offers nothing to do", () => {
  const h = host(lesson([{ type: "deck", id: "deck", title: "Deck", topic: "Recall", cards: [] }]));
  h.activate();
  expect(h.controls).toHaveLength(0);
});

test("restored submission snapshots retain the completed revision and readable learner work", async () => {
  const h = host(lesson([{ type: "question", id: "q", prompt: "Why?" }]));
  const document = lesson([{ type: "callout", id: "result", tone: "check", markdown: "Saved for feedback" }]);
  document.revision = 1;
  h.messages.push({ role: "custom", customType: "keating-ui-submission", content: '{"internal":"wire"}', details: { document, learnerSummary: "Why?\nBecause of evidence." } });
  await h.controller.initialize();
  expect(h.controller.getActiveUiDocument()).toEqual(document);
  expect(h.controls).toHaveLength(0);
  expect(h.entries.at(-1).body).toBe("Why?\nBecause of evidence.");
});
