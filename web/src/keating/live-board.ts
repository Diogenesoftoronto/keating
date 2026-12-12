/**
 * The board of a live conversation: what the tutor puts in front of the learner while it talks.
 *
 * A call used to be a voice and a transcript. Anything worth looking at (the term just defined, the
 * steps being walked through, a quick check) could only be said. The board gives the voice model one
 * tool, `show_on_board`, with a handful of small card kinds it can fill in mid-sentence. Each card is
 * an ordinary learner document, so the board renders with the same components as chat and the cards
 * can be kept in the conversation when the call ends.
 *
 * Pure data: no DOM and no provider imports, so the tool contract can be unit tested.
 */
import { UI_CONTRACT_VERSION, validateUiDocument, type UiDocument, type UiDocumentNode } from "@keating/learner-contracts";
import type { LiveTranscriptTurn } from "./live-transcript";
import type { LiveSpeechTool } from "./speech";

export const LIVE_BOARD_TOOL_NAME = "show_on_board";

export type LiveBoardKind = "note" | "steps" | "question" | "flashcards" | "diagram";

export interface LiveBoardCard {
	id: string;
	kind: LiveBoardKind;
	title: string;
	document: UiDocument;
	/** The transcript turn the card went up in, so a saved call keeps cards beside what was said. */
	turn: number;
}

export interface LiveBoardState {
	/** Oldest first. */
	cards: LiveBoardCard[];
}

/** Enough for a lesson; past this the oldest card makes room. */
export const LIVE_BOARD_MAX_CARDS = 12;

const LIMITS = { title: 80, text: 700, step: 220, steps: 8, choice: 160, choices: 5, front: 200, back: 400, cards: 12, diagram: 2400 };

export const LIVE_BOARD_KIND_LABEL: Record<LiveBoardKind, string> = {
	note: "Note",
	steps: "Steps",
	question: "Quick check",
	flashcards: "Flashcards",
	diagram: "Diagram",
};

export const LIVE_BOARD_TOOL: LiveSpeechTool = {
	name: LIVE_BOARD_TOOL_NAME,
	description: [
		"Put one card on the board the learner is looking at during this call, then keep talking.",
		"Use it at the moment seeing something helps: a term you just defined, a formula, the steps you are walking through, a quick check with choices, a few flashcards to practise, or a diagram of how parts connect.",
		"One card per call. Keep it short: the board is a glance, not a page. Say that it is up instead of reading it out.",
	].join(" "),
	parameters: {
		type: "object",
		properties: {
			kind: {
				type: "string",
				enum: ["note", "steps", "question", "flashcards", "diagram"],
				description: "note: one idea, definition or formula (uses text). steps: an ordered list (uses steps). question: a quick check (uses question, choices, answer, why). flashcards: two or more cards to practise (uses cards). diagram: how parts connect (uses diagram).",
			},
			title: { type: "string", description: "A few words naming the card, such as the term being defined." },
			text: { type: "string", description: "For a note: one to three sentences. Markdown and $math$ are allowed." },
			steps: { type: "array", items: { type: "string" }, description: "For steps: two to eight short steps, in order." },
			question: { type: "string", description: "For a question: what you are asking." },
			choices: { type: "array", items: { type: "string" }, description: "For a question: two to five choices." },
			answer: { type: "string", description: "For a question: the correct choice, copied exactly from choices." },
			why: { type: "string", description: "For a question: one sentence on why that choice is right." },
			cards: {
				type: "array",
				description: "For flashcards: two to twelve cards.",
				items: {
					type: "object",
					properties: {
						front: { type: "string", description: "The prompt side." },
						back: { type: "string", description: "The answer side." },
					},
					required: ["front", "back"],
				},
			},
			diagram: { type: "string", description: "For a diagram: Mermaid flowchart source, for example: flowchart LR\\n  Prior --> Evidence --> Posterior" },
		},
		required: ["kind", "title"],
	},
};

