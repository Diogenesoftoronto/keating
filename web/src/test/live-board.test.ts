import { describe, expect, test } from "bun:test";
import { validateUiDocument } from "@keating/learner-contracts";

import {
	LIVE_BOARD_MAX_CARDS,
	LIVE_BOARD_TOOL,
	addLiveBoardCard,
	emptyLiveBoard,
	liveBoardAnswerText,
	liveBoardToolResult,
	liveBoardTranscriptText,
	liveTurnsWithBoard,
	readLiveBoardCard,
	removeLiveBoardCard,
	type LiveBoardCard,
} from "../keating/live-board";
import { buildLiveHistory } from "../keating/live-history";
import { parseOpenUIMessageSegments } from "../keating/openui/segments";

const options = { id: "board-test-1", turn: 0, interactive: true, now: new Date("2026-12-10T12:00:00Z") };

function card(args: Record<string, unknown>, overrides: Partial<typeof options> = {}): LiveBoardCard {
	const read = readLiveBoardCard(args, { ...options, ...overrides });
	if ("error" in read) throw new Error(read.error);
	return read.card;
}

const question = {
	kind: "question", title: "Eigenvector check", question: "What stays the same for an eigenvector?",
	choices: ["Its length", "Its direction", "Its position"], answer: "its direction", why: "It is only scaled.",
};

describe("live board cards", () => {
	test("every kind becomes a valid learner document", () => {
		const cards = [
			card({ kind: "note", title: "Eigenvector", text: "A vector whose direction a transformation leaves alone: $Av = \\lambda v$." }),
			card({ kind: "steps", title: "Finding eigenvalues", steps: ["Write $A - \\lambda I$", "Set the determinant to zero", "Solve for $\\lambda$"] }),
			card(question),
			card({ kind: "flashcards", title: "Linear algebra terms", cards: [{ front: "Eigenvalue", back: "The stretch factor" }, { front: "Eigenvector", back: "The direction kept" }] }),
			card({ kind: "diagram", title: "Bayes", diagram: "flowchart LR\n  Prior --> Evidence --> Posterior" }),
		];
		expect(cards.map((entry) => entry.document.nodes[0].type)).toEqual(["callout", "markdown", "question", "deck", "concept-map"]);
		for (const entry of cards) expect(validateUiDocument(entry.document)).toBe(true);
		const steps = cards[1].document.nodes[0];
		expect(steps.type === "markdown" && steps.markdown).toContain("1. Write $A - \\lambda I$\n2. Set the determinant to zero");
		const diagram = cards[4].document.nodes[0];
		expect(diagram.type === "concept-map" && diagram.source).toBe("flowchart LR\n  Prior --> Evidence --> Posterior");
	});

	test("a question keeps its correct choice whatever the capitalisation", () => {
		const node = card(question).document.nodes[0];
		if (node.type !== "question") throw new Error("expected a question");
		expect(node.choices?.map((choice) => choice.label)).toEqual(["Its length", "Its direction", "Its position"]);
		expect(node.correctAnswer).toBe("choice-2");
		expect(node.explanation).toBe("It is only scaled.");
	});

	test("without a way to report a tap, a question is shown to be answered aloud", () => {
		const node = card(question, { interactive: false }).document.nodes[0];
		if (node.type !== "callout") throw new Error("expected a callout");
		expect(node.title).toBe("What stays the same for an eigenvector?");
		expect(node.markdown).toContain("B. Its direction");
		expect(node.markdown).toContain("Say your answer out loud.");
	});

	test("a card the tutor got wrong comes back as a sentence it can act on", () => {
		const read = (args: Record<string, unknown>) => readLiveBoardCard(args, options);
		expect(read({ kind: "poster", title: "x" })).toEqual({ error: "`kind` must be one of note, steps, question, flashcards, diagram." });
		expect(read({ kind: "note", title: " " })).toEqual({ error: "A card needs a short `title`." });
		expect(read({ kind: "note", title: "Term" })).toEqual({ error: "A note needs `text`: the idea in one to three sentences." });
		expect(read({ kind: "steps", title: "Plan", steps: ["Only one"] })).toEqual({ error: "Steps need `steps`: two to eight short strings, in order." });
		expect(read({ ...question, answer: "Its colour" })).toEqual({ error: "A question needs `answer` copied exactly from one of `choices`." });
		expect(read({ ...question, choices: ["Same", "same ", "Same"] })).toHaveProperty("error");
		expect(read({ kind: "flashcards", title: "Deck", cards: [{ front: "Only", back: "one" }] })).toHaveProperty("error");
		expect(read({ kind: "diagram", title: "Map", diagram: "A --> B" })).toHaveProperty("error");
	});

	test("long input is trimmed to a glance, not rejected", () => {
		const long = card({ kind: "steps", title: "T".repeat(300), steps: Array.from({ length: 20 }, (_, index) => `Step ${index} ${"x".repeat(400)}`) });
		expect(long.title.length).toBe(80);
		const node = long.document.nodes[0];
		expect(node.type === "markdown" && node.markdown.split("\n").filter((line) => /^\d+\. /.test(line)).length).toBe(8);
	});

	test("the board keeps the newest cards and tells the tutor where a card landed", () => {
		let board = emptyLiveBoard();
		for (let index = 1; index <= LIVE_BOARD_MAX_CARDS + 2; index += 1) {
			board = addLiveBoardCard(board, card({ kind: "note", title: `Card ${index}`, text: "Body" }, { id: `board-test-${index}` }));
		}
		expect(board.cards).toHaveLength(LIVE_BOARD_MAX_CARDS);
		expect(board.cards[0].title).toBe("Card 3");
		expect(liveBoardToolResult(board.cards.at(-1)!, board)).toBe("On the board now: note “Card 14” (card 12 of this call). Keep talking; do not read it out.");
		expect(removeLiveBoardCard(board, "board-test-14").cards.at(-1)?.title).toBe("Card 13");
	});

	test("a tapped answer is reported in the learner's own choice", () => {
		expect(liveBoardAnswerText(card(question), ["choice-2"])).toBe("On the board, for “What stays the same for an eigenvector?”, the learner chose: Its direction.");
		expect(liveBoardAnswerText(card(question), [])).toBeNull();
		expect(liveBoardAnswerText(card({ kind: "note", title: "Term", text: "Body" }), ["choice-1"])).toBeNull();
	});

	test("the tool describes every argument it reads", () => {
		const properties = LIVE_BOARD_TOOL.parameters.properties as Record<string, unknown>;
		expect(Object.keys(properties).sort()).toEqual(["answer", "cards", "choices", "diagram", "kind", "question", "steps", "text", "title", "why"]);
		expect(LIVE_BOARD_TOOL.parameters.required).toEqual(["kind", "title"]);
	});
});

