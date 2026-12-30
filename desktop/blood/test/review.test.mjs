// Flashcards: made in a lesson, rated there, and brought back when they are due.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { photograph, steps, until } from "./support/app.mjs";
import { againstContract, card, sentCards, startLesson } from "./support/lesson.mjs";

const step = steps(test);

const tides = card("tides", "Flashcards", ["cards", "Tides", "Words about tides", [
	{ id: "spring", front: "What is a **spring tide**?", back: "The highest tide, when Sun and Moon pull along one line." },
	{ id: "neap", front: "When is there a neap tide?", back: "- at half moon\n- twice a month" },
	{ id: "law", front: "What does this say?\n\n$$\n\\Delta F \\propto \\frac{1}{r^3}\n$$", back: "The pull that makes tides falls with the *cube* of the distance." },
]]);
let lesson, app, ask;

before(async () => {
	lesson = await startLesson(process.env.APP_FOLDER, [tides, "They will come back."]);
	({ app, ask } = lesson);
});
after(() => lesson?.stop());
const focused = (role, name) => until(`the keyboard to be in ${role} ${name}`, async () => (await app.find(role, name)).states.includes("focused"));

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
	await focused("button", "When is there a neap tide? Reveal the answer");
	await app.press("Return");
	await app.reads(/^twice a month$/m);
	await app.press("space");
	await app.reads("Got it. On to the next.");
	await focused("button", "What does this say? ΔF ∝ 1/r³. Reveal the answer");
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