/** Added to a live session's instructions when the board tool is offered. */
export const LIVE_BOARD_INSTRUCTIONS = [
	"The learner can see a board during this call. Call show_on_board when seeing something helps more than hearing it:",
	"a term you just defined, a formula, steps you are walking through, a quick check, flashcards to practise, or a diagram.",
	"Put up one card at a time, at the moment you talk about it, and mention that it is on the board. Do not read a card out word for word, and do not put up something you have not said.",
	"When the learner answers a quick check on the board you are told what they chose; respond to that answer out loud.",
].join(" ");

const text = (value: unknown, limit: number): string =>
	typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";

/** Keeps line breaks, which Markdown and Mermaid both need. */
const block = (value: unknown, limit: number): string =>
	typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim().slice(0, limit) : "";

const list = (value: unknown, limit: number, each: number): string[] =>
	Array.isArray(value) ? value.map((entry) => text(entry, each)).filter(Boolean).slice(0, limit) : [];

function nodeFor(kind: LiveBoardKind, title: string, args: Record<string, unknown>, id: string, interactive: boolean): UiDocumentNode | string {
	if (kind === "note") {
		const markdown = block(args.text, LIMITS.text);
		if (!markdown) return "A note needs `text`: the idea in one to three sentences.";
		return { type: "callout", id, tone: "info", title, markdown };
	}
	if (kind === "steps") {
		const steps = list(args.steps, LIMITS.steps, LIMITS.step);
		if (steps.length < 2) return "Steps need `steps`: two to eight short strings, in order.";
		return { type: "markdown", id, markdown: `### ${title}\n\n${steps.map((step, index) => `${index + 1}. ${step}`).join("\n")}` };
	}
	if (kind === "question") {
		const prompt = text(args.question, LIMITS.text) || title;
		const choices = [...new Set(list(args.choices, LIMITS.choices, LIMITS.choice))];
		if (choices.length < 2) return "A question needs `choices`: two to five different options.";
		const answer = text(args.answer, LIMITS.choice);
		const correct = choices.findIndex((choice) => choice.toLowerCase() === answer.toLowerCase());
		if (correct < 0) return "A question needs `answer` copied exactly from one of `choices`.";
		const why = text(args.why, LIMITS.text);
		// Without a way to tell the tutor what was tapped, a tappable question would be answered into
		// the void. Show it as something to answer out loud instead.
		if (!interactive) {
			const letters = choices.map((choice, index) => `${String.fromCharCode(65 + index)}. ${choice}`).join("\n");
			return { type: "callout", id, tone: "check", title: prompt, markdown: `${letters}\n\nSay your answer out loud.` };
		}
		return {
			type: "question", id, header: title, prompt, kind: "choice",
			choices: choices.map((label, index) => ({ id: `choice-${index + 1}`, label })),
			correctAnswer: `choice-${correct + 1}`,
			...(why ? { explanation: why } : {}),
		};
	}
	if (kind === "flashcards") {
		const cards = (Array.isArray(args.cards) ? args.cards : [])
			.map((entry) => ({ front: text((entry as { front?: unknown })?.front, LIMITS.front), back: text((entry as { back?: unknown })?.back, LIMITS.back) }))
			.filter((card) => card.front && card.back)
			.slice(0, LIMITS.cards);
		if (cards.length < 2) return "Flashcards need `cards`: at least two, each with `front` and `back`.";
		return { type: "deck", id, title, topic: title, cards: cards.map((card, index) => ({ id: `card-${index + 1}`, ...card })) };
	}
	const source = block(args.diagram, LIMITS.diagram);
	if (!/^(flowchart|graph)\s/i.test(source)) return "A diagram needs `diagram`: Mermaid source starting with `flowchart LR` or `flowchart TD`.";
	return { type: "concept-map", id, title, source };
}

/**
 * Turn the tutor's tool arguments into a card, or into a sentence telling it what to fix.
 *
 * `interactive` says whether a learner's tap can be reported back to the tutor in this session.
 */
