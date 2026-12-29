// The window with a page in it: the bridge, hostile frames, where addresses go, and the end.
// The page and its server are stand-ins (test/nitro). The host process and the store are the real ones.
import assert from "node:assert/strict";
import { test } from "node:test";
import { browsed, leftBehind, photograph, start, until } from "./support/app.mjs";

const folder = process.env.APP_FOLDER;
const reports = async (origin) => (await fetch(`${origin}/reports`)).json();
let app, origin;

test("the page finds the bridge and nothing of its channel", async () => {
	app = await start(folder);
	await app.window();
	photograph("window-start");
	origin = await app.origin();
	const { first } = await until("the page's report", async () => {
		const all = await reports(origin);
		return all.first && all;
	});
	assert.deepEqual(first.objects, ["keatingP2P", "keatingCredentials", "keatingDesktop", "keatingOffline"]);
	assert.equal(first.channel, "undefined");
	assert.equal(first.earlier, null);
	assert.equal(first.get, true, "a lesson comes back as it was saved");
	assert.match(first["bad name"], /^refused: /);
	assert.equal(first.many, 1);
});

test("a frame gets no bridge, and a frame of another origin gets no page", async () => {
	const { first, strangers } = await reports(origin);
	const nothing = { channel: "undefined", "own bridge": "undefined", "raw message": "refused" };
	for (const name of ["sandboxed", "written"]) {
		assert.deepEqual({ ...first.frames[name], "the whole window": "" }, { ...nothing, "bridge around it": "refused", "names around it": "false", "new window": "null", "the whole window": "" }, name);
	}
	// A frame of the same origin without a sandbox reaches the page around it in every browser, but has no channel of its own.
	assert.deepEqual(first.frames.own, { ...nothing, "bridge around it": "object", "names around it": "true", "new window": "null" });
	assert.equal(first.frames.foreign, "nothing ran");
	assert.equal(first.frames["foreign and sandboxed"], "nothing ran");
	assert.equal(first.frames["sent on"], "nothing ran");
	assert.deepEqual(strangers, [], "no request left for the other origin");
	assert.equal(first["after the frames"], true, "nobody cleared the store");
});

test("addresses outside go to the browser, and unsafe ones nowhere", async () => {
	const { first } = await reports(origin);
	assert.equal(first.popup, true);
	assert.equal(first.ownPopup, true);
	assert.match(first.screen, /^refused: /);
	assert.equal(first.stayed, "/chat");
	assert.deepEqual(browsed().sort(), [
		"https://example.org/from-a-frame", "https://example.org/left", "https://example.org/popup", "https://example.org/redirected", "https://keating.help/pricing",
	]);
});

test("a reload keeps the lesson and the page hears about the peers", async () => {
	const { again } = await until("the second report", async () => {
		const all = await reports(origin);
		return all.again && all;
	});
	assert.equal(again.kept.title, "Tides \u2028 \u{1F30A}");
	assert.equal(again.stats, "boolean");
	photograph("window-page");
});

test("closing the window leaves nothing behind", async () => {
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(await leftBehind(folder), []);
});

test("the next start finds the lesson and the page's own settings", async () => {
	app = await start(folder);
	const next = await app.origin();
	assert.equal(next, origin, "the address stays the same, or the page's own settings would be lost");
	const { first } = await until("the page's report", async () => {
		const all = await reports(next);
		return all.first && all;
	});
	assert.equal(first.earlier.title, "Tides \u2028 \u{1F30A}");
	assert.equal(first.settings, "kept");
});

test("a signal from the system ends the app in the same way", async () => {
	process.kill(app.pid, "SIGTERM");
	assert.equal(await app.end(), 0, app.errors());
	assert.deepEqual(await leftBehind(folder), []);
});
