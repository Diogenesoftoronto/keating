// A lesson that was made in Keating's web app: what its tools have left, and what opens in the learner's browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import { browsed, killAll, photograph, start, steps, until } from "./support/app.mjs";
import { withStore } from "./support/store.mjs";

const step = steps(test);
const at = Date.UTC(2026, 11, 1, 9);
const tag = (kind, value) => `<keating-${kind} json=${JSON.stringify(JSON.stringify(value))} />`;
const tool = (id, toolName, text) => ({ role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError: false, timestamp: at + 3 });
const model = { id: "some-model", name: "Some model", api: "anthropic-messages", provider: "notorganic" };
const page = { id: "page-1", title: "Drag the Moon", description: "A slider moves the Moon, and the bulges follow it.", html: "<p>Moon</p></script><script>alert(1)</script>", libraries: ["d3"], purpose: "explore" };
const about = { title: "Tides by hand", createdAt: "2026-12-01T09:00:00.000Z", lastModified: "2026-12-01T09:05:00.000Z" };
const lesson = {
	id: "made-on-the-web", ...about, model, thinkingLevel: "off",
	messages: [
		{ role: "user", content: "Show me the tides", timestamp: at },
		{
			role: "assistant", provider: model.provider, model: model.id, api: model.api, stopReason: "toolUse", timestamp: at + 2,
			content: [{ type: "text", text: "I draw it, and make a page to try." }, { type: "toolCall", id: "a", name: "generate_image", arguments: {} }, { type: "toolCall", id: "b", name: "interactive_page", arguments: {} }],
		},
		tool("a", "generate_image", `Made it.\n\n${tag("image", { id: "image-1", title: "Earth and Moon", subtitle: "Two bulges, one on each side." })}`),
		tool("b", "interactive_page", `Rendered the page.\n\n${tag("interactive", page)}`),
		{ role: "assistant", provider: model.provider, model: model.id, api: model.api, stopReason: "stop", timestamp: at + 4, content: [{ type: "text", text: "Read [more about tides](https://example.org/tides?a=1&b=%22) or [this](javascript:alert(1))." }] },
	],
};
/** Every place on this computer where somebody waits for visitors. */
const doors = () => readFileSync("/proc/net/tcp", "utf8").split("\n").map((line) => line.trim().split(/\s+/)).filter((one) => one[3] === "0A").map((one) => one[1]);
let app;

before(async () => {
	await withStore(process.env.APP_FOLDER, async (store) => {
		await store.put("sessions", [lesson]);
		await store.put("sessions-metadata", [{ id: lesson.id, ...about, messageCount: 5, preview: "Show me the tides" }]);
	});
	app = await start(process.env.APP_FOLDER);
});
after(killAll);

step("what this app cannot draw is named, in the place where it was", async () => {
	await app.use("button", "Tides by hand");
	await app.reads(/Two bulges, one on each side\./);
	const words = await app.words();
	const places = ["I draw it", "Earth and Moon", "Picture", "Drag the Moon", "Interactive page", "A slider moves the Moon", "more about tides"].map((one) => words.indexOf(one));
	assert.deepEqual(places, [...places].sort((a, b) => a - b));
	assert.ok(places.every((place) => place >= 0), words);
	assert.doesNotMatch(words, /keating-|Rendered the page|alert/);
	await photograph("elsewhere-light");
});

step("a page that the tutor wrote opens in the browser, which gets it from this app", async () => {
	assert.deepEqual(doors(), []);
	await app.use("button", "Open in your browser: Drag the Moon");
	const address = await until("the browser", () => browsed()[0]);
	assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);
	const port = Number(new URL(address).port);
	assert.deepEqual(doors(), [`0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`]);
	// Browsers open a line ahead of time, and may never use it.
	connect(port, "127.0.0.1").on("error", () => {});
	const answer = await fetch(address);
	const policy = answer.headers.get("content-security-policy");
	assert.match(policy, /^default-src 'none'; script-src 'unsafe-inline' https:\/\/cdn\.jsdelivr\.net\/npm\/d3@[\d.]+\/dist\/d3\.min\.js; /);
	const whole = await answer.text();
	assert.ok(whole.includes(`<meta http-equiv="Content-Security-Policy" content="${policy}">`));
	assert.deepEqual(JSON.parse(/<script type="application\/json" id="page">([^<]*)<\/script>/.exec(whole)[1]), { page, dark: false, still: false });
	for (const other of ["/", `${new URL(address).pathname}0`]) assert.equal((await fetch(new URL(other, address))).status, 404);
	// The second time is a page of its own.
	await app.use("button", "Open in your browser: Drag the Moon");
	const again = await until("the browser", () => browsed()[1]);
	assert.notEqual(again, address);
	assert.equal(await (await fetch(again)).text(), whole);
});

step("a link opens in the system's browser, and one that runs something does not", async () => {
	const opened = () => browsed().slice(2);
	await app.focus("label", /^Read more about tides/);
	for (let count = 0; count < 4 && !opened().length; count += 1) {
		await app.press("Return");
		await until("the browser", () => opened().length > 0, 1500).catch(() => app.press("Tab"));
	}
	await app.press("Tab");
	await app.press("Return");
	assert.deepEqual(opened(), ["https://example.org/tides?a=1&b=%22"]);
	// A browser that never says anything does not keep the app from ending.
	connect(Number(new URL(browsed()[0]).port), "127.0.0.1").on("error", () => {});
	assert.equal(await app.close(), 0, app.errors());
	assert.deepEqual(doors(), []);
});