export function readLiveBoardCard(
	args: Record<string, unknown>,
	options: { id: string; turn: number; interactive: boolean; now?: Date },
): { card: LiveBoardCard } | { error: string } {
	const kind = text(args.kind, 20) as LiveBoardKind;
	if (!(kind in LIVE_BOARD_KIND_LABEL)) return { error: "`kind` must be one of note, steps, question, flashcards, diagram." };
	const title = text(args.title, LIMITS.title);
	if (!title) return { error: "A card needs a short `title`." };
	const node = nodeFor(kind, title, args, "card", options.interactive);
	if (typeof node === "string") return { error: node };
	const at = (options.now ?? new Date()).toISOString();
	const document: UiDocument = {
		schemaVersion: UI_CONTRACT_VERSION,
		id: options.id,
		revision: 0,
		lifecycle: "ready",
		retention: "resumable",
		supportedSurfaces: ["web", "desktop", "mobile"],
		nodes: [node],
		createdAt: at,
		updatedAt: at,
	};
	if (!validateUiDocument(document)) return { error: "That card could not be shown. Try a shorter, simpler one." };
	return { card: { id: options.id, kind, title, document, turn: options.turn } };
}

export function emptyLiveBoard(): LiveBoardState {
	return { cards: [] };
}

export function addLiveBoardCard(state: LiveBoardState, card: LiveBoardCard): LiveBoardState {
	return { cards: [...state.cards.filter((existing) => existing.id !== card.id), card].slice(-LIVE_BOARD_MAX_CARDS) };
}

export function removeLiveBoardCard(state: LiveBoardState, id: string): LiveBoardState {
	return { cards: state.cards.filter((card) => card.id !== id) };
}

/** What the tutor hears back once a card is up. */
export function liveBoardToolResult(card: LiveBoardCard, state: LiveBoardState): string {
	return `On the board now: ${LIVE_BOARD_KIND_LABEL[card.kind].toLowerCase()} “${card.title}” (card ${state.cards.length} of this call). Keep talking; do not read it out.`;
}

/** The sentence sent to the tutor when the learner answers a quick check by tapping. */
export function liveBoardAnswerText(card: LiveBoardCard, optionIds: readonly string[]): string | null {
	const node = card.document.nodes[0];
	if (node?.type !== "question" || !node.choices) return null;
	const chosen = node.choices.filter((choice) => optionIds.includes(choice.id)).map((choice) => choice.label);
	if (!chosen.length) return null;
	return `On the board, for “${node.prompt}”, the learner chose: ${chosen.join("; ")}.`;
}

/** Whether the choices tapped on a quick check are the right ones. Null when the card is not a quick check. */
export function liveBoardAnswerIsCorrect(card: LiveBoardCard, optionIds: readonly string[]): boolean | null {
	const node = card.document.nodes[0];
	if (node?.type !== "question" || typeof node.correctAnswer !== "string") return null;
	return optionIds.length === 1 && optionIds[0] === node.correctAnswer;
}

/**
 * The cards as fenced learner documents, ready to append to a saved assistant message. Chat parses
 * these fences into the same interactive components the board showed.
 */
export function liveBoardTranscriptText(cards: readonly LiveBoardCard[]): string {
	return cards
		.map((card) => `\`\`\`ui-document id=${card.id} lifecycle=resumable\n${JSON.stringify(card.document)}\n\`\`\``)
		.join("\n\n");
}

/**
 * The call as it is kept: each turn's reply followed by the cards that went up during it.
 * A card from after the last finished turn joins the last one, and a board with nothing said
 * around it still gets a turn to live in.
 */
export function liveTurnsWithBoard(turns: readonly LiveTranscriptTurn[], cards: readonly LiveBoardCard[]): LiveTranscriptTurn[] {
	if (cards.length === 0) return [...turns];
	const spoken = turns.length > 0 ? [...turns] : [{ user: "", assistant: "" }];
	return spoken.map((turn, index) => {
		const last = index === spoken.length - 1;
		const shown = liveBoardTranscriptText(cards.filter((card) => card.turn === index || (last && card.turn > index)));
		return shown ? { user: turn.user, assistant: [turn.assistant.trim(), shown].filter(Boolean).join("\n\n") } : turn;
	});
}
