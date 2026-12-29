import { beforeEach, describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { buildComingUpQueue } from "../keating/coming-up";
import { loadComingUpReadiness } from "../keating/judgement/coming-up-readiness";
import { buildLearnerProfileCoverageGaps } from "../keating/session-start-hooks";
import { initialSrsState } from "../keating/srs";
import { KeatingStorage } from "../keating/storage";

let storage: KeatingStorage;

beforeEach(() => {
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
	storage = new KeatingStorage();
});

function dueDeck(topic: string, id: string) {
	const now = Date.now();
	return storage.saveDeck({
		id, topic, slug: id, title: `${topic} flashcards`,
		cards: [{ id: `${id}-1`, front: `What is ${topic}?`, back: "An answer.", srs: { ...initialSrsState(now), dueAt: now - 1 }, createdAt: now, updatedAt: now }],
	});
}

async function comingUp() {
	return buildComingUpQueue({ decks: await storage.getDecks(), verifications: [], learnerState: await storage.getLearnerState() });
}

/** A quiz saves its topic as a slug, a deck as a title, and feedback in the tutor's own words. */
async function studyBayesThreeWays() {
	await storage.saveQuizResult(1, 1, 4, "bayes-rule");
	const deck = await dueDeck("Bayes' Rule", "deck");
	await Bun.sleep(2);
	await storage.reviewDeckCard(deck, deck.cards[0]!, 0);
	await Bun.sleep(2);
	await storage.recordFeedback("bayes' rule", "confused", { evidence: "Lost at the priors." });
}

describe("one topic in the learner record", () => {
	test("a quiz, a card review and a reaction make one row of the profile", async () => {
		await studyBayesThreeWays();
		const state = await storage.getLearnerState();
		expect(state.topicProfiles.map(({ topic, evidenceCount }) => [topic, evidenceCount])).toEqual([["Bayes' Rule", 3]]);
		expect(state.topicsExplored).toEqual(["Bayes' Rule"]);
		expect(state.weaknesses).toEqual(["Bayes' Rule"]);
	});

	test("Coming Up offers the topic once, with what the learner found hard", async () => {
		await studyBayesThreeWays();
		const { items } = await comingUp();
		expect(items.map(({ id, weakConcepts }) => [id, weakConcepts])).toEqual([["deck:deck", ["Lost at the priors."]]]);
	});

	test("the tutor is not told to collect evidence it already has", async () => {
		await studyBayesThreeWays();
		const gaps = buildLearnerProfileCoverageGaps({
			learnerState: await storage.getLearnerState(), goals: [], quizResults: await storage.getQuizResults(),
			questionChecks: [], cardReviews: await storage.getCardReviews(), decks: await storage.getDecks(),
		});
		expect(gaps.topicsWithoutPerformanceEvidence).toEqual([]);
		expect(gaps.topicsWithoutRetentionEvidence).toEqual([]);
	});

	test("a priority stays with its topic when the topic is written differently", async () => {
		await storage.saveQuizResult(0, 0, 4, "bayes-rule");
		await storage.setStudyPriority({ targetType: "topic", targetId: "bayes-rule", priority: "low" });
		await Bun.sleep(2);
		await storage.recordFeedback("Bayes' Rule", "confused");
		expect((await comingUp()).items).toMatchObject([{ title: "Bayes' Rule", priority: "low", prioritySource: "learner" }]);

		await storage.setStudyPriority({ targetType: "topic", targetId: "Bayes' Rule", priority: "focus" });
		expect((await storage.getLearnerState()).studyPriorities).toMatchObject([{ targetId: "Bayes' Rule", priority: "focus" }]);
	});

	test("topics that only share a script stay apart", async () => {
		await dueDeck("微积分", "calculus");
		await storage.recordQuestionCheck({ topic: "物理学", question: "什么是力?", answer: "质量乘以加速度", grading: "auto", score: 1 });

		const { candidates } = await loadComingUpReadiness(storage);
		expect(candidates).toMatchObject([{ title: "微积分 flashcards", covered: false, work: [] }]);
	});
});
