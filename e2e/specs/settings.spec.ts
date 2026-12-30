import type { BrowserContext, Page } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { DEFAULT_MODEL_ID } from "../fixtures/authority";
import { reachComposer, replyBubbles, send, settled } from "../fixtures/app";
import { learnerCall, lesson, start } from "../fixtures/chat-helpers";

test.use({ actionTimeout: 12_000 });

const picker = (page: Page) => page.getByRole("button", {name: /^Change model/});
const display = "/chat?settings=interface.display";
const providers = "/chat?settings=models.providers";
const dummy = "sk-fixture-offline-only";
const model = "gpt-4o-mini";
const localAnswer = "A fourth is two eighths.";

async function savedModel(page: Page, key: string) {
	await page.evaluate(value => {
		const prefs = JSON.parse(localStorage.getItem("keating_model_prefs") ?? "{}");
		localStorage.setItem("keating_model_prefs", JSON.stringify({...prefs, defaultChatModelKey: value}));
	}, key);
}

async function saveKey(page: Page, context: BrowserContext) {
	let keyedCalls = 0;
	// Registered after the network fixture. All provider requests terminate here in Chromium.
	await context.route("https://api.openai.com/**", async route => {
		const req = route.request();
		if (req.method() === "GET") return route.fulfill({json: {data: [{id: model}]}});
		if (!req.url().endsWith("/responses")) return route.fulfill({status: 404, json: {}});
		if (req.headers().authorization === "Bearer " + dummy && req.postData()?.includes(lesson)) keyedCalls++;
		const item = {type: "message", id: "offline", role: "assistant", content: [{type: "output_text", text: localAnswer, annotations: []}]};
		const events = [
			{type: "response.created", response: {id: "offline", status: "in_progress", output: []}},
			{type: "response.output_item.added", output_index: 0, item: {...item, content: []}},
			{type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: localAnswer},
			{type: "response.output_item.done", output_index: 0, item},
			{type: "response.completed", response: {id: "offline", status: "completed", output: [item], usage: {input_tokens: 4, output_tokens: 5, total_tokens: 9}}},
		];
		await route.fulfill({contentType: "text/event-stream", body: events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join("")});
	});
	// The list of models is asked for through the app's own server, which would pass the question on.
	await context.route("**/api/chat-proxy/v1/models", route => route.fulfill({json: {data: [{id: model}]}}));
	await page.goto(providers);
	await page.getByRole("button", {name: /^(Manage|Fix) openai$/i}).click();
	await page.getByLabel("openai API Key", {exact: true}).fill(dummy);
	await page.getByRole("button", {name: "Save key", exact: true}).click();
	await expect(page.getByRole("button", {name: "Remove key", exact: true})).toBeVisible();
	return () => keyedCalls;
}

test("L2 fresh chat uses the default tutor with the picker hidden", async ({page, authority}) => {
	await start(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.find(learnerCall)?.model).toBe(DEFAULT_MODEL_ID);
	await expect(picker(page)).toBeHidden();
});

test("L3 saved non-default tutor survives a reload", async ({page, authority}) => {
	authority.reset({models: [DEFAULT_MODEL_ID, "balanced"]});
	await start(page);
	await savedModel(page, "notorganic::openai-completions::balanced");
	await page.reload();
	await reachComposer(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.find(learnerCall)?.model).toBe("balanced");
});

test("ST1 picker visibility follows the saved Display toggle", async ({page}) => {
	await start(page);
	await page.goto(display);
	const toggle = page.getByRole("switch", {name: "Show model picker"});
	await expect(page.getByRole("combobox", {name: "Theme", exact: true})).toBeVisible();
	await expect(toggle).toBeVisible();
	await toggle.click();
	await page.goto("/chat");
	await reachComposer(page);
	await expect(picker(page)).toBeVisible();
	await page.goto(display);
	await expect(toggle).toBeChecked();
	await toggle.click();
	await page.goto("/chat");
	await reachComposer(page);
	await expect(picker(page)).toBeHidden();
});

