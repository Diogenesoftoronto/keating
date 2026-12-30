/** Two tabs, or two tools of one turn, can save at the same moment. Neither may undo the other. */
import { beforeEach, expect, test } from "bun:test";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { buildGoal } from "../keating/goals";
import { initialSrsState } from "../keating/srs";
import { KeatingStorage } from "../keating/storage";

beforeEach(() => { Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() }); });

const belief = (value: string) => ({ category: "interest" as const, value, source: "explicit" as const, evidence: `I like ${value}.` });
/** What the learner wrote in the chat a note is made in. */
const chat = [{ role: "user", content: "I like baking. I like cycling. I like chess. How hot does an oven get?", timestamp: 7 }];
const priority = { targetId: "ratios", targetType: "topic" as const, priority: "focus" as const };
const review = { deckId: "deck", cardId: "card", topic: "ratios", slug: "ratios", rating: 2 as const, appliedIntervalDays: 1, easeAfter: 2.5 };

for (const tabs of ["one tab", "two tabs"] as const) {
	test(`${tabs}: evidence, beliefs, priorities and visits saved together all stay`, async () => {
		const a = new KeatingStorage();
		const b = tabs === "two tabs" ? new KeatingStorage() : a;
		await Promise.all([a.getLearnerState(), b.getLearnerState()]);
		await Promise.all([
			a.recordCardReview(review),
			b.setStudyPriority(priority),
			a.rememberLearnerProfileBelief(belief("baking"), chat),
			b.recordQuestionCheck({ topic: "levers", question: "Why?", answer: "Because", score: 1, grading: "auto" }),
			b.rememberLearnerProfileBelief(belief("cycling"), chat),
			a.recordFeedback("tides", "thumbs-up"),
			b.recordSessionStart(),
		]);
		const state = await new KeatingStorage().getLearnerState();
		expect(state.profileBeliefs.map(({ value }) => value).sort()).toEqual(["baking", "cycling"]);
		expect(state.studyPriorities).toMatchObject([priority]);
		expect(state.sessions).toHaveLength(1);
		expect(state.feedbackHistory.map(({ topic }) => topic)).toEqual(["tides"]);
		expect(state.topicProfiles.map(({ topic }) => topic).sort()).toEqual(["levers", "ratios", "tides"]);
	});
}

const DAY = 86_400_000;
const card = (id: string) => ({ id, front: id, back: id, srs: initialSrsState(0), createdAt: 0, updatedAt: 0 });
const deckOf = (...cards: ReturnType<typeof card>[]) => ({ topic: "ratios", slug: "ratios", title: "Ratios", cards }) as Parameters<KeatingStorage["saveDeck"]>[0];

test("cards of one deck reviewed in two tabs both keep their new schedule", async () => {
	const a = new KeatingStorage();
	const b = new KeatingStorage();
	const deck = await a.saveDeck(deckOf(card("one"), card("two")));
	await Promise.all([a.reviewDeckCard(deck, deck.cards[0]!, 2, DAY), b.reviewDeckCard(deck, deck.cards[1]!, 2, DAY)]);
	expect((await a.getDeck(deck.id))!.cards.map(({ srs }) => srs.reps)).toEqual([1, 1]);
	expect(await a.getCardReviews()).toHaveLength(2);
});

test("a card reviewed from the copy an old chat shows goes on from its saved schedule", async () => {
	const storage = new KeatingStorage();
	const shown = structuredClone(await storage.saveDeck(deckOf(card("one"))));
	let at = DAY;
	for (const days of [1, 6, 15]) {
		expect((await storage.reviewDeckCard(shown, shown.cards[0]!, 2, at)).appliedIntervalDays).toBe(days);
		at += days * DAY;
	}
	expect((await storage.getDeck(shown.id))!.cards[0]!.srs).toMatchObject({ reps: 3, intervalDays: 15, dueAt: at });
	expect((await storage.getCardReviews()).map(({ previousIntervalDays, repetitionsAfter }) => [previousIntervalDays, repetitionsAfter]).sort()).toEqual([[0, 1], [1, 2], [6, 3]]);
});

test("a deck nobody saved can still be reviewed", async () => {
	const storage = new KeatingStorage();
	const outcome = await storage.reviewDeckCard({ id: "gone", topic: "ratios", slug: "ratios" }, card("one"), 0, DAY);
	expect(outcome).toMatchObject({ isLapse: true, appliedIntervalDays: 0 });
	expect(await storage.getCardReviews()).toMatchObject([{ deckId: "gone", cardId: "one", isLapse: true }]);
	expect(await storage.getDecks()).toEqual([]);
});

