// Flashcards: made in a lesson, rated there, and brought back when they are due.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { photograph, steps, until } from "./support/app.mjs";
import { againstContract, card, sentCards, startLesson } from "./support/lesson.mjs";
import { withStore } from "./support/store.mjs";

const step = steps(test);
const HOUR = 3_600_000, DAY = 24 * HOUR;

const tides = card("tides", "Flashcards", ["cards", "Tides", "Words about tides", [
	{ id: "spring", front: "What is a **spring tide**?", back: "The highest tide, when Sun and Moon pull along one line." },
	{ id: "neap", front: "When is there a neap tide?", back: "- at half moon\n- twice a month" },
	{ id: "law", front: "What does this say?\n\n$$\n\\Delta F \\propto \\frac{1}{r^3}\n$$", back: "The pull that makes tides falls with the *cube* of the distance." },
]]);
let lesson, app, ask;

before(async () => {
	lesson = await startLesson(process.env.APP_FOLDER, [tides, "They will come back.", "What makes a prior weak?"]);
	({ app, ask } = lesson);
});
after(() => lesson?.stop());
const focused = (role, name) => until(`the keyboard to be in ${role} ${name}`, async () => (await app.find(role, name)).states.includes("focused"));
const face = (words) => focused("button", `${words} Reveal the answer`);

step("a deck in a lesson is turned over and rated with the keyboard alone", async () => {
	await ask("Make flashcards");
	await app.find("progress bar", "Card 1 of 3");
	await app.focus("button", "What is a spring tide? Reveal the answer", "shift+Tab");
	await photograph("deck-front-light");
	// A number says nothing while the answer is hidden.
	await app.press("1", "space");
	await app.reads(/^The highest tide, when Sun and Moon pull along one line\.$/m);
	await focused("button", /^Good: Recalled\. The card comes back after 1d$/);
	await photograph("deck-back-light");
	await app.press("1");
	await app.reads("Marked for more practice. Keep going.");
	await face("When is there a neap tide?");
	await app.press("Return");
	await app.reads(/^twice a month$/m);
	await app.press("space");
	await app.reads("Got it. On to the next.");
	await face("What does this say? ΔF ∝ 1/r³.");
	await photograph("deck-sum-light");
	await app.press("space");
	await app.reads(/cube of the distance/);
	await photograph("deck-sum-back-light");
	await app.press("4");
	await app.reads("They will come back.");
	await app.reads("Session complete. 3 cards reviewed.");
	await app.reads("Completed 3 flashcards on Tides with 1 difficult recall");
	await photograph("deck-done-light");
	const [sent] = sentCards(lesson.asked);
	assert.deepEqual(sent.payload.action.ratings.map((one) => [one.cardId, one.rating, one.appliedIntervalDays, one.easeAfter]), [["spring", 0, 0, 2.3], ["neap", 2, 1, 2.5], ["law", 3, 1, 2.65]]);
	assert.deepEqual(sent.payload.action.summary, { reviewed: 3, lapses: 1 });
	assert.deepEqual(againstContract(sentCards(lesson.asked)), []);
});

step("the page of what is coming up says when the cards of the lesson come back", async () => {
	await app.use("button", "See what is coming up");
	await app.reads("Review runway is clear");
	await app.reads(/^The next card comes back in (10|9) minutes\.$/m);
	assert.ok(!(await app.find("button", "Start due review")).states.includes("sensitive"));
	await app.use("button", "Look at the cards: Words about tides");
	await app.reads(/^What is a spring tide\?$/m);
	await photograph("review-cards-light");
	await focused("button", "Back to what is coming up");
	await app.press("Escape");
	await app.reads("Review runway is clear");
	await app.press("Escape");
	await app.find("text", "Your question");
	assert.equal(await app.close(), 0, app.errors());
});

const flashcard = (id, front, back, due, more = {}) => ({
	id, front, back, createdAt: 1, updatedAt: 1, ...more.card,
	srs: { ease: 2.5, intervalDays: 6, reps: 2, lapses: 0, dueAt: due, lastReviewedAt: due - 6 * DAY, lastRating: 2, ...more.srs },
});
const deck = (id, topic, cards, more = {}) => ({ id, topic, slug: id, title: topic, cards, createdAt: 1, updatedAt: 1, ...more });

