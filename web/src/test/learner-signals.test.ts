import { beforeEach, describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { quizSubmissionText } from "../components/chat/quiz-conversation";
import { feedbackSignal, messageFeedbackRecord, saveAnsweredQuestions } from "../hooks/agent/useLearnerSignalEvents";
import { attachmentText } from "../keating/attachment-text";
import { createKeatingTools } from "../keating/browser-tools";
import { buildComingUpQueue } from "../keating/coming-up";
import { extractSessionTurnOutcomes } from "../keating/core";
import { interactiveShareText } from "../keating/interactive-page/tutor-page";
import { createQuestionLearnerResponse, serializeLearnerResponse } from "../keating/learner-response";
import { serializeQuotedTurn, type PassageQuote } from "../keating/passage-quote";
import { computeSessionRewardedTurns } from "../keating/reward";
import { KeatingStorage, type FeedbackEntry } from "../keating/storage";

beforeEach(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
});

const quizReport = quizSubmissionText({
	resultId: "quiz-1", quizId: "tides", topic: "Tides", total: 1, score: 0,
	questions: [{ id: "q1", question: "Why is the tide high twice a day?", correctAnswer: "Two bulges", type: "short_answer" }],
	answers: { q1: "The moon pulls the water" }, timing: { totalMs: 5_000, perQuestionMs: { q1: 5_000 } },
}, () => 1)!;
const quote = (exact: string, comment?: string): PassageQuote => ({ source: { kind: "message", id: "reply-1" }, exact, comment });
const file = attachmentText("review.txt", "text/plain", "The second answer is wrong.");

/** Learner turns whose alarming words were written by the app, a file, the tutor or another person. */
const notTheLearner: Array<[string, { content: unknown; keatingPrivateFork?: unknown }]> = [
	["a quiz report", { content: quizReport }],
	["a result shared from an interactive page", { content: interactiveShareText({
		pageId: "page-1", title: "Find what is wrong", purpose: "exercise", result: { summary: "2 of 3 correct" } }) }],
	["answers given on a card", { content: serializeLearnerResponse(createQuestionLearnerResponse({
		topic: "Tides", answers: [{ question: "Why is the tide high twice a day?", answer: "Two bulges", grading: "pending" }] })) }],
	["an attached file", { content: `${file}\n\nPlease read this` }],
	["an attached file in its own part", { content: [{ type: "text", text: "Please read this" }, { type: "text", text: file }] }],
	["a passage quoted from the tutor", { content: serializeQuotedTurn({ quotes: [quote("Your first answer was incorrect.")], question: "Tell me more" }) }],
	["imported context", { content: "Someone wrote: that is wrong.", keatingPrivateFork: { version: 1, kind: "imported-context" } }],
];
/** The learner's own reaction beside text that is not theirs. */
const theLearner: Array<[string, unknown, string]> = [
	["a plain remark", "I'm lost", "I'm lost"],
	["a remark beside an attached file", `${file}\n\nI'm lost`, "I'm lost"],
	["a comment on a quoted passage", serializeQuotedTurn({ quotes: [quote("Your first answer was correct.", "I don't understand this")], question: "" }), "I don't understand this"],
];

