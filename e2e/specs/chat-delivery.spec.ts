import { test, expect } from "../fixtures/test";
import { DEFAULT_LESSON, type ModelCall } from "../fixtures/authority";
import { composer, reachComposer, replyBubbles, send, settled } from "../fixtures/app";
import { enableHostedReview, learnerCall, lesson, nextHistory, nextQuestion, oneAnswer, partial, start } from "../fixtures/chat-helpers";

test.use({ actionTimeout: 12_000 });

async function reviewedPacing(page: import("@playwright/test").Page) {
	await page.evaluate(() => {
		const saved = JSON.parse(localStorage.getItem("keating_ui_settings") ?? "{}");
		localStorage.setItem("keating_ui_settings", JSON.stringify({...saved, replyPacing: "reviewed"}));
	});
	await page.reload();
	await reachComposer(page);
}

test("L4 first lesson uses delegated review", async ({ page, authority }) => {
	await start(page);
	await send(page, lesson);
	await oneAnswer(page, DEFAULT_LESSON);
	expect(authority.judgementCalls.some(c => c.questions.length > 0)).toBe(true);
});

test("C1 delivers a reviewed reply once in chat and subsequent history", async ({ page, authority }) => {
	await start(page);
	await enableHostedReview(page);
	await reviewedPacing(page);
	await send(page, lesson);
	await oneAnswer(page, DEFAULT_LESSON);
	expect(authority.judgementCalls.length).toBeGreaterThan(0);
	expect((await nextHistory(page, authority)).split(DEFAULT_LESSON).length - 1).toBe(1);
});

test("C2 socket drop keeps unfinished text out of completed history", async ({ page, authority }) => {
	authority.onModel(learnerCall, { text: partial, cutAt: partial.length, chunkDelayMs: 100, end: "drop" }, 1);
	await start(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.some(learnerCall)).toBe(true);
	await settled(page);
	expect((await nextHistory(page, authority)).includes(partial)).toBe(false);
});

test("C3 stop restores composer and omits cancelled text from the next request", async ({ page, authority }) => {
	authority.onModel(learnerCall, { text: partial, cutAt: partial.length, end: "hang" }, 1);
	await start(page);
	await send(page, lesson);
	await expect(page.getByText(partial, {exact: true}).filter({visible: true}).first()).toBeVisible();
	await page.getByRole("button", { name: "Stop generating" }).click();
	await settled(page);
	await expect(composer(page)).toBeEditable();
	expect((await nextHistory(page, authority)).includes(partial)).toBe(false);
});

test("C4 retry after HTTP 503 delivers one reply", async ({ page, authority }) => {
	authority.onModel(learnerCall, { status: 503 }, 1);
	await start(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.some(learnerCall)).toBe(true);
	const retry = page.getByRole("button", { name: /retry|try again/i }).first();
	await retry.or(replyBubbles(page).filter({hasText: DEFAULT_LESSON})).first().waitFor();
	if (await retry.isVisible()) await retry.click();
	await oneAnswer(page, DEFAULT_LESSON);
	expect(authority.modelCalls.filter(learnerCall).length).toBeGreaterThan(1);
});

test("C5 reload before the first reply byte resumes one learner message", async ({ page, authority }) => {
	authority.onModel(learnerCall, { text: partial, cutAt: 0, end: "hang" }, 1);
	await start(page);
	// Flue normally writes an empty interrupted marker *before* dispatching the model.
	// Simulate losing just this first write in this document. Reload restores the native method.
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function(value, key) {
			if (this.transaction.db.name === "keating-flue-runtime-v1" && this.name === "checkpoints"
				&& value?.interrupted === true && value.bytes?.length === 0 && key !== undefined) {
				return this.get(key);
			}
			return put.call(this, value, key);
		};
	});
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.filter(learnerCall).length).toBe(1);
	const checkpointCount = await page.evaluate(async () => {
		const name = "keating-flue-runtime-v1";
		if (!(await indexedDB.databases()).some(db => db.name === name)) return 0;
		return new Promise<number>((resolve, reject) => {
			const open = indexedDB.open(name);
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const count = db.transaction("checkpoints").objectStore("checkpoints").count();
				count.onsuccess = () => { db.close(); resolve(count.result); };
				count.onerror = () => { db.close(); reject(count.error); };
			};
		});
	});
	expect(checkpointCount).toBe(0);
	await page.reload();
	await reachComposer(page);
	await expect.poll(() => authority.modelCalls.filter(learnerCall).length).toBeGreaterThan(1);
	const resumed = authority.modelCalls.filter(learnerCall)[1];
	expect(resumed.raw.split(lesson).length - 1).toBe(1);
	await oneAnswer(page, DEFAULT_LESSON);
});

test("C6 failed continuation cannot leave an acknowledgement as a completed answer", async ({ page, authority }) => {
	const acknowledgement = "I see you chose one half.";
	const submitted = {
		version: 1, kind: "question", id: "fixture-fractions", submittedAt: "2026-12-01T12:00:00Z",
		review: {title: "Your answer", summary: "Fractions", items: [{label: "Which is larger?", value: "One half"}]},
		payload: {topic: "Fractions", source: "legacy", answers: [{question: "Which is larger?", answer: "One half"}]},
	};
	const isOpening = (instructions: string) => instructions.includes("Opening only:");
	authority.onModel(c => isOpening(c.instructions), {text: acknowledgement}, 1);
	authority.onModel(c => c.raw.includes("fixture-fractions"), {status: 400});
	await start(page);
	await send(page, '<keating-learner-response version="1">' + JSON.stringify(submitted) + '</keating-learner-response>');
	await expect(replyBubbles(page).filter({hasText: acknowledgement})).toBeVisible();
	await expect.poll(() => authority.modelCalls.some(c => c.raw.includes("fixture-fractions") && !isOpening(c.instructions))).toBe(true);
	await settled(page);
	await expect(page.getByRole("button", {name: /retry response/i})).toBeVisible();
	expect((await nextHistory(page, authority)).includes(acknowledgement)).toBe(false);
});