test("ST2 saved provider key authorizes a locally fulfilled tutor reply", async ({page, context}) => {
	await start(page);
	const calls = await saveKey(page, context);
	await savedModel(page, "openai::openai-responses::" + model);
	await page.goto("/chat");
	await reachComposer(page);
	await send(page, lesson);
	await expect.poll(calls).toBeGreaterThan(0);
	await expect(replyBubbles(page).filter({hasText: localAnswer})).toBeVisible();
});

test("ST3 removing a key persists after reopening settings", async ({page, context}) => {
	await start(page);
	await saveKey(page, context);
	await page.getByRole("button", {name: "Remove key", exact: true}).click();
	await page.getByRole("alertdialog", {name: /remove the openai key/i}).getByRole("button", {name: "Remove key"}).click();
	await expect(page.getByLabel("openai API Key", {exact: true})).toBeEmpty();
	await page.goto(providers);
	await page.getByRole("button", {name: /^(Manage|Fix) openai$/i}).click();
	await expect(page.getByLabel("openai API Key", {exact: true})).toBeEmpty();
});

test("ST3 portable export contains the saved session", async ({page}) => {
	await start(page);
	await send(page, lesson);
	await expect(replyBubbles(page).first()).toBeVisible();
	await settled(page);
	await page.goto("/chat?settings=data.your-data");
	await page.getByRole("button", {name: "Export", exact: true}).click();
	const downloading = page.waitForEvent("download");
	await page.getByRole("dialog", {name: "Export your data"}).getByRole("button", {name: "Export", exact: true}).click();
	const download = await downloading;
	expect(download.suggestedFilename()).toBe("keating-portable-data.json");
	const chunks = [];
	for await (const chunk of (await download.createReadStream())!) chunks.push(chunk);
	const bundle = JSON.parse(Buffer.concat(chunks).toString());
	expect(JSON.stringify(bundle.sessions).includes(lesson)).toBe(true);
});

test("ST3 data controls confirm deletion of local judgement records", async ({page}) => {
	await start(page);
	// Seed one saved review in this isolated browser, then observe the same record across both actions.
	const hasRecord = (seed = false) => page.evaluate(insert => new Promise<boolean>((resolve, reject) => {
		const open = indexedDB.open("keating-db");
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction("turn-judgements", insert ? "readwrite" : "readonly");
			const store = tx.objectStore("turn-judgements");
			const id = "offline-review:1";
			if (insert) store.put({id, sessionId: "offline-review", assistantTimestamp: 1, createdAt: 1, updatedAt: 1, extraction: [], memory: []});
			const record = store.getKey(id);
			tx.oncomplete = () => { db.close(); resolve(record.result === id); };
			tx.onabort = () => { db.close(); reject(tx.error); };
		};
	}), seed);
	expect(await hasRecord(true)).toBe(true);
	await page.goto("/chat?settings=data.developer");
	await page.getByText("Judgement capture and inspectors", {exact: false}).filter({visible: true}).last().click();
	const label = "Delete saved judgement records";
	await page.getByRole("button", {name: label, exact: true}).click();
	const dialog = page.getByRole("alertdialog", {name: label + "?"});
	await dialog.getByRole("button", {name: "Cancel"}).click();
	expect(await hasRecord()).toBe(true);
	await page.getByRole("button", {name: label, exact: true}).click();
	await dialog.getByRole("button", {name: label, exact: true}).click();
	await expect(page.getByText(/saved judgement records and your labels were deleted/i)).toBeVisible();
	expect(await hasRecord()).toBe(false);
});

test("ST4 theme and display settings survive reload", async ({page}) => {
	await start(page);
	await page.goto(display);
	const theme = page.getByRole("combobox", {name: "Theme", exact: true});
	await theme.click();
	await page.getByRole("option", {name: "Midnight"}).click();
	const contrast = page.getByRole("switch", {name: /contrast/i});
	await contrast.click();
	await expect(contrast).toBeChecked();
	await page.reload();
	await expect(theme).toContainText("Midnight");
	await expect(contrast).toBeChecked();
});