describe("what counts as the learner's reaction", () => {
	const reward = (content: string) => computeSessionRewardedTurns({
		sessionId: "sea", title: "Tides", feedback: [], quizResults: [], usedFeedbackIds: new Set(),
		messages: [
			{ role: "user", content: "Teach me tides", timestamp: 1_000 },
			{ role: "assistant", content: "The moon pulls the sea.", timestamp: 2_000 },
			{ role: "user", content, timestamp: 3_000 },
		],
	})[0].signals.inferred?.signal;

	for (const [name, message] of notTheLearner) test(`${name} is not one`, async () => {
		const turn = { role: "user", timestamp: 3_000, ...message };
		expect(extractSessionTurnOutcomes([{ id: "sea", title: "Tides", messages: [turn] }])).toEqual([]);
		expect(await new KeatingStorage().recordLearnerTurnFeedback([turn], { sessionId: "sea", title: "Tides" })).toBe(0);
		if (typeof message.content === "string" && !message.keatingPrivateFork) expect(reward(message.content)).toBeUndefined();
	});

	for (const [name, content, words] of theLearner) test(`${name} is one`, async () => {
		const turn = { role: "user", timestamp: 3_000, content };
		expect(extractSessionTurnOutcomes([{ id: "sea", title: "Tides", messages: [turn] }])).toMatchObject([{ feedbackSignal: "confused" }]);
		const storage = new KeatingStorage();
		expect(await storage.recordLearnerTurnFeedback([turn], { sessionId: "sea", title: "Tides" })).toBe(1);
		expect(await storage.getFeedback()).toMatchObject([{ signal: "confused", evidence: words }]);
		expect(reward(content as string)).toBe("confused");
	});

	test("an inferred reaction is not also counted as an explicit one", () => {
		const saved: FeedbackEntry = { id: "f1", topic: "tides", signal: "confused", createdAt: 4_500, source: "turn-analysis", evidence: "I'm lost", sessionId: "sea" };
		const turns = computeSessionRewardedTurns({
			sessionId: "sea", title: "Tides", feedback: [saved], quizResults: [], usedFeedbackIds: new Set(),
			messages: [
				{ role: "assistant", content: "A muddled explanation.", timestamp: 2_000 },
				{ role: "user", content: "I'm lost", timestamp: 3_000 },
				{ role: "assistant", content: "A clearer explanation.", timestamp: 4_000 },
			],
		});
		expect(turns[0].signals).toMatchObject({ inferred: { signal: "confused" } });
		expect(turns[1].signals).toEqual({});
	});
});

describe("a remark belongs to the chat it was made in", () => {
	const lost = (timestamp: number) => ({ role: "user", content: "I'm lost", timestamp });
	const check = (storage: KeatingStorage, topic: string, sessionId: string) => storage.recordQuestionCheck({
		topic, question: "What comes next?", answer: "The upbeat", score: 1, grading: "auto", sessionId });

	test("it is filed under that chat's topic, with the time it was said", async () => {
		const storage = new KeatingStorage();
		await check(storage, "Swing timing", "music");
		await check(storage, "Tides", "sea");
		const said = Date.now() + 5;
		await storage.recordLearnerTurnFeedback([lost(said)], { sessionId: "music" });
		expect(await storage.getFeedback()).toMatchObject([{ topic: "Swing timing", signal: "confused", createdAt: said, sessionId: "music", source: "turn-analysis" }]);
	});

	test("answers on a card that names no topic are filed under the chat they were given in", async () => {
		const storage = new KeatingStorage();
		await check(storage, "Swing timing", "music");
		await check(storage, "Tides", "sea");
		await saveAnsweredQuestions(storage, { answers: [{ question: "Why does it swing?", answer: "The offbeat is late", grading: "pending" }] }, "music");
		const saved = (await storage.getQuestionChecks()).find((entry) => entry.question === "Why does it swing?");
		expect(saved).toMatchObject({ topic: "Swing timing", sessionId: "music" });
	});

	test("it waits until the chat has a topic", async () => {
		const storage = new KeatingStorage();
		await check(storage, "Swing timing", "music");
		expect(await storage.recordLearnerTurnFeedback([lost(1_000)], { sessionId: "sea" })).toBe(0);
		expect(await storage.recordLearnerTurnFeedback([lost(1_000)], { sessionId: "sea", title: "Tides" })).toBe(1);
		expect(await storage.getFeedback()).toMatchObject([{ topic: "Tides", topicSource: "session-title" }]);
	});

	test("the same words said again are a new remark; saving or copying the chat is not", async () => {
		const storage = new KeatingStorage();
		const chat = [lost(1_000), lost(2_000)];
		expect(await storage.recordLearnerTurnFeedback(chat, { sessionId: "music", title: "Swing timing" })).toBe(2);
		expect(await storage.recordLearnerTurnFeedback(chat, { sessionId: "music", title: "Swing timing" })).toBe(0);
		expect(await storage.recordLearnerTurnFeedback(chat, { sessionId: "copy of music", title: "Swing timing" })).toBe(0);
		expect(await storage.recordLearnerTurnFeedback([lost(3_000)], { sessionId: "sea", title: "Tides" })).toBe(1);
		expect((await storage.getFeedback()).map((entry) => entry.topic).sort()).toEqual(["Swing timing", "Swing timing", "Tides"]);
	});

	test("a remark saved by an earlier version is not saved again", async () => {
		const storage = new KeatingStorage();
		await storage.importPortableData({ feedback: [{ id: "old", topic: "tides", signal: "confused", createdAt: 9_000, source: "turn-analysis", evidence: "I'm lost" }] });
		expect(await storage.recordLearnerTurnFeedback([lost(1_000)], { sessionId: "sea", title: "Tides" })).toBe(0);
	});
});

