/** PDF submission (matrix P1–P5). Every PDF is generated in the test and holds only made-up text. */
import type { Page } from "@playwright/test";
import { test, expect, composer, replyBubbles } from "../fixtures/test";
import { reachComposer, settled, signIn } from "../fixtures/app";
import { pdfFile } from "../fixtures/pdf-files";
import { attach, learnerBubbles, sendButton } from "../fixtures/content-helpers";

const QUESTION = "Please explain the main idea of my attached file. Ref amber-otter.";
const REF = "amber-otter";

async function openChat(page: Page) {
	await signIn(page);
	await reachComposer(page);
}

/** Count JPEG encodes so a test can let a page preview that is drawn at attach time finish first. */
async function watchPreviewEncodes(page: Page) {
	await page.addInitScript(() => {
		const real = HTMLCanvasElement.prototype.toDataURL;
		(window as any).__jpegEncodes = 0;
		HTMLCanvasElement.prototype.toDataURL = function (this: HTMLCanvasElement, type?: string, quality?: number) {
			const out = real.call(this, type, quality);
			if (type === "image/jpeg") (window as any).__jpegEncodes++;
			return out;
		};
	});
}

test.describe("PDF submission", () => {
	test("P1 text PDF: its readable text reaches the tutor request and one reply is delivered", async ({ page, authority }) => {
		await openChat(page);
		const replies = await replyBubbles(page).count();
		await attach(page, pdfFile("notes.pdf", [{ text: "Zebrafish regrow fin tissue QXALPHA" }, { text: "Axolotls regrow whole limbs QXBETA" }]));
		await composer(page).fill(QUESTION);
		await sendButton(page).click();
		await expect.poll(() => authority.callsFor(REF).filter(call => call.raw.includes("QXALPHA") && call.raw.includes("QXBETA")).length, { timeout: 60_000 }).toBeGreaterThan(0);
		await expect(replyBubbles(page)).toHaveCount(replies + 1, { timeout: 90_000 });
		await settled(page);
		await expect(replyBubbles(page)).toHaveCount(replies + 1);
		await expect(learnerBubbles(page)).toHaveCount(1);
		await expect(learnerBubbles(page)).toContainText("notes.pdf");
	});

	test("P1 text PDF: the chat's title shows the question, not the attachment's markup", async ({ page }) => {
		await openChat(page);
		await attach(page, pdfFile("notes.pdf", [{ text: "Zebrafish regrow fin tissue QXALPHA" }]));
		await composer(page).fill("Explain this. Ref amber-otter.");
		await sendButton(page).click();
		await settled(page);
		await expect(learnerBubbles(page)).toContainText("notes.pdf", { timeout: 60_000 });
		const title = page.getByRole("navigation", { name: "Chat navigation" });
		await expect(title).toContainText(REF, { timeout: 30_000 });
		await expect(title).not.toContainText("<attachment", { timeout: 5_000 });
		await expect(page.getByRole("complementary", { name: "Sessions" })).not.toContainText("<attachment", { timeout: 5_000 });
	});

	test("P5 text PDF: the sent message shows a drawn picture of page 1", async ({ page }) => {
		await watchPreviewEncodes(page);
		await openChat(page);
		await attach(page, pdfFile("notes.pdf", [{ text: "Zebrafish regrow fin tissue QXALPHA" }]));
		await composer(page).fill(QUESTION);
		// A build that draws the preview while the file sits in the composer gets time to finish it;
		// a build that draws during Send never encodes here and this wait simply lapses.
		const drawnEarly = await page.waitForFunction(() => (window as any).__jpegEncodes > 0, undefined, { timeout: 5_000 }).then(() => true, () => false);
		// The drawn picture is handed to the attachment a moment after the encode; no signal marks that.
		if (drawnEarly) await page.waitForTimeout(500);
		await sendButton(page).click();
		const thumbnail = page.getByRole("img", { name: "First page of notes.pdf" });
		await expect(thumbnail).toBeVisible({ timeout: 60_000 });
		await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
		await settled(page);
	});

	test("P4 held preview: Send dispatches the PDF text while pdf.js animation frames are held", async ({ page, authority }) => {
		await page.addInitScript(() => {
			// A build that bounds the preview with AbortSignal.timeout (500 ms before 59506890, 5 s for the attach-time
			// preview since) could give up on a loaded machine before pdf.js asks for a frame. Stretch only those budgets,
			// and far past this test's windows (30 s + 20 s), so a build whose Send waited for the preview timeout
			// cannot pass the dispatch check by timing out instead of being independent.
			const timeout = AbortSignal.timeout.bind(AbortSignal);
			AbortSignal.timeout = ms => timeout(ms === 500 || ms === 5_000 ? 300_000 : ms);
			const real = window.requestAnimationFrame.bind(window);
			const held: FrameRequestCallback[] = [];
			let holding = true;
			(window as any).__heldFrames = () => held.length;
			(window as any).__releaseFrames = () => { holding = false; for (const callback of held.splice(0)) real(callback); };
			window.requestAnimationFrame = callback => {
				// Only frames asked for by the built pdf.js chunk; the composer and the rest of the app run normally.
				if (holding && /\/assets\/pdf-[\w-]+\.js/.test(new Error().stack ?? "")) return held.push(callback);
				return real(callback);
			};
		});
		await openChat(page);
		const replies = await replyBubbles(page).count();
		await attach(page, pdfFile("held.pdf", [{ text: "Zebrafish regrow fin tissue QXHELD" }]));
		await composer(page).fill(QUESTION);
		await sendButton(page).click();
		// The hold must really be in effect, otherwise a pass would prove nothing.
		await expect.poll(() => page.evaluate(() => (window as any).__heldFrames()), { timeout: 30_000, message: "pdf.js asked for an animation frame and it was held" }).toBeGreaterThan(0);
		await expect.soft.poll(() => authority.callsFor("QXHELD").length, { timeout: 20_000, message: "tutor request with the PDF text, sent while the preview frame is still held" }).toBeGreaterThan(0);
		await page.evaluate(() => (window as any).__releaseFrames());
		// Either way the turn must complete once the preview is let go.
		await expect.poll(() => authority.callsFor("QXHELD").length, { timeout: 60_000 }).toBeGreaterThan(0);
		await expect(replyBubbles(page)).toHaveCount(replies + 1, { timeout: 90_000 });
		await settled(page);
	});

	// K's request for the next K3 range (after 72aeb17d): each composer Send makes its own PDF read, and Escape
	// cancels a Send whose read has not finished. Expected to fail on builds before that range.
	test("P6 Escape during a held PDF read cancels the Send; an immediate second Send delivers one turn with text and PDF", async ({ page, authority }) => {
		await page.addInitScript(() => {
			// Hold the adapter's read of a PDF's bytes (web/src/keating/pdf-attachment.ts: `await file.arrayBuffer()`),
			// but only once the test arms the hold, so attaching is not affected.
			const real = Blob.prototype.arrayBuffer;
			const held: Array<() => void> = [];
			let armed = false, started = 0;
			(window as any).__armPdfReads = () => { armed = true; };
			(window as any).__pdfReadsStarted = () => started;
			(window as any).__heldPdfReads = () => held.length;
			(window as any).__releasePdfReads = () => { armed = false; for (const go of held.splice(0)) go(); };
			Blob.prototype.arrayBuffer = function (this: Blob) {
				const isPdf = this.type === "application/pdf" || (this instanceof File && /\.pdf$/i.test(this.name));
				if (!armed || !isPdf) return real.call(this);
				started++;
				return new Promise<ArrayBuffer>((resolve, reject) => held.push(() => real.call(this).then(resolve, reject)));
			};
		});
		await openChat(page);
		const replies = await replyBubbles(page).count();
		await attach(page, pdfFile("cancel.pdf", [{ text: "Zebrafish regrow fin tissue QXCANCEL" }]));
		await composer(page).fill(QUESTION);
		await page.evaluate(() => (window as any).__armPdfReads());
		await sendButton(page).click();
		await expect.poll(() => page.evaluate(() => (window as any).__heldPdfReads()), { timeout: 20_000, message: "Send started a PDF read and it is held" }).toBe(1);

		await composer(page).press("Escape");
		await expect(page.getByText("Attachment preparation cancelled. Your draft is ready to send again.", { exact: true })).toBeVisible({ timeout: 10_000 });
		await expect(composer(page), "the draft text is restored").toHaveValue(QUESTION);
		await expect(page.getByRole("button", { name: "Remove cancel.pdf" }), "the PDF is still attached").toBeVisible();
		expect(authority.callsFor(REF), "nothing dispatched after Escape").toHaveLength(0);
		await expect(learnerBubbles(page)).toHaveCount(0);

		// Send again at once, while the first read is still held.
		await sendButton(page).click();
		await expect.poll(() => page.evaluate(() => (window as any).__pdfReadsStarted()), { timeout: 20_000, message: "the second Send makes its own PDF read" }).toBe(2);
		expect(authority.callsFor(REF), "nothing dispatched before the reads finish").toHaveLength(0);
		await page.evaluate(() => (window as any).__releasePdfReads());

		await expect.poll(() => authority.callsFor(REF).filter(call => call.raw.includes("QXCANCEL")).length, { timeout: 60_000 }).toBeGreaterThan(0);
		await expect(replyBubbles(page)).toHaveCount(replies + 1, { timeout: 90_000 });
		await settled(page);
		await expect(learnerBubbles(page), "exactly one learner turn").toHaveCount(1);
		await expect(learnerBubbles(page)).toContainText(REF);
		await expect(learnerBubbles(page)).toContainText("cancel.pdf");
		await expect(replyBubbles(page)).toHaveCount(replies + 1);
	});

	test("P2 scan-only PDF: visible OCR alert, nothing dispatched, typed text still sendable", async ({ page, authority, guard }) => {
		// assistant-ui itself logs every attachment the adapter refuses. The refusal is intended here;
		// what the learner sees is asserted below.
		guard.allow(/\[assistant-ui\] Failed to send attachments Error: scan\.pdf did not contain readable PDF text/,
			"assistant-ui logs the adapter's deliberate refusal of the scan-only PDF");
		await openChat(page);
		const replies = await replyBubbles(page).count();
		await attach(page, pdfFile("scan.pdf", [{ scanned: true }, { scanned: true }]));
		await composer(page).fill(QUESTION);
		const callsBefore = authority.modelCalls.length;
		await sendButton(page).click();

		const alert = page.locator(".composer-root").getByRole("alert").filter({ hasText: /OCR|readable|scanned/i });
		await expect.soft(alert, "guidance shown as an alert beside the attachment").toBeVisible({ timeout: 20_000 });
		// A window in which a wrongly dispatched turn would appear; there is no positive signal for "nothing happens".
		await page.waitForTimeout(4_000);
		expect(authority.callsFor(REF), "no model call carries the question").toHaveLength(0);
		expect(authority.modelCalls.length, "no new model call at all").toBe(callsBefore);
		await expect(learnerBubbles(page), "no learner bubble for the refused send").toHaveCount(0);
		await expect.soft(alert, "the alert stays after Send").toBeVisible({ timeout: 1_000 });
		await expect.soft(page.getByRole("button", { name: "Remove scan.pdf" }), "the attachment chip stays").toBeVisible({ timeout: 1_000 });
		await expect.soft(composer(page), "the typed question is kept").toHaveValue(QUESTION, { timeout: 1_000 });

		const remove = page.getByRole("button", { name: "Remove scan.pdf" });
		if (await remove.isVisible()) await remove.click();
		await expect(remove).toBeHidden();
		if (await composer(page).inputValue() !== QUESTION) await composer(page).fill(QUESTION);
		await sendButton(page).click();
		await expect(replyBubbles(page)).toHaveCount(replies + 1, { timeout: 90_000 });
		await settled(page);
		await expect(replyBubbles(page)).toHaveCount(replies + 1);
		await expect(learnerBubbles(page)).toHaveCount(1);
		await expect(learnerBubbles(page)).toContainText(REF);
		expect(authority.callsFor(REF).length).toBeGreaterThan(0);
		expect(authority.callsFor(REF).filter(call => call.raw.includes("scan.pdf")), "the removed scan is not sent").toHaveLength(0);
	});

	test("P3 mixed PDF: readable pages are sent and the unreadable page is named to the learner", async ({ page, authority }) => {
		await openChat(page);
		const replies = await replyBubbles(page).count();
		await attach(page, pdfFile("mixed.pdf", [{ text: "Zebrafish regrow fin tissue QXFIRST" }, { scanned: true }, { text: "Axolotls regrow whole limbs QXTHIRD" }]));
		await composer(page).fill(QUESTION);
		await sendButton(page).click();
		await expect.poll(() => authority.callsFor(REF).filter(call => call.raw.includes("QXFIRST") && call.raw.includes("QXTHIRD")).length, { timeout: 60_000 }).toBeGreaterThan(0);
		await expect(replyBubbles(page)).toHaveCount(replies + 1, { timeout: 90_000 });
		await settled(page);
		// Any wording will do, anywhere on screen, as long as one line says page 2 could not be read.
		await expect.poll(async () => (await page.locator("body").innerText()).split("\n")
			.filter(line => /\bpages?\b/i.test(line) && /\b2\b/.test(line) && /readable|(could|can)( ?not|n.t) (be )?read|unread|OCR/i.test(line)).length,
			{ message: "learner is told that page 2 could not be read" }).toBeGreaterThan(0);
	});
});

