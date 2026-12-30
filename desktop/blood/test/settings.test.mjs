// Servers of the learner's own: added, asked, found again after a restart, and removed with everything kept of them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { dataFolder, filesWith, killAll, photograph, start, startKeyring, steps, until } from "./support/app.mjs";
import { startServer } from "./support/model-server.mjs";
import { withStore } from "./support/store.mjs";

const folder = process.env.APP_FOLDER;
const step = steps(test);
const inKeyring = (name) => JSON.parse(execFileSync("secret-tool", ["lookup", "application", "help.keating.desktop", "name", name], { encoding: "utf8" })).value;
let attic, cellar, keyring, app;
const open = async () => { app = await start(folder); };
const ask = async (words) => {
	await app.focus("text", "Your question");
	await app.type(words);
	await app.press("Return");
};

before(async () => {
	keyring = await startKeyring({ open: true });
	attic = await startServer({ models: [{ id: "small-7b", max_model_len: 32_768 }, { id: "large-70b", max_model_len: 131_072 }], answer: (body) => `This is ${body.model}. Tides follow the moon.` });
	cellar = await startServer({ models: [], answer: () => "The cellar answers." });
	// The web app keeps the key of a server beside it.
	await withStore(folder, (store) => store.put("custom-providers", [{
		id: "Old-One", name: "Cellar", type: "openai-completions", baseUrl: `${cellar.address}/v1`, apiKey: "old-key", other: "Another app knows this.",
		models: [{ id: "phi", name: "Phi", api: "openai-completions", provider: "Cellar", baseUrl: `${cellar.address}/v1`, reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 4096 }],
	}]));
});
after(async () => { killAll(); attic?.stop(); cellar?.stop(); await keyring?.stop(); });

step("a server that another Keating app has kept can teach at once, with its key", async () => {
	await open();
	await app.find("button", "Phi, choose another tutor");
	await ask("Who are you?");
	await app.reads("The cellar answers.");
	assert.deepEqual(cellar.asked.map((one) => [one.key, one.body?.model]), [["Bearer old-key", "phi"]]);
});

step("a learner says how long the tutor thinks", async () => {
	assert.equal(cellar.asked[0].body.reasoning_effort, "medium");
	// A limit is the server's own affair.
	assert.deepEqual([cellar.asked[0].body.max_tokens, cellar.asked[0].body.max_completion_tokens], [undefined, undefined]);
	await app.use("button", "Settings");
	await app.use("button", "Change how long your tutor thinks, now Medium");
	await app.find("radio button", "High");
	assert.deepEqual((await app.parts()).filter((part) => part.role === "radio button").map((part) => part.name).slice(0, 5), ["Off", "Minimal", "Low", "Medium", "High"]);
	await photograph("thinking-light");
	await app.use("radio button", "High");
	await app.reads("Thinking is set to high.");
	await app.find("button", "Change how long your tutor thinks, now High");
	await app.use("button", "Back to the lesson");
	await ask("Think hard.");
	await until("the second question to arrive", () => cellar.asked.length === 2);
	assert.equal(cellar.asked[1].body.reasoning_effort, "high");
	await app.find("button", "Send");
});

step("a learner adds a server, and Keating asks it for its models", async () => {
	await app.use("button", "Settings");
	await app.find("button", "Manage Cellar, 1 model");
	await app.use("button", "Add a server");
	await app.use("radio button", "vLLM");
	await until("the usual address", async () => (await app.find("text", "Address")).text === "http://localhost:8000");
	await app.focus("text", "Name");
	await app.press("ctrl+a");
	await app.type("Cellar");
	await app.focus("text", "Address");
	await app.press("ctrl+a");
	await app.type(`${attic.address}/v1`);
	await app.press("Return");
	await app.reads("You have a server with this name already. Choose another one.");
	await app.focus("text", "Name", "shift+Tab");
	await app.press("ctrl+a");
	await app.type("Attic");
	await app.focus("password text", "Key, if it wants one");
	await app.type("attic-key");
	await photograph("server-form-light");
	await app.use("button", "Add it");
	await app.find("button", "Manage Attic, 2 models");
	await app.reads("Attic has 2 models.");
	assert.deepEqual(attic.asked, [{ key: "Bearer attic-key", list: true }]);
	await photograph("server-light");
	assert.deepEqual(filesWith("attic-key"), []);
});

step("a lesson goes on with another model", async () => {
	await app.press("Escape");
	await app.use("button", "Phi, choose another tutor");
	await app.find("radio button", "small-7b, Attic");
	await until("the keyboard to be in the search", async () => (await app.find("text", "Search models")).states.includes("focused"));
	await app.type("large");
	await app.press("Return");
	await app.find("button", "large-70b, choose another tutor");
	await ask("And you?");
	await app.reads("This is large-70b. Tides follow the moon.");
	const last = attic.asked.at(-1);
	assert.deepEqual([last.key, last.body.model, last.body.messages.filter(({ role }) => role !== "system").map(({ role }) => role)], ["Bearer attic-key", "large-70b", ["user", "assistant", "user", "assistant", "user"]]);
	// This one does not think first, and an unknown field could be refused.
	assert.equal(last.body.reasoning_effort, undefined);
});

step("after the next start the server, its key and the choice are there", async () => {
	assert.equal(await app.close(), 0, app.errors());
	const kept = await withStore(folder, (store) => store.all("custom-providers"));
	const [mine] = kept.filter((one) => one.name === "Attic");
	assert.deepEqual([mine.type, mine.baseUrl, mine.apiKey, mine.models.map((model) => [model.id, model.baseUrl, model.contextWindow])],
		["vllm", attic.address, undefined, [["small-7b", `${attic.address}/v1`, 32_768], ["large-70b", `${attic.address}/v1`, 131_072]]]);
	assert.equal(inKeyring(`server:${mine.id}`), "attic-key");
	const [old] = kept.filter((one) => one.name === "Cellar");
	assert.deepEqual([old.apiKey, old.other], ["old-key", "Another app knows this."]);
	const [lesson] = await withStore(folder, (store) => store.all("sessions"));
	assert.equal(lesson.thinkingLevel, "high");
	await open();
	// New lessons get the tutor of the last one, and its thinking.
	await app.find("button", "large-70b, choose another tutor");
	assert.equal(JSON.parse(readFileSync(join(dataFolder, "blood-app.json"), "utf8")).thinking, "high");
	await app.use("button", "Who are you?");
	await app.reads("This is large-70b. Tides follow the moon.");
	await ask("Once more?");
	await until("the question to arrive", () => attic.asked.at(-1).body?.messages.at(-1).content.endsWith("Once more?"));
	assert.equal(attic.asked.at(-1).key, "Bearer attic-key");
	await app.find("button", "Send");
});

step("a server that is off says so, and one that is removed leaves nothing", async () => {
	attic.stop();
	await app.use("button", "Settings");
	await app.use("radio button", "Dark");
	await app.use("button", "Manage Attic, 2 models");
	await app.use("button", "Ask again");
	await app.reads("Keating could not reach this server. Check that it is running and that its address is right.");
	await app.use("button", "Remove server");
	await photograph("server-dark");
	await app.use("button", "Remove it");
	await until("the server to be gone", async () => !(await app.words()).includes("Attic"));
	assert.equal(await app.close(), 0, app.errors());
	const kept = await withStore(folder, (store) => store.all("custom-providers"));
	assert.deepEqual(kept.map((one) => one.name), ["Cellar"]);
	assert.equal(execFileSync("secret-tool", ["search", "--all", "application", "help.keating.desktop"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).includes("server:"), false);
	assert.deepEqual(filesWith("attic-key"), []);
});
