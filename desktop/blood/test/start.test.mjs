// Starting: one app for each folder, and what the learner reads when a part is missing.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { dataFolder, killAll, pause, photograph, running, start } from "./support/app.mjs";

const folder = process.env.APP_FOLDER;
after(killAll);

test("a second start shows the first window and ends", async () => {
	const first = await start(folder);
	await first.reads(/What would you like to understand\?/);
	const second = await start(folder);
	assert.equal(await second.end(3000), 0, second.errors());
	await first.reads(/Your lessons will stand here/);

	// Closing takes a while, because the store is put away. A start in that time waits for it.
	process.kill(first.pid, "SIGTERM");
	await pause(300);
	const third = await start(folder);
	assert.equal(await first.end(), 0, first.errors());
	await third.reads(/What would you like to understand\?/);
	assert.equal(await third.close(), 0, third.errors());
	assert.deepEqual(running(folder), []);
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

test("without its store the app says so in its window", async () => {
	// The same app with a host process that ends at once.
	const other = join(process.env.HOME, "broken-app");
	mkdirSync(join(other, "resources"), { recursive: true });
	cpSync(join(folder, "keating"), join(other, "keating"));
	for (const name of readdirSync(join(folder, "resources"))) if (name !== "node") symlinkSync(join(folder, "resources", name), join(other, "resources", name));
	writeFileSync(join(other, "resources/node"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const app = await start(other);
	await app.reads(/Part of Keating stopped working\./);
	await photograph("start-failed");
	process.kill(app.pid, "SIGTERM");
	assert.equal(await app.end(), 0, app.errors());
});