describe("a board kept after the call", () => {
	const cards = [card(question), card({ kind: "note", title: "Eigenvalue", text: "The factor an eigenvector is scaled by." }, { id: "board-test-2" })];
	const saved = `Picture a transformation stretching one line.\n\n${liveBoardTranscriptText(cards)}`;

	test("chat reads the saved cards back as the same documents", () => {
		const segments = parseOpenUIMessageSegments(saved, { sessionId: "session-1", messageId: "message-1" });
		expect(segments.map((segment) => segment.type)).toEqual(["text", "openui", "text", "openui"]);
		const documents = segments.flatMap((segment) => (segment.type === "openui" && segment.format === "document" ? [segment] : []));
		expect(documents.map((segment) => segment.error)).toEqual([undefined, undefined]);
		expect(documents.map((segment) => segment.document?.nodes[0].type)).toEqual(["question", "callout"]);
		expect(documents.map((segment) => segment.metadata.lifecycle)).toEqual(["resumable", "resumable"]);
		expect(new Set(documents.map((segment) => segment.metadata.id)).size).toBe(2);
	});

	test("each card is kept with the turn it went up in", () => {
		const turns = [{ user: "What is an eigenvector?", assistant: "A direction that survives." }, { user: "And the number?", assistant: "That is the eigenvalue." }];
		const [first, second, late] = [card(question, { turn: 0 }), card({ kind: "note", title: "Eigenvalue", text: "The scale factor." }, { id: "board-test-2", turn: 1 }),
			card({ kind: "note", title: "After the last word", text: "Still kept." }, { id: "board-test-3", turn: 2 })];
		const kept = liveTurnsWithBoard(turns, [first, second, late]);
		expect(kept.map((turn) => turn.user)).toEqual(["What is an eigenvector?", "And the number?"]);
		expect(kept[0].assistant).toBe(`A direction that survives.\n\n${liveBoardTranscriptText([first])}`);
		expect(kept[1].assistant).toBe(`That is the eigenvalue.\n\n${liveBoardTranscriptText([second, late])}`);
		// Nothing on the board leaves the transcript exactly as it was.
		expect(liveTurnsWithBoard(turns, [])).toEqual(turns);
		// A board with nothing transcribed around it is still kept.
		expect(liveTurnsWithBoard([], [first])).toEqual([{ user: "", assistant: liveBoardTranscriptText([first]) }]);
	});

	test("the next call is told what was said, not handed the documents", () => {
		const history = buildLiveHistory([
			{ role: "user", content: [{ type: "text", text: "Can we make eigenvectors visible?" }] },
			{ role: "assistant", content: [{ type: "text", text: saved }] },
		]);
		expect(history).toEqual([
			{ role: "user", text: "Can we make eigenvectors visible?" },
			{ role: "assistant", text: "Picture a transformation stretching one line." },
		]);
	});
});
