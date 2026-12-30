// Questions of every kind: answered with the keyboard alone, against the clock, as an exam, and in passing.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { photograph, steps, until } from "./support/app.mjs";
import { againstContract, card, sentCards, startLesson } from "./support/lesson.mjs";

const step = steps(test);

const kinds = card("kinds", "Quiz", ["quiz", "Tides", [
	{ id: "all", type: "choice", multiSelect: true, question: "What pulls the water?", options: ["Moon", "Sun", "Wind"], correctAnswers: ["Moon", "Sun"], hint: "There are *two* of them.",
		explanation: "The wind makes waves, and no tides.", citations: [{ path: "src/tides.ts", startLine: 12, endLine: 14, repo: "keating/tides" }] },
	{ id: "gap", type: "fill_in", question: "The force falls with the ___ of the ___.", blanks: [{ placeholder: "a power" }, { hint: "Which length" }], correctAnswers: ["cube", "distance"] },
	{ id: "order", type: "ordering", question: "From near to far", items: ["Sun", "Moon", "Stars"], correctAnswers: ["Moon", "Sun", "Stars"] },
	{ id: "pairs", type: "matching", question: "What belongs together?", items: ["Full moon", "Half moon"], options: ["Spring tide", "Neap tide"], correctMatches: ["Spring tide", "Neap tide"], itemLabel: "Moon", choiceLabel: "Tide" },
	{ id: "sort", type: "classification", question: "Natural or made?", items: ["Tide", "Dam"], options: ["Natural", "Made"], correctMatches: ["Natural", "Made"], requireReasons: true },
	{ id: "hours", type: "slider", question: "How many hours lie between two high tides?", min: 0, max: 24, step: 1, correctAnswer: "12" },
	{ id: "why", type: "short_answer", question: "Why are there two bulges?", rubric: "Names the difference of the pull." },
], "resumable"]);
const timed = card("timed", "Quiz", ["quiz", "Against the clock", [
	{ id: "fast", type: "true_false", question: "The Moon is a planet.", correctAnswer: "False", timeLimit: 4 },
	{ id: "slow", type: "choice", question: "How many high tides are there a day?", options: ["One", "Two"], correctAnswer: "Two" },
	{ id: "open", type: "short_answer", question: "What is a neap tide?", rubric: "A small one." },
], "ephemeral"]);
const exam = card("exam", "Exam", ["exam", "All about tides", Array.from({ length: 20 }, (_, at) => ({
	id: `e${at}`, type: "choice", question: `Does the tide turn at ${at + 1} o'clock?`, options: ["Yes", "No"], correctAnswer: at % 2 ? "Yes" : "No", explanation: "It depends on the **harbour**.",
})), "resumable", 14]);
const group = card("group", "Question", [[
	{ question: "Which tide is the highest?", choices: ["Spring tide", "Neap tide"], allowText: true }, { type: "text", question: "Where have you seen one?" },
], "ephemeral", "tides", "There is no wrong answer to the second one."]);
/** One question that is a document of its own. */
const alone = (id, question) => `\`\`\`keating-ui id=${id} lifecycle=ephemeral\n${JSON.stringify({
	schemaVersion: 1, id, revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
	nodes: [{ type: "question", id: "moon", ...question }],
}, null, 1)}\n\`\`\``;
const gap = alone("alone", { prompt: "What turns around the Earth?", kind: "fill_in", blanks: [{ hint: "Which body" }] });
const opinion = alone("opinion", { prompt: "What helped you most?", kind: "choice", choices: [{ id: "pictures", label: "The pictures" }, { id: "sums", label: "The sums" }], allowText: true });
const broken = "```openui id=broken\nq = Quiz(\"quiz\", \"Tides\", [{\"id\":\"x\",\"type\":\"choice\",\"question\":\"Who pulls?\",\"options\":[\"Moon\"],\"correctAnswer\":\"Mars\"}])\nroot = LearningSurface([q])\n```";
let lesson, app, ask;