test("steps of one goal finished in two places both stay finished", async () => {
	const a = new KeatingStorage();
	const b = new KeatingStorage();
	const goal = await a.saveGoal(buildGoal({ title: "Bake bread", steps: [{ title: "Weigh flour" }, { title: "Shape a loaf" }] }));
	const [first, second] = goal.steps;
	await Promise.all([a.setGoalStep(goal, first!.id, "done"), b.setGoalStep(goal, second!.id, "done")]);
	expect((await a.getGoal(goal.id))!).toMatchObject({ status: "completed", steps: [{ status: "done" }, { status: "done" }] });
});

test("a step ticked on the card an old chat shows keeps the steps finished since", async () => {
	const storage = new KeatingStorage();
	const shown = await storage.saveGoal(buildGoal({ title: "Bake bread", steps: [{ title: "Weigh flour" }, { title: "Shape a loaf" }, { title: "Bake it" }] }));
	await storage.setGoalStep(shown, shown.steps[0]!.id, "done");
	const saved = await storage.setGoalStep(shown, shown.steps[1]!.id, "in_progress");
	expect(saved.steps.map(({ status }) => status)).toEqual(["done", "in_progress", "not_started"]);
	expect(await storage.getGoal(shown.id)).toEqual(saved);
});

test("the learner's own words stay the evidence when the tutor observes the same thing", async () => {
	const storage = new KeatingStorage();
	await storage.rememberLearnerProfileBelief(belief("baking"), chat);
	const again = await storage.rememberLearnerProfileBelief({ category: "interest", value: "Baking", source: "observed", evidence: "How hot does an oven get?" }, chat);
	expect(again).toMatchObject({ source: "explicit", confidence: 1, evidence: "I like baking." });
	expect((await storage.getLearnerState()).profileBeliefs).toEqual([again]);
});

test("importing a file adds to what this browser knows about the learner", async () => {
	const other = new KeatingStorage();
	other.setCurrentSessionId("chat");
	await other.rememberLearnerProfileBelief(belief("cycling"), chat);
	await other.rememberLearnerProfileBelief({ ...belief("baking"), source: "observed", evidence: "How hot does an oven get?" }, chat);
	await other.recordSessionStart();
	await other.recordSessionEnd();
	const file = structuredClone(await other.exportPortableData());

	(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
	const here = new KeatingStorage();
	here.setCurrentSessionId("chat");
	await here.rememberLearnerProfileBelief(belief("baking"), chat);
	await here.rememberLearnerProfileBelief(belief("chess"), chat);
	await Bun.sleep(2);
	for (let visit = 0; visit < 2; visit += 1) {
		await here.recordSessionStart();
		await here.recordSessionEnd();
		await Bun.sleep(2);
	}
	const before = await here.getLearnerState();
	await here.importPortableData(file);
	const state = await here.getLearnerState();
	expect(state.profileBeliefs.map(({ value, evidence }) => [value, evidence])).toEqual([["baking", "I like baking."], ["chess", "I like chess."], ["cycling", "I like cycling."]]);
	expect(state.sessions).toHaveLength(3);
	expect(state.sessionsCount).toBe(3);
	expect(state.lastSessionAt).toBe(before.lastSessionAt!);

	await here.importPortableData(file);
	expect(await here.getLearnerState()).toEqual(state);
});

test("a save the browser takes back is not reported as saved", async () => {
	const storage = new KeatingStorage();
	const goal = await storage.saveGoal(buildGoal({ title: "Learn tides", steps: [{ title: "Read" }] }));
	const { put, delete: remove } = IDBObjectStore.prototype;
	// A full disk fails the commit, after the write itself has gone through.
	const takenBack = <T extends (...args: never[]) => IDBRequest>(write: T) => function (this: IDBObjectStore, ...args: Parameters<T>) {
		const request = write.apply(this, args);
		request.addEventListener("success", () => this.transaction.abort());
		return request;
	};
	Object.assign(IDBObjectStore.prototype, { put: takenBack(put), delete: takenBack(remove) });
	try {
		await expect(storage.recordFeedback("tides", "thumbs-up")).rejects.toThrow();
		await expect(storage.recordQuestionCheck({ topic: "tides", question: "Why?", answer: "The moon", score: 1, grading: "auto" })).rejects.toThrow();
		await expect(storage.saveDeck(deckOf(card("one")))).rejects.toThrow();
		await expect(storage.deleteGoal(goal.id)).rejects.toThrow();
	} finally {
		Object.assign(IDBObjectStore.prototype, { put, delete: remove });
	}
	expect(await storage.getFeedback()).toEqual([]);
	expect(await storage.getGoals()).toHaveLength(1);
});
