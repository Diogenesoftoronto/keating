// One whole lesson: a key, a question, the answer as it arrives, a quiz that is marked and judged, and the same
// lesson after the next start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";
import { filesWith, killAll, photograph, running, start, startKeyring, steps, until } from "./support/app.mjs";
import { reply, startModels } from "./support/model-server.mjs";

const folder = process.env.APP_FOLDER;
const step = steps(test);
const key = "sk-ant-test-0123456789";
const quiz = `Three short questions.

\`\`\`openui id=vaccines-quiz lifecycle=resumable
q = Quiz("quiz", "Vaccines", [
  {"id":"left","type":"choice","question":"What stays in the body?","options":["The vaccine itself","Memory cells","Fever"],"correctAnswer":"Memory cells","explanation":"The vaccine is gone after days."},
  {"id":"safe","type":"true_false","question":"A vaccine makes you ill with the real disease.","correctAnswer":"False"},
  {"id":"why","type":"short_answer","question":"Why is the second contact faster?","correctAnswer":"Memory cells already know the germ."}
], "resumable")
root = LearningSurface([q])
\`\`\``;
let models, keyring, app, release;
const held = new Promise((resolve) => { release = resolve; });

before(async () => {
	keyring = await startKeyring({ open: true });
	models = await startModels({
		key,
		models: [{ id: "claude-opus-test", display_name: "Claude Opus Test", max_tokens: 32_000 }, { id: "claude-sonnet-test", display_name: "Claude Sonnet Test", max_tokens: 32_000 }],
		answer: (body, count) => {
			if (count === 1) return async (write) => {
				const [first, ...rest] = [reply("A **vaccine** shows your body a harmless piece of a germ.\n\nYour B cells learn its shape.")].flat();
				write(first);
				for (const [at, one] of rest.entries()) { write(one); if (at === 4) await held; }
			};
			if (count === 2) return reply(quiz);
			const result = /"resultId":"([^"]+)"/.exec(JSON.stringify(body.messages).replaceAll("\\", ""))?.[1];
			if (count === 3) return reply({ name: "grade_quiz", input: { result_id: result, grades: [{ question_id: "q-why", verdict: "partial", note: "Say **which** cells remember." }] } });
			return reply("Good: memory cells are the point. What would happen without them?");
		},
	});
});
after(async () => { killAll(); models?.stop(); await keyring?.stop(); });
const open = async () => { app = await start(folder, { env: { ANTHROPIC_BASE_URL: models.address } }); };

step("a learner gives a key, and chooses a model that only the provider has named", async () => {
	await open();
	await app.use("button", "Give Keating a key");
	await app.find("heading", "Settings");
	await app.focus("password text", "Your key");
	await app.type("hello");
	await app.press("Return");
	await app.reads(/Keating cannot tell whose key this is/);
	await app.press("ctrl+a");
	await app.type(key);
	await app.use("button", "Keep it");
	await app.find("button", "Manage Anthropic, Key works");
	await app.use("button", "Change who teaches, now Claude Sonnet 4.6");
	await app.focus("text", "Search models");
	await app.type("sonnet test");
	// The test in "latest" is no word that begins that way, so those models come later.
	await until("the better match to come first", async () => (await app.parts()).find((part) => part.role === "radio button")?.name === "Claude Sonnet Test, Anthropic");
	await app.press("Return");
	await app.reads(/^Claude Sonnet Test teaches from now on\.$/m);
	await app.find("button", "Change who teaches, now Claude Sonnet Test");
	await photograph("settings-light");
	assert.match(execFileSync("secret-tool", ["lookup", "application", "help.keating.desktop", "name", "anthropic"], { encoding: "utf8" }), new RegExp(key));
	assert.deepEqual(filesWith(key), []);
	await app.use("button", "Back to the lesson");
});

step("an answer can be read while it arrives", async () => {
	await app.focus("text", "Your question");
	await app.type("How do vaccines work?");
	await app.press("Return");
	await app.reads(/A vaccine shows/);
	await app.find("button", "Stop the answer");
	await photograph("arriving-light");
	release();
	await app.reads(/Your B cells learn its shape\./);
	await app.find("button", "Send");
	await app.find("button", "How do vaccines work?");
	const [first] = models.asked;
	assert.equal(first.model, "claude-sonnet-test");
	assert.match(first.system[0].text, /^You are the latest version of Keating Bot/);
	assert.match(first.messages[0].content[0].text, /^\[Keating time note: sent .*; first message in this conversation\.\]$/);
	assert.equal(first.messages[1].content[0].text, "How do vaccines work?");
	// Nobody has said that this model can think first.
	assert.deepEqual([first.thinking, first.max_tokens], [undefined, 32_000]);
});

step("a quiz is checked question by question, and the tutor judges the open answer", async () => {
	await app.type("Quiz me");
	await app.press("Return");
	await app.use("radio button", "Memory cells");
	await photograph("quiz-light");
	await app.use("button", "Check");
	await app.reads(/^Correct\.$/m);
	await app.reads(/The vaccine is gone after days\./);
	await photograph("quiz-checked-light");
	await app.use("button", "Next");
	await app.use("radio button", "True");
	await app.use("button", "Check");
	await app.find("radio button", "True. Your answer");
	await app.find("radio button", "False. Right answer");
	await app.use("button", "Next");
	await until("the keyboard to be in the answer", async () => (await app.find("text", "Your answer")).states.includes("focused"));
	await app.type("Some cells remember.");
	await app.use("button", "Review");
	await photograph("quiz-review-light");
	await app.use("button", "Submit quiz");
	await app.reads(/^1\.5 of 3$/m);
	await app.reads(/Say which cells remember\./);
	await app.reads(/^1 correct$/m);
	await app.reads(/^1 partly right$/m);
	await app.reads(/^1 not quite$/m);
	await app.reads(/What would happen without them\?/);
	await photograph("quiz-judged-light");
	const [, , { messages }, after] = models.asked;
	const envelope = JSON.parse(/>\n([^]*)\n</.exec(messages.at(-1).content.at(-1).text)[1]);
	assert.deepEqual(envelope.payload.action.pendingGradeQuestionIds, ["q-why"]);
	assert.equal(envelope.payload.action.score, 1);
	assert.ok(envelope.payload.action.timing.totalMs > envelope.payload.action.timing.perQuestionMs["q-why"]);
	const result = after.messages.at(-1).content[0];
	assert.deepEqual([result.type, result.content, result.is_error], ["tool_result", "Recorded 1 open-ended grade(s).", false]);
});

step("closing leaves nothing behind, and the lesson is there again", async () => {
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(running(folder), []);
	await open();
	await app.use("button", "How do vaccines work?");
	await app.reads(/^1\.5 of 3$/m);
	await app.reads(/Say which cells remember\./);
	await app.use("button", "Settings");
	await app.use("radio button", "Dark");
	await until("the dark colours", async () => (await app.find("radio button", "Dark")).states.includes("checked"));
	await photograph("settings-dark");
	await app.use("button", "Back to the lesson");
	await app.reads(/^1\.5 of 3$/m);
	await photograph("quiz-judged-dark");
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await until("nothing to run", () => running(folder).length === 0 && []), []);
});
