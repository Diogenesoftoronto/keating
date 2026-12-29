// The learner's files and programs, from the page to the disk and back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dataFolder, leftBehind, photograph, reported, running, start } from "./support/app.mjs";

const folder = process.env.APP_FOLDER;
const env = { KEATING_TEST_PAGE: "workspace", OPENAI_API_KEY: "for nobody" };
let app, report;

test("the page lists, writes and runs in the learner's folder", async () => {
	app = await start(folder, { env });
	report = await reported(await app.origin(), "workspace");
	photograph("workspace");
	assert.equal(report.folder, join(dataFolder, "workspace"));
	assert.match(report.kept, /^refused: /);
	assert.deepEqual(report.list, ["tides.txt"]);
	assert.equal(report.run, "The moon \u{1F319}\n");
	assert.equal(readFileSync(join(dataFolder, "workspace/notes/tides.txt"), "utf8"), "The moon \u{1F319}\n");
	assert.equal(report.outside, "refused: Path must stay inside the desktop workspace.");
});

test("a program sees nothing that belongs to the app", () => {
	const names = report.environment.split("\n").filter(Boolean).map((line) => line.split("=")[0]);
	assert.ok(names.includes("PATH") && names.includes("HOME"));
	assert.deepEqual(names.filter((name) => /KEATING|KEY|SECRET|NITRO|WEBKIT|GTK|XDG|DBUS|DISPLAY/.test(name)), []);
});

test("without an embedder there is an answer and no failure", () => {
	assert.equal(report.embedder.available, false);
	assert.equal(report["no embedder"], null);
	assert.equal(report["bad embedder request"], "refused: needle_request_invalid");
});

test("a stopped program takes its children along", () => {
	assert.deepEqual(report.running, [{ command: "sleep 601 & sleep 602", running: true }]);
	assert.deepEqual(report.stopped, { running: false, signal: "SIGKILL" });
	assert.deepEqual(running(folder).filter((line) => /sleep 60[12]/.test(line)), []);
	assert.equal(running(folder).filter((line) => /sleep 60[34]/.test(line)).length > 0, true, "the other one runs");
});

test("closing stops what still runs, and the files stay", async () => {
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await leftBehind(folder), []);
	app = await start(folder, { env });
	const again = await reported(await app.origin(), "workspace");
	assert.equal(typeof again.kept, "object");
	assert.equal(await app.close(), 0, app.errors());
});
