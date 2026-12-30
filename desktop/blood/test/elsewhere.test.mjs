// A lesson that was made in Keating's web app: what its tools have left, and a link that opens in the browser.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { browsed, killAll, photograph, start, steps, until } from "./support/app.mjs";
import { withStore } from "./support/store.mjs";

const step = steps(test);
const at = Date.UTC(2026, 11, 1, 9);
const tag = (kind, value) => `<keating-${kind} json=${JSON.stringify(JSON.stringify(value))} />`;
const tool = (id, toolName, text) => ({ role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError: false, timestamp: at + 3 });
const model = { id: "some-model", name: "Some model", api: "anthropic-messages", provider: "notorganic" };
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
		tool("b", "interactive_page", `Rendered the page.\n\n${tag("interactive", { id: "page-1", title: "Drag the Moon", description: "A slider moves the Moon, and the bulges follow it.", html: "<script>alert(1)</script>", libraries: [], purpose: "explore" })}`),
		{ role: "assistant", provider: model.provider, model: model.id, api: model.api, stopReason: "stop", timestamp: at + 4, content: [{ type: "text", text: "Read [more about tides](https://example.org/tides?a=1&b=%22) or [this](javascript:alert(1))." }] },
	],
};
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

step("a link opens in the system's browser, and one that runs something does not", async () => {
	await app.focus("label", /^Read more about tides/);
	for (let count = 0; count < 4 && !browsed().length; count += 1) {
		await app.press("Return");
		await until("the browser", () => browsed().length > 0, 1500).catch(() => app.press("Tab"));
	}
	await app.press("Tab");
	await app.press("Return");
	assert.deepEqual(browsed(), ["https://example.org/tides?a=1&b=%22"]);
	assert.equal(await app.close(), 0, app.errors());
});