const LENGTH_NOTICE = /Both fractions can be written|length limit|output limit|cut short|truncated|couldn.t finish/i;

test("C6 held length-limited answer yields content, an explicit notice, or one verified full fallback", async ({ page, authority }) => {
	authority.onModel(learnerCall, { text: partial, incomplete: true });
	await start(page);
	await reviewedPacing(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.some(learnerCall)).toBe(true);
	await settled(page);
	// K (e4838fd7 trace): after the length-limited tutor requests, a text-only recovery request may complete
	// with the full lesson. Accept that only as exactly one completed reply backed by such a recovery request.
	const full = replyBubbles(page).filter({ hasText: DEFAULT_LESSON });
	await expect(full.or(page.getByText(LENGTH_NOTICE).first()).first()).toBeVisible();
	if (await full.count()) {
		await expect(replyBubbles(page)).toHaveCount(1);
		expect(authority.modelCalls.some(c => c.raw.includes(lesson) && !learnerCall(c)), "a recovery request produced the full reply").toBe(true);
	}
});

/** Tutor requests carry the full output budget; background helpers (titles, categories) ask for far less. */
function tutorRequest(call: ModelCall) {
	if (!call.raw.includes(lesson)) return false;
	try {
		const body = JSON.parse(call.raw) as Record<string, unknown>;
		return Number(body.max_output_tokens ?? body.max_tokens ?? body.max_completion_tokens ?? 0) > 800;
	} catch { return false; }
}

test("C6 length limit on every tutor request, recovery included, ends in the partial or an output-limit notice plus Retry", async ({ page, authority }) => {
	// Every tutor request for this lesson, including hidden text-only recovery notes, ends response.incomplete.
	authority.onModel(tutorRequest, { text: partial, incomplete: true });
	await start(page);
	await reviewedPacing(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.filter(tutorRequest).length).toBeGreaterThan(0);
	await settled(page);
	await expect(page.getByText(LENGTH_NOTICE).first(), "the partial or an output-limit notice is shown").toBeVisible();
	await expect(page.getByRole("button", { name: "Retry response" })).toBeVisible();
	await expect(replyBubbles(page).filter({ hasText: DEFAULT_LESSON }), "no full answer can appear when every request was cut off").toHaveCount(0);
});

test("C6 failed reasoning and text appear at most once in history and leave one partial with a recovery notice", async ({ page, authority }) => {
	authority.onModel(learnerCall, { reasoning: "Compare denominators.", text: partial, cutAt: partial.length, end: "error-event" }, 1);
	authority.onModel(c => c.lastUserText.trimEnd().endsWith(nextQuestion), {status: 503}, 1);
	await start(page);
	await send(page, lesson);
	await expect.poll(() => authority.modelCalls.some(learnerCall)).toBe(true);
	await settled(page);
	// A failed turn is shown as its visible partial plus a recovery notice, not as a completed reply bubble
	// (K, e4838fd7 snapshot). Exactly one copy of the partial, the notice and Retry; no completed reply.
	await expect(page.getByText(partial, { exact: true }), "the failed partial is shown exactly once").toHaveCount(1);
	await expect(page.getByRole("alert").filter({ hasText: "This response did not finish" })).toHaveCount(1);
	await expect(page.getByRole("button", { name: "Retry response" })).toHaveCount(1);
	await expect(replyBubbles(page), "no completed reply is claimed for the failed turn").toHaveCount(0);
	expect((await nextHistory(page, authority)).split(partial).length - 1, "later prompt history carries the partial at most once").toBeLessThanOrEqual(1);
	expect(authority.requests.some(r => r.path === "/v1/responses" && r.status === 503)).toBe(true);
});

test("C7 terminal error cannot persist unseen text after a visible partial", async ({ page, authority }) => {
	const unseen = "Unstreamed terminal suffix.";
	const item = { id: "msg_partial", type: "message", role: "assistant", content: [] };
	authority.onModel(learnerCall, { chunkDelayMs: 850, rawEvents: [
		{ type: "response.created", response: { id: "fixture", status: "in_progress", output: [] } },
		{ type: "response.output_item.added", output_index: 0, item },
		{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: partial },
		{ type: "response.output_item.done", output_index: 0, item: {...item, status: "incomplete",
			content: [{type: "output_text", text: partial + unseen, annotations: []}]} },
		{ type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "Interrupted" },
			output: [{ ...item, content: [{ type: "output_text", text: partial + unseen }] }] } },
	] }, 1);
	await start(page);
	await send(page, lesson);
	await expect(page.getByText(partial, {exact: true}).filter({visible: true}).first()).toBeVisible();
	await settled(page);
	await page.reload();
	await reachComposer(page);
	await expect(replyBubbles(page).filter({hasText: unseen})).toHaveCount(0);
	expect((await nextHistory(page, authority)).includes(unseen)).toBe(false);
});

for (const judgement of ["error", "hang"] as const) {
	test(`C8 review ${judgement} delivers one answer marked not fully verified`, async ({ page, authority }) => {
		test.setTimeout(160_000);
		authority.reset({ judgement });
		await start(page);
		await enableHostedReview(page);
		await reviewedPacing(page);
		await send(page, lesson);
		await oneAnswer(page, DEFAULT_LESSON, 105_000);
		expect(authority.judgementCalls.length).toBeGreaterThan(0);
		await expect(page.getByRole("note", {name: /not fully verified/i}).first()).toBeVisible();
	});
}
