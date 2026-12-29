// Starting: one app for each folder, and what the learner reads when a part is missing.
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dataFolder, leftBehind, pause, photograph, start } from "./support/app.mjs";

const folder = process.env.APP_FOLDER;

test("a second start shows the first window and ends", async () => {
	const first = await start(folder);
	const origin = await first.origin();
	const second = await start(folder);
	assert.equal(await second.end(3000), 0, second.errors());
	assert.equal((await fetch(`${origin}/api/courses/session`)).ok, true, "the first one goes on");

	// Closing takes a while, because the store is put away. A start in that time waits for it.
	process.kill(first.pid, "SIGTERM");
	await pause(300);
	const third = await start(folder);
	assert.equal(await first.end(), 0, first.errors());
	assert.equal(await third.origin(), origin);
	assert.equal(await third.close(), 0, third.errors());
	assert.deepEqual(await leftBehind(folder), []);
});

test("the learner's files are for nobody else to read", () => {
	const mode = (name) => (statSync(join(dataFolder, name)).mode & 0o777).toString(8);
	assert.equal(mode("."), "700");
	assert.equal(mode("keating-user-secret.bin"), "600");
	assert.equal(readFileSync(join(dataFolder, "keating-user-secret.bin")).length, 32);
	assert.equal(existsSync(join(dataFolder, "blood-app.sock")), false, "the door is gone with the app");
});

test("a damaged secret stops the start and stays as it is", async () => {
	const path = join(dataFolder, "keating-user-secret.bin");
	renameSync(path, `${path}.kept`);
	writeFileSync(path, "short");
	const app = await start(folder);
	assert.equal(await app.end(3000), 1);
	assert.match(app.errors(), /keating-user-secret\.bin in Keating's data folder is damaged/);
	assert.equal(readFileSync(path, "utf8"), "short");
	renameSync(`${path}.kept`, path);
});

test("without its server the app says so in its window", async () => {
	const app = await start(folder, { env: { KEATING_TEST_SERVER: "fails" } });
	await app.window();
	await pause(2500);
	photograph("start-failed");
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await leftBehind(folder), []);
});
