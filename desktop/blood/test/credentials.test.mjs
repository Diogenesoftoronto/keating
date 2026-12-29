// The learner's sign-ins in a real keyring, from the page through the app and back.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dataFolder, inPage, leftBehind, pause, photograph, start, startKeyring, tool, until } from "./support/app.mjs";

const folder = process.env.APP_FOLDER;
const env = { KEATING_TEST_PAGE: "remote" };
const vault = join(dataFolder, "credentials.v1.json");
const { linux: electron } = JSON.parse(readFileSync(new URL("../../contract/cases/safe-storage.json", import.meta.url), "utf8"));
/** What the keyring has under some attributes. */
const inKeyring = (...attributes) => execFileSync("secret-tool", ["search", "--all", "--unlock", ...attributes], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
let app, origin, keyring;
const credentials = (call) => inPage(origin, `keatingCredentials.${call}`);
const open = async (options = {}) => {
	app = await start(folder, { env: { ...env, ...options } });
	origin = await app.origin();
};
/** Every file of the learner that holds `text` as it is. */
function filesWith(text) {
	return readdirSync(dataFolder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
		.filter((path) => readFileSync(path).includes(text));
}

test("a key goes to the keyring and to no file", async () => {
	keyring = await startKeyring({ open: true });
	await open();
	assert.deepEqual(await credentials("status()"), { persistence: "encrypted" });
	assert.equal(await credentials('get("openai")'), null);
	await credentials('set("openai", "sk-not-a-real-key \u{1F511}")');
	await credentials(`set("notorganic:session.v1", ${JSON.stringify("x".repeat(60_000))})`);
	assert.deepEqual(await credentials("keys()"), ["notorganic:session.v1", "openai"]);
	await assert.rejects(credentials('set("OpenAI", "x")'), /^Error: Credential id is invalid\.$/);
	assert.match(inKeyring("application", "help.keating.desktop", "name", "openai"), /label = Keating: openai\n.*sk-not-a-real-key/s);
	assert.deepEqual(filesWith("sk-not-a-real-key"), []);
	assert.equal(await app.close(), 0, app.errors());
});

test("the next start finds it, and the sign-ins of the Electron app", async () => {
	execFileSync("secret-tool", ["store", "--label=Chromium Safe Storage", "xdg:schema", "chrome_libsecret_os_crypt_password_v2", "application", "@keating/desktop"], { input: electron.password });
	const written = JSON.stringify({ version: 1, entries: { anthropic: electron.cases[1].ciphertext, openai: electron.cases[2].ciphertext } });
	writeFileSync(vault, written, { mode: 0o600 });
	await open();
	assert.equal(await credentials('get("anthropic")'), electron.cases[1].plaintext);
	assert.equal(await credentials('get("openai")'), electron.cases[2].plaintext, "what the other app has written since is newer");
	assert.equal((await credentials('get("notorganic:session.v1")')).length, 60_000);
	assert.equal(readFileSync(vault, "utf8"), written, "the other app finds its file as it was");
	await credentials('delete("openai")');
	assert.deepEqual(await credentials("keys()"), ["anthropic", "notorganic:session.v1"]);
	assert.deepEqual(Object.keys(JSON.parse(readFileSync(vault, "utf8")).entries), ["anthropic"]);
	assert.equal(await app.close(), 0, app.errors());
	await keyring.stop();
});

test("with a locked keyring a key lasts until the app ends, and the page is told", async () => {
	keyring = await startKeyring({ open: false });
	await open();
	const status = credentials("status()");
	// The system asks for the password. This learner does not give it, and is not asked again.
	const dialog = () => { try { return tool("search", "--onlyvisible", "--class", "gcr-prompter").split("\n")[0]; } catch { return ""; } };
	await until("the system's dialog", dialog);
	photograph("keyring-locked");
	// It listens to keys a moment after it can be seen. One that comes too early leaves it stuck.
	await until("the dialog to close", async () => {
		await pause(700);
		const open = dialog();
		if (open) tool("windowfocus", open, "key", "Escape");
		return !open;
	});
	assert.deepEqual(await status, { persistence: "session" });
	assert.deepEqual(await credentials("keys()"), []);
	await credentials('set("openai", "sk-only-for-now")');
	assert.equal(await credentials('get("openai")'), "sk-only-for-now");
	assert.deepEqual(filesWith("sk-only-for-now"), []);
	assert.equal(await app.close(), 0, app.errors());
	await keyring.stop();
	keyring = await startKeyring({ open: true });
	assert.doesNotMatch(inKeyring("application", "help.keating.desktop"), /sk-only-for-now/);
	assert.match(inKeyring("application", "help.keating.desktop", "name", "anthropic"), /a key/);
	await keyring.stop();
});

test("without any keyring it is the same", async () => {
	await open({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent" });
	assert.deepEqual(await credentials("status()"), { persistence: "session" });
	assert.equal(await credentials('get("openai")'), null);
	await credentials('set("openai", "sk-only-for-now")');
	assert.deepEqual(await credentials("keys()"), ["openai"]);
	await credentials("clear()");
	assert.deepEqual(await credentials("keys()"), []);
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await leftBehind(folder), []);
});
