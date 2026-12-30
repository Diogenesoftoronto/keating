import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OPENUI_JSON_PARITY_FIXTURE,
  type UiAction,
  type UiActionResult,
  type UiDocument,
  type UiDocumentNode,
  type UiQuestion,
} from "@keating/learner-contracts";

import {
  PI_UI_ACTION_COMMAND,
  RpcUiActionDispatcher,
  decodeUiActionEnvelope,
  decodeUiActionResultNotification,
  encodeUiActionEnvelope,
  registerPiUiActionCommand,
} from "../src/tui/ui/rpc-action-transport.js";
import { loadTuiReviewDashboard } from "../src/tui/review.js";
import { uiDocumentPresentation } from "../src/tui/ui/render.js";

function fixture(): { document: UiDocument; action: UiAction } {
  const document = structuredClone(OPENUI_JSON_PARITY_FIXTURE);
  return {
    document,
    action: {
      schemaVersion: 1,
      type: "update-notes",
      documentId: document.id,
      documentRevision: document.revision,
      nodeId: "notes",
      value: "Terminal evidence",
      idempotencyKey: "rpc-notes-1",
    },
  };
}

/** Hand `fields` in for the only node of a document, and read what the learner is shown for it: their turn, and what came of it. */
async function handIn(node: UiDocumentNode, fields: Record<string, unknown>, prepare?: (cwd: string) => Promise<unknown>) {
  const cwd = await mkdtemp(join(tmpdir(), "keating-ui-receiver-"));
  try {
    await prepare?.(cwd);
    let handler!: Parameters<Parameters<typeof registerPiUiActionCommand>[0]["registerCommand"]>[1]["handler"];
    let turn = "";
    const notices: string[] = [];
    registerPiUiActionCommand({
      registerCommand(_name, command) { handler = command.handler; },
      sendMessage(message) { turn = (message.details as { learnerSummary: string }).learnerSummary; },
    });
    const { description: _description, ...fixture } = structuredClone(OPENUI_JSON_PARITY_FIXTURE);
    const document: UiDocument = { ...fixture, title: "Entropy", nodes: [node], revision: 0, lifecycle: "ready" };
    const action = { schemaVersion: 1, documentId: document.id, documentRevision: 0, nodeId: node.id, idempotencyKey: "hand-in", ...fields } as UiAction;
    await handler(encodeUiActionEnvelope(action, document), { cwd, ui: { notify(message: string) { notices.push(message); } } });
    const result = decodeUiActionResultNotification(notices[0]!)!.resultingDocument!;
    return { turn, result: uiDocumentPresentation(result).body.join("\n"), cards: (await loadTuiReviewDashboard(cwd).catch(() => undefined))?.cards };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const deck: UiDocumentNode = { type: "deck", id: "deck", title: "Deck", topic: "Horns", cards: [{ id: "card", front: "Goat?", back: "Yes" }, { id: "hen", front: "Hen?", back: "No" }] };
const blanks: UiQuestion = { id: "blanks", kind: "fill_in", prompt: "A state with ___ ways has more than one with ___.", blanks: [{}, {}], correctAnswers: ["many", "few"] };
const order: UiQuestion = { id: "order", kind: "ordering", prompt: "From the fewest to the most.", items: ["Two heads", "Four heads"], correctAnswers: ["Four heads", "Two heads"] };
const why: UiQuestion = { id: "why", kind: "short_answer", prompt: "Why is that?" };
const horns: UiQuestion = { id: "horns", kind: "multi_select", prompt: "Which have horns?", choices: [{ id: "cow", label: "A cow" }, { id: "hen", label: "A hen" }, { id: "goat", label: "A goat" }], correctAnswers: ["cow", "goat"] };
const kinds: UiQuestion = { id: "kinds", kind: "matching", prompt: "Which is which?", items: ["salmon", "sparrow"], requireReasons: true, choices: [{ id: "fish", label: "Fish" }, { id: "bird", label: "Bird" }], correctMatches: ["fish", "bird"] };

describe("what the learner reads of an answer", () => {
  const quiz = (credits: Record<string, number>, answers: Array<[string, string]>, pending: string[]) => ({
    type: "complete-quiz", resultId: "result", answers: answers.map(([questionId, answer]) => ({ questionId, answer })),
    score: 0, partialCreditPoints: 0, partialCredits: credits, timing: { totalMs: 1, perQuestionMs: {} },
    flaggedQuestionIds: [], pendingGradeQuestionIds: pending, skippedQuestionIds: [],
  });

  test("a quiz quotes each question over its answer, and says what to look at again without giving it away", async () => {
    const { turn, result } = await handIn({ type: "quiz", id: "quiz", title: "Counting", questions: [why, blanks, order, horns, kinds] }, quiz(
      { why: 0, blanks: 1, order: 0, horns: 1, kinds: 0 },
      [["why", "There is one way,\nand there are six."], ["blanks", "many,few"], ["order", "Two heads,Four heads"], ["horns", "cow,goat"], ["kinds", "salmon:fish (It has fins; look.); sparrow:bird (It flies.)"]],
      ["why", "kinds"],
    ));
    expect(turn).toBe([
      "> Why is that?", "", "There is one way,", "and there are six.", "",
      "> A state with ___ ways has more than one with ___.", "", "1. many", "2. few", "",
      "> From the fewest to the most.", "", "1. Two heads", "2. Four heads", "",
      "> Which have horns?", "", "- A cow", "- A goat", "",
      "> Which is which?", "", "- salmon: Fish — It has fins; look.", "- sparrow: Bird — It flies.",
    ].join("\n"));
    expect(result).toBe([
      "### Quiz submitted", "Objective score: 2/3", "", "2 responses pending tutor review.", "", "Look again at:", "", "3. From the fewest to the most.",
    ].join("\n"));
  });

  test("a recorded answer that cannot be told apart is read back as it was written", async () => {
    const { turn } = await handIn({ type: "quiz", id: "quiz", title: "Counting", questions: [blanks, order, kinds] }, quiz(
      { blanks: 0, order: 0, kinds: 0 }, [["blanks", "many, or so, and few"], ["order", "Two heads"], ["kinds", "salmon is the fish"]], ["kinds"],
    ));
    expect(turn.split("\n").filter((line) => line !== "" && !line.startsWith(">"))).toEqual(["many, or so, and few", "Two heads", "salmon is the fish"]);
  });

  test("a single question says what was answered and, when that was not it, what was expected", async () => {
    const wrong = await handIn({ type: "question", ...horns, explanation: "Hens have combs." }, { type: "choose-option", optionIds: ["cow", "hen"] });
    expect(wrong.turn).toBe("> Which have horns?\n\n- A cow\n- A hen");
    expect(wrong.result).toBe("### Answer recorded: not quite\nYour answer:\n\n- A cow\n- A hen\n\nExpected:\n\n- A cow\n- A goat\n\nHens have combs.");
    const right = await handIn({ type: "question", ...kinds, requireReasons: false }, { type: "submit-answer", answer: [{ item: "salmon", optionId: "fish" }, { item: "sparrow", optionId: "bird" }] });
    expect(right.result).toBe("### Answer recorded: correct\nYour answer:\n\n- salmon: Fish\n- sparrow: Bird");
    const one = await handIn({ type: "question", ...horns, kind: "choice", correctAnswers: ["goat"] }, { type: "choose-option", optionIds: ["goat"] });
    expect(one.result).toBe("### Answer recorded: correct\nYour answer: A goat");
  });

  test("a group of questions reads like a quiz, with what was added to a choice under it", async () => {
    const { turn, result } = await handIn({ type: "question-group", id: "group", questions: [{ ...horns, allowText: true }, order] }, { type: "submit-question-group", responses: [
      { questionId: "horns", type: "choice", optionIds: ["goat"], text: "I am not sure about cows." }, { questionId: "order", type: "order", items: ["Four heads", "Two heads"] },
    ] });
    expect(turn).toBe("> Which have horns?\n\nA goat\n\nI am not sure about cows.\n\n> From the fewest to the most.\n\n1. Four heads\n2. Two heads");
    expect(result).toBe("### Answers submitted\n2 responses pending tutor review.");
  });

  test("a card comes back in so many days, not at a time to work out", async () => {
    const { result, cards } = await handIn(deck, { type: "rate-card", cardId: "card", rating: 2 });
    expect(result).toContain("Card rated 2");
    expect(result).toContain("Next review: in 1d");
    expect(cards).toMatchObject([{ topic: "Horns", front: "Goat?", back: "Yes", srs: { intervalDays: 1, lastRating: 2 } }]);
  });

  test("a deck gone through in a lesson is on the review schedule, card by card", async () => {
    const rated = { appliedIntervalDays: 1, easeAfter: 2.5 };
    const { result, cards } = await handIn(deck, { type: "complete-deck", ratings: [{ cardId: "card", rating: 2, ...rated }, { cardId: "hen", rating: 0, ...rated }], summary: { reviewed: 2, lapses: 1 } });
    expect(result).toContain("2 cards reviewed · 1 did not come back");
    expect(result).toContain("Next review: in 10m at the earliest");
    expect(cards?.map((card) => [card.front, card.srs.lastRating])).toEqual([["Hen?", 0], ["Goat?", 2]]);
  });

  test("a schedule that cannot be saved is not promised", async () => {
    const { result } = await handIn(deck, { type: "rate-card", cardId: "card", rating: 2 }, async (cwd) => {
      await mkdir(join(cwd, ".keating", "state"), { recursive: true });
      await writeFile(join(cwd, ".keating", "state", "tui-review.json"), "{not-json");
    });
    expect(result).toContain("Card rated 2");
    expect(result).toContain("This card could not be added to your reviews.");
    expect(result).not.toContain("Next review");
  });
});

describe("Pi canonical UI action transport", () => {
  test("round-trips only bounded, correlated shared-contract envelopes", () => {
    const { action, document } = fixture();
    expect(decodeUiActionEnvelope(encodeUiActionEnvelope(action, document))).toEqual({ action, sourceDocument: document });
    expect(() => decodeUiActionEnvelope(Buffer.from("{}", "utf8").toString("base64url"))).toThrow();
    expect(() => decodeUiActionEnvelope("../not-base64")).toThrow();
  });

  test("dispatches through the public prompt/notify path and validates the ACK", async () => {
    const { action, document } = fixture();
    let listener: ((event: unknown) => void) | undefined;
    const prompts: string[] = [];
    const client = {
      onEvent(next: (event: unknown) => void) { listener = next; return () => { listener = undefined; }; },
      async getCommands() { return [{ name: PI_UI_ACTION_COMMAND, source: "extension" }]; },
      async getState() { return { isStreaming: false }; },
      async prompt(message: string) {
        prompts.push(message);
        const encoded = message.slice(message.indexOf(" ") + 1);
        const envelope = decodeUiActionEnvelope(encoded);
        const result: UiActionResult = {
          schemaVersion: 1,
          documentId: envelope.action.documentId,
          sourceRevision: envelope.action.documentRevision,
          actionIdempotencyKey: envelope.action.idempotencyKey,
          status: "accepted",
          documentLifecycle: envelope.sourceDocument.lifecycle,
        };
        const notification = `KEATING_UI_ACTION_RESULT_V1:${Buffer.from(JSON.stringify(result), "utf8").toString("base64url")}`;
        queueMicrotask(() => listener?.({ type: "extension_ui_request", method: "notify", message: notification }));
      },
    };
    const dispatcher = new RpcUiActionDispatcher(client, 50);
    expect(await dispatcher.dispatch(action, document)).toMatchObject({ status: "accepted", actionIdempotencyKey: "rpc-notes-1" });
    expect(prompts[0]).toStartWith(`/${PI_UI_ACTION_COMMAND} `);
    dispatcher.dispose();
  });

  test("returns typed retryable recovery for missing receiver, busy runtime, and ACK timeout", async () => {
    const { action, document } = fixture();
    const missing = new RpcUiActionDispatcher({ onEvent() {}, async getCommands() { return []; }, async prompt() {} }, 5);
    expect(await missing.dispatch(action, document)).toMatchObject({ status: "retryable", retryAfterMs: 0 });

    const busy = new RpcUiActionDispatcher({ onEvent() {}, async getCommands() { return [{ name: PI_UI_ACTION_COMMAND, source: "extension" }]; }, async getState() { return { isStreaming: true }; }, async prompt() {} }, 5);
    expect(await busy.dispatch(action, document)).toMatchObject({ status: "retryable", message: expect.stringContaining("still responding") });

    const timeout = new RpcUiActionDispatcher({ onEvent() {}, async getCommands() { return [{ name: PI_UI_ACTION_COMMAND, source: "extension" }]; }, async prompt() {} }, 2);
    expect(await timeout.dispatch(action, document)).toMatchObject({ status: "retryable", message: expect.stringContaining("did not acknowledge") });
  });

  test("receiver materializes notes, persists a separate idempotent ledger, and replays exactly", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-tui-rpc-receiver-"));
    try {
      const commands = new Map<string, { handler(args: string | string[], ctx: any): Promise<void> }>();
      registerPiUiActionCommand({ registerCommand(name, command) { commands.set(name, command); } });
      const notifications: string[] = [];
      const ctx = { cwd, ui: { notify(message: string) { notifications.push(message); } } };
      const { action, document } = fixture();
      const encoded = encodeUiActionEnvelope(action, document);
      await commands.get(PI_UI_ACTION_COMMAND)!.handler(encoded, ctx);
      await commands.get(PI_UI_ACTION_COMMAND)!.handler(encoded, ctx);

      expect(notifications).toHaveLength(2);
      const first = decodeUiActionResultNotification(notifications[0]!);
      const replay = decodeUiActionResultNotification(notifications[1]!);
      expect(first).toMatchObject({ status: "completed", resultingDocument: { revision: document.revision + 1 } });
      expect(first?.resultingDocument?.nodes.find((node) => node.id === "notes")).toMatchObject({ type: "notes", value: "Terminal evidence" });
      expect(replay).toEqual(first);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