before(async () => {
	lesson = await startLesson(process.env.APP_FOLDER, [kinds, "All right.", timed, "You ran out of time once.", exam, "That was hard.", group, "I see.", gap, "Yes, the Moon.", opinion, "The harbour it is.", broken, "Here it is again."]);
	({ app, ask } = lesson);
});
after(() => lesson?.stop());
const focused = (role, name) => until(`the keyboard to be in ${role} ${name}`, async () => (await app.find(role, name)).states.includes("focused"));

step("every kind of question, with the keyboard alone", async () => {
	await ask("Test me");
	await app.find("progress bar", "Question 1 of 7");
	await app.focus("check box", "Moon", "shift+Tab");
	await app.type("ac");
	await app.press("Return");
	await app.reads(/^Not quite\.$/m);
	await app.find("check box", "Sun. You missed this");
	await app.find("check box", "Wind. Your answer");
	await app.find("button", "src/tides.ts:12-14");
	await photograph("kinds-checked-light");
	await app.press("space");
	await app.type("b");
	await app.press("Return");
	await app.reads(/^Correct\.$/m);
	await app.press("Return");

	await focused("text", "Blank 1");
	await app.type("cube");
	await app.press("Return");
	await focused("text", "Which length blank");
	await photograph("kinds-gaps-light");
	await app.type("distance");
	await app.press("Return");

	await focused("button", "Move Sun down");
	await app.press("Return");
	await until("the Sun to stand second", async () => !(await app.find("button", "Move Moon up")).states.includes("sensitive"));
	await photograph("kinds-order-light");
	await app.press("Right");

	await app.find("progress bar", "Question 4 of 7");
	await app.focus("radio button", "Full moon: Spring tide");
	await app.press("space");
	await app.focus("radio button", "Half moon: Neap tide");
	await app.press("space", "Return");
	await app.find("radio button", "Half moon: Neap tide. Correct");
	await photograph("kinds-pairs-light");
	await app.press("Return");

	await focused("radio button", "Tide: Natural");
	await app.press("space");
	await app.focus("text", "Reason for Tide");
	await app.type("The Moon makes it.");
	await app.focus("radio button", "Dam: Made");
	await app.press("space");
	await app.focus("text", "Reason for Dam");
	await app.type("People do.");
	await app.press("Return");
	await app.reads(/^Correct\.$/m);
	await photograph("kinds-reasons-light");
	await app.focus("button", "Next");
	await app.press("Return");

	await focused("slider", /How many hours/);
	await app.press(...Array(12).fill("Right"));
	await app.reads(/^12$/m);
	await photograph("kinds-slider-light");
	await app.focus("button", "Next");
	await app.press("Return");

	await focused("text", "Your answer");
	await app.type("The near side is pulled more than the far side.");
	await photograph("kinds-words-light");
	await app.focus("button", "Review");
	await app.press("Return");

	await app.reads(/^Review answers$/m);
	await app.find("button", "Question 3: From near to far. answered");
	await focused("button", "Submit quiz");
	await photograph("kinds-review-light");
	await app.press("Return");
	await app.reads(/^6 of 6$/m);
	await app.reads(/^1 answer still to be graded by your tutor$/m);
	await app.reads(/All right\./);
	await app.use("button", "All answers");
	await app.use("button", /^2\. The force falls with the ___ of the ___\. Correct\./);
	assert.equal((await app.find("text", "Blank 1")).text, "cube");
	await photograph("kinds-result-light");
});

step("a quiz goes on when the time for a question is over", async () => {
	await ask("Against the clock");
	await app.find("progress bar", "Time left for this question");
	await app.focus("radio button", "True", "shift+Tab");
	await app.find("progress bar", "Question 2 of 3");
	await focused("radio button", "One");
	await app.use("button", "Previous question");
	await app.reads(/^Time ran out here\. You can still answer it\.$/m);
	await app.use("radio button", "False");
	await app.use("button", "Check");
	await app.use("button", "Next");
	await app.use("button", "Flag for review");
	await app.reads(/^Flagged for review\.$/m);
	await app.use("radio button", "One");
	await photograph("timed-light");
	await app.press("Return");
	await app.reads(/^Not quite\.$/m);
	await app.press("Return");
	await app.use("button", "Skip");
	await app.find("button", "Question 1: The Moon is a planet. answered, timed out");
	await app.find("button", "Question 2: How many high tides are there a day? answered, flagged");
	await app.find("button", "Question 3: What is a neap tide? skipped");
	await app.use("button", "Submit quiz");
	await app.reads(/^1 of 3$/m);
	await app.reads(/You ran out of time once\./);
	await app.find("button", /^1\. The Moon is a planet\. Correct\. \d+\.\d{3}s, Timed out$/);
	await photograph("timed-result-light");
});

