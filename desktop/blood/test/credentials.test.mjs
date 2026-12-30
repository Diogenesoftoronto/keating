// The learner's keys in a real keyring: found again, taken over from the Electron app, and never written elsewhere.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { dataFolder, filesWith, killAll, pause, photograph, start, startKeyring, steps, tool, until } from "./support/app.mjs";
import { startModels } from "./support/model-server.mjs";

const folder = process.env.APP_FOLDER;
const step = steps(test);
const vault = join(dataFolder, "credentials.v1.json");
const { linux: electron } = JSON.parse(readFileSync(new URL("../../contract/cases/safe-storage.json", import.meta.url), "utf8"));
/** What the keyring has under some attributes. */
const inKeyring = (...attributes) => execFileSync("secret-tool", ["search", "--all", "--unlock", ...attributes], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let models, app, keyring;
const open = async (env = {}) => { app = await start(folder, { env: { ANTHROPIC_BASE_URL: models.address, ...env } }); };

before(async () => { models = await startModels({ key: electron.cases[1].plaintext, models: [{ id: "claude-sonnet-test", display_name: "Claude Sonnet Test" }], answer: () => [] }); });
after(async () => { killAll(); models?.stop(); await keyring?.stop(); });

step("a sign-in of the Electron app is found, and stays in its file", async () => {
	keyring = await startKeyring({ open: true });
	execFileSync("secret-tool", ["store", "--label=Chromium Safe Storage", "xdg:schema", "chrome_libsecret_os_crypt_password_v2", "application", "@keating/desktop"], { input: electron.password });
	const written = JSON.stringify({ version: 1, entries: { anthropic: electron.cases[1].ciphertext } });
	mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
	writeFileSync(vault, written, { mode: 0o600 });
	await open();
	await app.find("button", "Claude Sonnet 4.6, choose another tutor");
	assert.equal(readFileSync(vault, "utf8"), written, "the other app finds its file as it was");
	assert.match(inKeyring("application", "help.keating.desktop", "name", "anthropic"), new RegExp(electron.cases[1].plaintext));
	await app.use("button", "Settings");
	await app.use("button", "Manage Anthropic, Key saved");
	await app.use("button", "Remove key");
	await app.reads("Remove your key of Anthropic? Lessons with its models need another one then.");
	await app.use("button", "Remove it");
	await app.find("button", "Connect Anthropic, Needs a key");
	assert.deepEqual(JSON.parse(readFileSync(vault, "utf8")).entries, {}, "what the learner removes is gone everywhere");
	assert.equal(await app.close(), 0, app.errors());
	await keyring.stop();
});

step("with a locked keyring a key lasts until the app ends, and the learner reads so", async () => {
	keyring = await startKeyring({ open: false });
	await open();
	// The system asks for the password. This learner does not give it, and is not asked again.
	const dialog = () => { try { return tool("search", "--onlyvisible", "--class", "gcr-prompter").split("\n")[0]; } catch { return ""; } };
	await until("the system's dialog", dialog);
	await photograph("keyring-locked");
	// It listens to keys a moment after it can be seen. One that comes too early leaves it stuck.
	await until("the dialog to close", async () => {
		await pause(700);
		const shown = dialog();
		if (shown) tool("windowfocus", shown, "key", "Escape");
		return !shown;
	});
	await app.use("button", "Settings");
	await app.focus("password text", "Your key");
	await app.type("sk-ant-only-for-now");
	await app.press("Return");
	await app.find("button", "Manage Anthropic, Key rejected");
	await app.reads("The provider does not accept this key.");
	await app.reads(/keyring is locked or missing/);
	await photograph("key-until-closing");
	assert.equal(dialog(), "", "nobody asks twice");
	assert.deepEqual(filesWith("sk-ant-only-for-now"), []);
	assert.equal(await app.close(), 0, app.errors());
	await keyring.stop();
	keyring = await startKeyring({ open: true });
	await open();
	await app.find("button", "Give Keating a key");
	assert.equal(await app.close(), 0, app.errors());
	await keyring.stop();
});
