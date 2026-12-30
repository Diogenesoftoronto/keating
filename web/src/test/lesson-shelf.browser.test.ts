import { expect, test } from "bun:test";
import { openBrowserPage } from "./fixtures/browser-page";

/** Lessons with the real five million characters of a browser, its real refusal, and a second tab. */
test("lessons fill the browser's store, make room, and stay readable in the tab beside", async () => {
	const { page: built, close } = await openBrowserPage("lesson-shelf", `
		import { openLessonShelf, tidyLessonShelf } from "../keating/lesson-shelf";
		import { dispatchSharedUiAction, loadSharedUiActionState, rewriteSharedUiActionEntry, sharedUiActionStateKey } from "../keating/openui/shared-actions";
		const AT = "2026-12-01T00:00:00.000Z";
		const lesson = (id) => ({ schemaVersion: 1, id: "lesson-" + id, revision: 0, lifecycle: "ready", supportedSurfaces: ["web"], createdAt: AT, updatedAt: AT,
			nodes: [{ type: "question", id: "why", kind: "short_answer", prompt: "Why? " + "x".repeat(2000) }] });
		const answer = (id, text) => dispatchSharedUiAction(localStorage, loadSharedUiActionState(localStorage, lesson(id)).document, { type: "submit-answer", nodeId: "why", answer: text }).document.revision;
		const read = (id) => loadSharedUiActionState(localStorage, lesson(id)).journal.receipts.map((receipt) => receipt.action.answer);
		const fill = () => { const raw = localStorage.getItem(sharedUiActionStateKey("lesson-0")); let id = 1; try { for (;; id += 1) localStorage.setItem(sharedUiActionStateKey("lesson-" + id), raw.replaceAll("lesson-0", "lesson-" + id)); } catch { return id - 1; } };
		const ready = openLessonShelf();
		window.shelf = { answer, read, fill, ready, tidy: () => tidyLessonShelf(undefined, undefined, rewriteSharedUiActionEntry), kept: () => localStorage.length };
	`);
	type Shelf = { answer(id: number, text: string): number; read(id: number): string[]; fill(): number; ready: Promise<void>; tidy(): Promise<void>; kept(): number };
	// Two tabs of one browser, each of which loads the page itself.
	const script = await built.evaluate(() => [...document.scripts].at(-1)!.textContent!.replaceAll("</script", "<\\/script"));
	const context = await built.context().browser()!.newContext();
	const errors: string[] = [];
	await context.route("**/*", (route: { fulfill(reply: object): Promise<void> }) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><main></main><script type="module">${script}</script>` }));
	const open = async () => {
		const tab = await context.newPage();
		tab.on("pageerror", (error: Error) => errors.push(error.message));
		await tab.goto("http://localhost/");
		return tab;
	};
	const shelf = <T>(on: typeof built, run: (shelf: Shelf) => T | Promise<T>) => on.evaluate(`(${run})(window.shelf)`) as Promise<T>;
	try {
		const page = await open();
		await shelf(page, (lessons) => lessons.ready);
		await shelf(page, (lessons) => lessons.answer(0, "first"));
		const count = await shelf(page, (lessons) => lessons.fill());
		expect(count).toBeGreaterThan(1_000);
		const beside = await open();
		await shelf(beside, (lessons) => lessons.ready);
		expect(await shelf(beside, (lessons) => lessons.read(2))).toEqual(["first"]);

		// The refusal of a full store reaches the learner in words, and the next try succeeds.
		const refused = await page.evaluate(`(async () => { try { window.shelf.answer(-1, "y".repeat(4_000)); return "kept"; } catch (error) { return error.message; } })()`);
		expect(refused).toContain("no room left");
		await shelf(page, (lessons) => lessons.tidy());
		expect(await shelf(page, (lessons) => lessons.answer(-1, "y".repeat(4_000)))).toBe(1);
		expect(await shelf(page, (lessons) => lessons.kept())).toBeLessThan(count / 2);

		// The tab beside still has the lessons that moved, open or not, and goes on from there. The browser tells it a moment later.
		for (const id of [2, 700]) {
			await beside.waitForFunction(`window.shelf.read(${id}).length > 0`);
			expect(await beside.evaluate(`window.shelf.read(${id})`)).toEqual(["first"]);
		}
		expect(await shelf(beside, (lessons) => lessons.answer(2, "second"))).toBe(2);
		expect(await shelf(page, (lessons) => lessons.read(2))).toEqual(["first", "second"]);
		await page.reload();
		await page.waitForFunction("window.shelf");
		await shelf(page, (lessons) => lessons.ready);
		expect(await shelf(page, (lessons) => lessons.read(2))).toEqual(["first", "second"]);
		expect(await shelf(page, (lessons) => lessons.read(700))).toEqual(["first"]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 120_000);