// P7 (K, after V2's PDF projection review): a typed message (no upload) that contains a literal, unclosed
// attachment tag is the learner's own prose. It must be shown verbatim, and Copy your message returns it exactly.
test("P7 typed text with a literal unclosed <attachment> tag is shown and copied verbatim", async ({ page, authority }) => {
	const typed = 'Why does my file start with <attachment name="example.txt" type="text/plain"> and then stop? Ref literal-heron.';
	await page.addInitScript(() => {
		const copies: string[] = ((window as any).__copies = []);
		const clipboard = navigator.clipboard;
		const write = clipboard?.writeText?.bind(clipboard);
		if (clipboard) clipboard.writeText = async (text: string) => { copies.push(text); try { await write?.(text); } catch { /* headless clipboard may refuse */ } };
	});
	await openChat(page);
	await composer(page).fill(typed);
	await sendButton(page).click();
	await settled(page);
	const bubble = learnerBubbles(page).filter({ hasText: "literal-heron" });
	await expect(bubble, "the learner's message is shown").toHaveCount(1, { timeout: 60_000 });
	await expect(bubble, "the literal tag and the full text are visible").toContainText(typed);
	expect(authority.callsFor("literal-heron").length, "the message reached the tutor").toBeGreaterThan(0);
	await bubble.hover();
	await page.getByRole("button", { name: "Copy your message" }).last().click();
	await expect.poll(() => page.evaluate(() => (window as any).__copies.at(-1)), { message: "Copy your message returns the exact text" }).toBe(typed);
});