describe("what a reaction says about a topic", () => {
	const queue = async (storage: KeatingStorage) => buildComingUpQueue({ decks: [], verifications: [], learnerState: await storage.getLearnerState() }).items.map((item) => item.title);

	test("a disliked reply or a question does not schedule a retrieval check; saying you are confused does", async () => {
		const storage = new KeatingStorage();
		await storage.recordFeedback("Tides", "thumbs-down");
		await storage.recordLearnerTurnFeedback([{ role: "user", content: "How does a sextant work?", timestamp: 1_000 }], { sessionId: "sea", title: "Sextants" });
		expect(await queue(storage)).toEqual([]);
		await storage.recordFeedback("Knots", "confused", { evidence: "I can't follow the bowline" });
		expect(await queue(storage)).toEqual(["Knots"]);
	});

	test("the review timeline uses what the learner answered, under any spelling, and lists nothing else", async () => {
		const storage = new KeatingStorage();
		await storage.recordFeedback("Tides", "thumbs-up");
		await storage.recordQuestionCheck({ topic: "knots", question: "Which knot?", answer: "Bowline", score: 0.2, grading: "auto" });
		await storage.recordFeedback("Knots", "thumbs-up");
		const timeline = (await createKeatingTools(storage)).find((tool) => tool.name === "timeline")!;
		const text = (await timeline.execute("call", {})).content.map((part) => part.type === "text" ? part.text : "").join("");
		expect(text).toContain("**Topics with a record:** 1");
		// A thumbs-up for a reply does not raise the share of right answers.
		expect(text).toMatch(/\*\*Knots\*\*[^\n]*\| 20% \| 1 graded \|/);
	});
});

test("a learner who changes the rating of a reply is taken at their last word", async () => {
	const storage = new KeatingStorage();
	const reply = "assistant-1-2000";
	const rate = async (type: "up" | "down", comment = "") => {
		await storage.recordFeedback("Tides", feedbackSignal({ type })!, messageFeedbackRecord({ type, comment, messageId: reply }, "sea"));
		await Bun.sleep(2);
	};
	await rate("up");
	await storage.recordFeedback("Tides", "thumbs-up", messageFeedbackRecord({ type: "up", messageId: reply }, "another chat"));
	await rate("down", "It skipped a step");

	const feedback = await storage.getFeedback();
	expect(feedback.filter((entry) => entry.sessionId === "sea").map((entry) => entry.signal)).toEqual(["thumbs-down"]);
	expect(feedback).toHaveLength(2);
	expect(computeSessionRewardedTurns({
		sessionId: "sea", title: "Tides", feedback, quizResults: [], usedFeedbackIds: new Set(),
		messages: [{ role: "user", content: "Teach me tides", timestamp: 1_000 }, { role: "assistant", content: "The moon pulls the sea.", timestamp: 2_000 }],
	})[0].signals.explicit?.signal).toBe("thumbs-down");
	const profile = (await storage.getLearnerState()).topicProfiles.find((entry) => entry.topic === "Tides")!;
	expect(profile.evidenceCount).toBe(2);
});
