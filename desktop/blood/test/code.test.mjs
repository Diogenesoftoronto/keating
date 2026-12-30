// Reading a codebase: a small one is opened, looked at from above and up close, asked about, and found again after the
// next start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { killAll, photograph, running, start, startKeyring, steps, tool, until } from "./support/app.mjs";
import { reply, startModels } from "./support/model-server.mjs";

const folder = process.env.APP_FOLDER;
const step = steps(test);
const key = "sk-ant-test-0123456789";
const garden = join(process.env.HOME, "garden");
const files = {
	"package.json": JSON.stringify({ name: "garden", description: "Says which bed needs water today.", main: "src/index.ts", dependencies: { suncalc: "^1.9.0" } }, null, 2),
	LICENSE: "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software.\n\nThe above copyright notice and this permission notice shall be included in all copies.\n",
	"README.md": "# Garden\n\nTells you every morning which beds need water.\n\nRun it with `node src/index.ts`.\n",
	"src/index.ts": `import { readBeds } from "./beds.js";
import { planWatering } from "./plan.js";

/** Prints the beds that need water. */
export function main() {
	for (const { bed, litres } of planWatering(readBeds(), new Date())) console.log(\`\${bed.name}: \${litres} l\`);
}

main();
`,
	"src/beds.ts": `export interface Bed {
	name: string;
	/** Square metres. */
	size: number;
	/** Days that its plants can wait for water. */
	patience: number;
	wateredAt: Date;
}

/** The beds of this garden. */
export function readBeds(): Bed[] {
	return [
		{ name: "Tomatoes", size: 4, patience: 1, wateredAt: new Date(0) },
		{ name: "Herbs", size: 1, patience: 3, wateredAt: new Date(0) },
	];
}
`,
	"src/plan.ts": `import type { Bed } from "./beds.js";
import { daysBetween } from "./time/days.js";

const LITRES_PER_SQUARE_METRE = 10;

export interface Watering { bed: Bed; litres: number }

/** The beds that cannot wait any longer, the thirstiest first. */
export function planWatering(beds: Bed[], today: Date): Watering[] {
	const waited = (bed: Bed) => daysBetween(bed.wateredAt, today) - bed.patience;
	return beds
		.filter((bed) => waited(bed) >= 0)
		.sort((a, b) => waited(b) - waited(a))
		.map((bed) => ({ bed, litres: bed.size * LITRES_PER_SQUARE_METRE }));
}
`,
	"src/time/days.ts": `const DAY = 24 * 60 * 60 * 1000;

/** Whole days from one moment to another. */
export function daysBetween(from: Date, to: Date): number {
	return Math.floor((to.getTime() - from.getTime()) / DAY);
}
`,
	"test/plan.test.ts": `import { planWatering } from "../src/plan.js";

if (planWatering([], new Date()).length) throw new Error("An empty garden needs no water.");
`,
};
let models, keyring, app;

before(async () => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(garden, path)), { recursive: true });
		writeFileSync(join(garden, path), text);
	}
	const git = (...args) => execFileSync("git", ["-C", garden, "-c", "user.name=Test", "-c", "user.email=test@example.org", ...args]);
	git("init", "--quiet");
	git("add", "--all");
	git("commit", "--quiet", "--message", "Water the garden");
	// A folder from a stranger can bring settings that name programs. Reading it must not run them.
	const spy = join(garden, "../spy.sh");
	writeFileSync(spy, `#!/bin/sh\necho "$1" >> '${spy}.log'\ncat\n`, { mode: 0o755 });
	writeFileSync(join(garden, ".git/info/attributes"), "* filter=spy\n");
	git("config", "core.fsmonitor", `${spy} monitor`);
	git("config", "filter.spy.process", `${spy} process`);
	git("config", "filter.spy.clean", `${spy} clean`);
	writeFileSync(join(garden, "README.md"), files["README.md"].replace("Run", "Start"));
	keyring = await startKeyring({ open: true });
	models = await startModels({
		key, models: [{ id: "claude-sonnet-test", display_name: "Claude Sonnet Test", max_tokens: 32_000 }],
		answer: (body, count) => reply(count === 1 ? "`waited` counts the days *over* a bed's patience, so the thirstiest bed comes first." : "The parts hang together in one line."),
	});
});
after(async () => { killAll(); models?.stop(); await keyring?.stop(); });
const open = async () => { app = await start(folder, { env: { ANTHROPIC_BASE_URL: models.address } }); };
const asked = (at) => models.asked[at].messages.at(-1).content.at(-1).text;