step("what is due stands in lanes, and a review goes through it with the keyboard alone", async () => {
	const now = Date.now();
	await withStore(process.env.APP_FOLDER, async (store) => {
		const decks = await store.all("keating-db/decks");
		assert.deepEqual(decks.map((one) => [one.topic, one.cards.map((each) => each.srs.reps)]), [["Tides", [0, 1, 1]]]);
		assert.equal((await store.all("keating-db/card-reviews")).length, 3);
		await store.put("keating-db/decks", [
			deck("bayes", "Bayes' rule", [
				flashcard("prior", "What is a prior?", "What you believed **before** the evidence.", now - 3 * DAY, { srs: { lapses: 1 } }),
				flashcard("odds", "What does this say?\n\n$$\nP(A \\mid B) = \\frac{P(B \\mid A)\\,P(A)}{P(B)}\n$$", "How evidence changes a belief.", now - 2 * HOUR),
				flashcard("later", "What is a likelihood?", "How well a claim explains the evidence.", now + 4 * DAY),
			], { description: "Beliefs and evidence", extra: "Another app knows this." }),
			// A card that came from Anki is plain text.
			deck("birds", "Birds of the coast", [flashcard("tern", "Sterna *paradisaea*", "Arctic tern", now - HOUR, { card: { anki: { noteGuid: "x1" } } })]),
			deck("rivers", "Rivers", [flashcard("mouth", "What is an estuary?", "Where a river meets the sea.", now + 2 * DAY)]),
		]);
		await store.put("keating-db/verifications", [{ id: "check", topic: "Moon phases", checklist: "1. Why do we always see the same side?\n2. What lights the dark side?", createdAt: now - 9 * DAY, completed: false }]);
	});
	app = await lesson.again();
	await app.use("button", "Coming up, 3 cards due");
	await app.reads("3 cards are ready");
	await app.reads("1 overdue by more than a day");
	await app.reads(/^4 decks · 1 open check$/m);
	await focused("button", "Start due review");
	await photograph("coming-up-light");
	await app.press("Return");
	await face("What is a prior?");
	await app.reads("Deck 1 of 2");
	await photograph("review-front-light");
	await app.press("Return");
	await focused("button", /^Good: Recalled\. The card comes back after 15d$/);
	await app.reads(/^Reps 2 · Ease 2\.50 · Lapses 1 · Last seen 9 days ago$/m);
	await photograph("review-back-light");
	await app.press("1");
	await face("What does this say? P(A | B) = (P(B | A) P(A))/(P(B)).");
	await photograph("review-sum-light");
	await app.press("Return", "3");
	// The card that was missed comes once more, before the next deck.
	await app.reads("Try it again");
	await face("What is a prior?");
	await app.press("Return", "3");
	await face("Sterna *paradisaea*.");
	await app.reads("Deck 2 of 2");
	await app.press("Return", "4");
	await app.reads("Round complete");
	await app.reads(/^3 cards reviewed · 1 missed the first time$/m);
	await app.reads("The first card comes back tomorrow.");
	await focused("button", "Done");
	await photograph("review-end-light");
	// A rating that was a slip is taken back.
	await app.press("z");
	await focused("button", /^Good: Recalled/);
	await app.press("2");
	await app.reads("Round complete");
	await app.press("Return");
	await app.reads("Review complete.");
	await app.reads("Review runway is clear");
});

step("the learner moves a deck to another lane, and is done with a check", async () => {
	await app.use("button", "Priority: Maintain");
	await app.find("radio button", "Low priority");
	await photograph("coming-up-lanes-light");
	const [first] = (await app.parts()).filter((part) => part.role === "button" && part.name.startsWith("Look at the cards: ")).map((part) => part.name.slice(19));
	await app.use("radio button", "Focus");
	await app.reads(`${first} is now focus. Review dates were not changed.`);
	await focused("button", "Priority: Focus");
	await app.use("button", "The questions");
	await app.reads("What lights the dark side?");
	await app.use("button", "Mark checklist complete: Moon phases check");
	await app.reads("Moon phases check marked complete.");
	await app.reads(/^4 decks · 0 open checks$/m);
	await app.use("button", "Settings");
	await app.use("radio button", "Dark");
	await app.use("button", "Coming up");
	await photograph("coming-up-dark");
	assert.equal(await app.close(), 0, app.errors());
	const kept = await withStore(process.env.APP_FOLDER, async (store) => ({
		decks: await store.all("keating-db/decks"), reviews: await store.all("keating-db/card-reviews"), checks: await store.all("keating-db/verifications"), learner: await store.all("keating-db/learner-state"),
	}));
	const bayes = kept.decks.find((one) => one.id === "bayes");
	assert.equal(bayes.extra, "Another app knows this.");
	assert.deepEqual(bayes.cards.map((one) => [one.id, one.srs.reps, one.srs.lapses, one.srs.intervalDays]), [["prior", 1, 2, 1], ["odds", 3, 0, 15], ["later", 2, 0, 6]]);
	const tern = kept.decks.find((one) => one.id === "birds").cards[0];
	assert.deepEqual([tern.srs.lastRating, tern.srs.intervalDays, tern.anki.noteGuid], [1, 11, "x1"]);
	const reviews = kept.reviews.filter((one) => ["bayes", "birds"].includes(one.deckId));
	assert.deepEqual(reviews.map((one) => [one.cardId, one.rating]).sort(), [["odds", 2], ["prior", 0], ["prior", 2], ["tern", 1]]);
	assert.equal(kept.checks[0].completed, true);
	assert.deepEqual(kept.learner[0].studyPriorities.map((one) => [one.targetType, one.priority]), [["deck", "focus"]]);
});