step("an exam ends when its time is over", async () => {
	await ask("Examine me");
	await app.reads(/^20 questions$/m);
	await photograph("exam-start-light");
	await app.use("button", "Start exam");
	await focused("radio button", "Yes");
	await app.type("b");
	await app.press("Return");
	await app.find("progress bar", "Question 2 of 20");
	await app.type("a");
	await app.use("button", "Flag");
	await app.use("button", "Questions");
	await app.find("button", "Question 2, answered, flagged");
	await photograph("exam-light");
	await app.reads(/^Time is up$/m);
	await photograph("exam-over-light");
	await app.use("button", "Submit exam");
	await app.reads(/^2 of 20$/m);
	await app.reads(/^Time limit reached$/m);
	await app.use("button", /^1\. Does the tide turn at 1 o'clock\? Correct\./);
	await app.reads(/It depends on the harbour\./);
	await app.reads(/That was hard\./);
	await photograph("exam-result-light");
});

step("questions in passing", async () => {
	await ask("Something else");
	await app.use("button", "Before you start");
	await app.reads(/There is no wrong answer to the second one\./);
	await app.focus("radio button", "Spring tide", "shift+Tab");
	await app.type("a");
	await photograph("group-light");
	await app.press("Return");
	await focused("text", "Your answer");
	await app.type("In Brittany.");
	await app.use("button", "Finish check");
	await app.reads(/^Check complete$/m);
	await app.reads(/^2 questions answered about tides\.$/m);
	await app.reads(/I see\./);
	await ask("One more");
	await app.focus("text", "Which body blank", "shift+Tab");
	await app.type("The Moon");
	await app.press("Return");
	await app.reads(/^Answer saved\.$/m);
	await app.reads(/Yes, the Moon\./);
	assert.equal((await app.find("text", "Which body blank")).text, "The Moon");
	await photograph("alone-light");
	await ask("What else?");
	await app.focus("text", "Your own answer", "shift+Tab");
	await app.type("My walks to the harbour.");
	await app.use("button", "Send answer");
	await app.reads(/The harbour it is\./);
	assert.equal((await app.find("text", "Your own answer")).text, "My walks to the harbour.");
	await photograph("opinion-light");
});

step("a part that cannot be read is asked for again, and every message is one that all Keating apps understand", async () => {
	await ask("And now?");
	await app.use("button", "Ask for this part again");
	await app.reads(/^You asked for this part again\.$/m);
	await app.reads(/Here it is again\./);
	const sent = sentCards(lesson.asked);
	assert.deepEqual(sent.map((message) => message.payload.type), ["complete-quiz", "complete-quiz", "complete-quiz", "submit-question-group", "submit-answer", "submit-answer", "regenerate-interaction"]);
	assert.deepEqual(againstContract(sent.slice(0, 6)), []);
	const [first, second, third, , fifth, sixth, seventh] = sent.map((message) => message.payload);
	assert.equal(first.action.score, 6);
	assert.deepEqual(second.action.timedOutQuestionIds, ["part-fast"]);
	// The learner came back to it after the four seconds.
	assert.ok(second.action.timing.perQuestionMs["part-fast"] > 4000);
	assert.deepEqual([second.action.skippedQuestionIds, second.action.flaggedQuestionIds], [["part-open"], ["part-slow"]]);
	assert.deepEqual([third.action.examTimedOut, third.action.answers.length, third.action.timing.totalMs], [true, 2, 14_000]);
	assert.deepEqual([fifth.action.answer, sixth.action.answer], [["The Moon"], "My walks to the harbour."]);
	assert.match(seventh.params.reason, /does not match a choice/);
	assert.equal(await app.close(), 0, app.errors());
});