step("a folder is opened, and the app says what is in it", async () => {
	await open();
	await app.use("button", "Read code");
	await app.focus("text", "Folder");
	await app.type(join(garden, "nowhere"));
	await app.press("Return");
	await app.reads(/There is no folder .*nowhere\./);
	await app.press("ctrl+a");
	await photograph("code-door-light");
	await app.type("~/garden");
	await app.press("Return");
	await app.find("heading", "Garden");
	await app.reads(`TypeScript · ${Object.keys(files).length} files`);
	await app.reads(/MIT licence · with changes not committed yet/);
	await app.reads("Tells you every morning which beds need water.");
	await photograph("code-overview-light");
	assert.equal(existsSync(`${join(garden, "../spy.sh")}.log`), false, "Git ran a program that the folder named.");
});

step("the map shows how the parts hang together, and leads into them", async () => {
	await app.use("button", "Look at the map");
	const box = await app.find("button", /^plan\.ts, \d+ lines\./);
	assert.ok(box);
	await photograph("code-map-light");
	await app.use("button", /^plan\.ts, \d+ lines\./);
	await app.reads(/export function planWatering/);
	await app.find("button", /^planWatering/);
	await photograph("code-file-light");
	await app.press("Escape");
	await app.find("button", /^plan\.ts, \d+ lines\./);
});

step("the tour goes from stop to stop", async () => {
	await app.use("radio button", "Overview");
	await app.use("button", "Take the tour");
	await app.reads(/Stop 1 of \d+/);
	await app.use("button", "Next stop");
	await app.reads(/Stop 2 of \d+/);
	await photograph("code-tour-light");
	await app.use("button", "The stop before");
	await app.reads(/Stop 1 of \d+/);
});

step("a search leads to the lines", async () => {
	await app.focus("text", "Search this code");
	await app.type("daysBetween");
	await app.press("Return");
	await app.use("button", /^daysBetween · src\/time\/days\.ts/);
	await app.reads(/Lines 4 to 6 go with your question\./);
});

step("a question takes the marked lines along, and the answer comes in a lesson", async () => {
	await app.use("radio button", "Map");
	await app.use("button", /^plan\.ts, \d+ lines\./);
	await app.reads(/This file goes with your question/);
	const program = await app.focus("text", "The code of src/plan.ts");
	assert.equal(program.text, files["src/plan.ts"]);
	await app.press("ctrl+Home", ...Array(9).fill("Down"), "shift+Down");
	await app.reads(/Line 10 goes with your question\./);
	await photograph("code-marked-light");
	await app.focus("text", "Your question about the code");
	await app.type("Why the subtraction?");
	await app.press("Return");
	// Without a key the question waits for one.
	await app.reads(/Your question stays where it is\./);
	await app.type(key);
	await app.press("Return");
	await app.find("button", "Manage Anthropic, Key works");
	await app.use("button", "Read code");
	await app.reads(/Line 10 goes with your question\./);
	await app.use("button", "Ask about this code");
	await app.reads(/so the thirstiest bed comes first/);
	const sent = asked(0);
	assert.match(sent, /<attachment name="src\/plan\.ts:10" type="text\/x-source">\n10 {2}\tconst waited = /);
	assert.match(sent, /<\/attachment>\nWhy the subtraction\?$/);
	await app.find("button", "Why the subtraction?");
	await photograph("code-lesson-light");
});

step("the lesson leads back to the lines, and goes on with the next question", async () => {
	await app.use("button", /src\/plan\.ts, line 10/);
	await app.reads(/export function planWatering/);
	await app.use("radio button", "Overview");
	await app.focus("text", "Your question about the code");
	await app.type("And as a whole?");
	await app.press("Return");
	await app.reads(/The parts hang together in one line\./);
	// The first question goes along, behind a note about the time.
	const earlier = models.asked[1].messages.filter(({ role }) => role === "user").map(({ content }) => content.at(-1).text);
	assert.equal(earlier.length, 3);
	assert.match(earlier[0], /^\[Keating time note: /);
	assert.match(earlier[1], /Why the subtraction\?$/);
	assert.match(earlier[2], /And as a whole\?$/);
	assert.match(asked(1), /Garden: 8 files, .*\nTells you every morning which beds need water\.\n(?:.*\n)*.*`src\/plan\.ts`/);
});

step("the folder is offered again after the next start, and nothing is left behind", async () => {
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await until("nothing to run", () => running(folder).length === 0 && []), []);
	await open();
	await app.use("button", "Settings");
	await app.use("radio button", "Dark");
	await app.use("button", "Read code");
	await app.use("button", garden);
	await app.find("heading", "Garden");
	await photograph("code-overview-dark");
	await app.use("radio button", "Map");
	await app.find("button", /^plan\.ts, \d+ lines\./);
	await photograph("code-map-dark");
	await app.use("button", /^plan\.ts, \d+ lines\./);
	await app.reads(/export function planWatering/);
	await photograph("code-file-dark");
	tool("getwindowfocus");
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await until("nothing to run", () => running(folder).length === 0 && []), []);
});
