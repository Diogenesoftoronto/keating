// The whole app with the keyboard alone, in dark colours. On every page the Tab key has to lead to whatever can be used.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { dataFolder, killAll, photograph, running, start, startKeyring, steps, until } from "./support/app.mjs";
import { card, KEY } from "./support/lesson.mjs";
import { reply, startModels } from "./support/model-server.mjs";

const step = steps(test);
const folder = process.env.APP_FOLDER;
const wells = join(process.env.HOME, "wells");
const answer = `A well is dug down to the water in the ground.

\`\`\`python
depth = 12  # metres
\`\`\`

Read [more about wells](https://example.org/wells).

${card("wells-deck", "Flashcards", ["deck", "Wells", "Words of a well", [{ front: "Aquifer", back: "Rock that holds water" }], "resumable"])}`;
let models, keyring, app;

before(async () => {
	mkdirSync(wells);
	writeFileSync(join(wells, "main.py"), "from water import level\n\n\ndef main():\n    print(level())\n\n\nmain()\n");
	writeFileSync(join(wells, "water.py"), "def level():\n    \"\"\"How deep the water stands.\"\"\"\n    return 12\n");
	keyring = await startKeyring({ open: true });
	models = await startModels({ key: KEY, models: [{ id: "claude-sonnet-test", display_name: "Claude Sonnet Test" }], answer: (_, count) => reply(count === 1 ? answer : "It prints how deep the water stands.") });
	app = await start(folder, { env: { ANTHROPIC_BASE_URL: models.address } });
});
after(async () => { killAll(); models?.stop(); await keyring?.stop(); });

const USABLE = ["button", "check box", "radio button", "text", "password text", "slider"];
const named = ({ role, name }) => `${role} "${name}"`;

/** Goes once around with the Tab key. Everything that can be used has to have the keyboard at some time. */
async function around(page) {
	const met = [];
	const isRound = () => met.length > 3 && met.at(-1) === met[1] && met.at(-2) === met[0];
	for (let count = 0; count < 160 && !isRound(); count += 1) {
		const part = await app.move();
		if (part) met.push(named(part));
	}
	assert.ok(isRound(), `The Tab key does not come around on ${page}: ${met.join(", ")}`);
	const usable = (await app.parts()).filter(({ role, states }) => USABLE.includes(role) && states.includes("sensitive"));
	// Of several of which one can be chosen, Tab leads to one, and the arrows lead to the others.
	const missed = usable.filter((part) => !met.includes(named(part)) && !(part.role === "radio button" && met.some((one) => one.startsWith("radio button")))).map(named);
	assert.deepEqual(missed, [], `The Tab key passes over these on ${page}. It met ${met.join(", ")}`);
}

step("a key is given, and the colours are chosen", async () => {
	await app.focus("button", "Give Keating a key");
	await app.press("Return");
	await app.focus("password text", "Your key");
	await app.type(KEY);
	await app.press("Return");
	await app.find("button", "Manage Anthropic, Key works");
	await around("the settings");
	await app.focus("radio button", /^(As the system|Light|Dark)$/);
	for (let count = 0; count < 3 && !(await app.find("radio button", "Dark")).states.includes("checked"); count += 1) await app.press("Right", "space");
	await until("the choice to be kept", () => JSON.parse(readFileSync(join(dataFolder, "blood-app.json"), "utf8")).theme === "dark");
	await photograph("walk-settings-dark");
	await app.press("Escape");
});

step("a question is asked, and everything in the answer can be used", async () => {
	await app.find("button", "Send");
	await app.focus("text", "Your question");
	await app.type("What is a well?");
	await app.press("Return");
	await app.find("heading", "Words of a well");
	await app.find("button", "Send");
	await around("a lesson");
	await photograph("walk-lesson-dark");
});

step("code is opened, looked at from above, marked and asked about", async () => {
	await app.press("ctrl+o");
	await app.find("heading", "Which code would you like to read?");
	await around("the page that asks for a folder");
	await photograph("walk-door-dark");
	await app.focus("text", "Folder");
	await app.type("~/wells");
	await app.press("Return");
	await app.find("button", "Take the tour").catch(() => app.find("button", "Look at the map"));
	// This folder has no commits.
	await app.reads(/^Python · 2 files · 11 lines$/m);
	await around("the page about the code");
	await photograph("walk-overview-dark");
	await app.focus("button", "Look at the map");
	await app.press("Return");
	await app.focus("button", /^main\.py/);
	await around("the map");
	await photograph("walk-map-dark");
	await app.focus("button", /^main\.py/);
	await app.press("Return");
	await app.reads(/This file goes with your question/);
	await app.press("Down", "Down", "Down", "shift+Down", "shift+Down");
	await app.reads(/Lines 4 to 5 go with your question\./);
	await photograph("walk-file-dark");
	await around("a file");
	await app.focus("text", "Your question about the code");
	await app.type("What does this do?");
	await app.press("Return");
	await app.reads(/It prints how deep the water stands\./);
});

step("what is coming up can be reached and left", async () => {
	await app.focus("button", /^Coming up/);
	await app.press("Return");
	await app.find("heading", "Coming up");
	await around("what is coming up");
	await photograph("walk-coming-dark");
	await app.press("Escape");
	await app.find("button", "Send");
});

step("a lesson is deleted, and the app closed", async () => {
	await app.focus("button", "Delete this lesson");
	await app.press("Return");
	await app.reads(/Delete this lesson\?/);
	await photograph("walk-delete-dark");
	await app.focus("button", "Delete");
	await app.press("Return");
	await until("the lesson to go", async () => !(await app.words()).includes("What does this do?"));
	await app.press("ctrl+q");
	assert.equal(await app.end(), 0, app.errors());
	assert.deepEqual(running(folder), []);
});
