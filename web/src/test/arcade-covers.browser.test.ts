import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { openBrowserPage } from "./fixtures/browser-page";

test("the arcade fetches covers on open, keeps the drawings offline and stops motion when hidden, paused or reduced", async () => {
	const { page, errors, close } = await openBrowserPage("arcade-covers", `
		import { useState } from "react";
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import Arcade from "../components/arcade/Arcade";

		function Chat() {
			const [host, setHost] = useState(null), [open, setOpen] = useState(false);
			return <div ref={setHost} style={{ position: "relative", height: "90vh" }}>
				<button type="button" onClick={() => setOpen(true)}>Open</button>
				{open && <Arcade mode="off" host={host} onDraft={() => {}} onRecess={() => {}} onClose={() => setOpen(false)} />}
			</div>;
		}
		const router = createRouter({ routeTree: createRootRoute({ component: Chat }), history: createMemoryHistory() });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`);
	try {
		const open = page.getByRole("button", { name: "Open" });
		await open.waitFor();
		expect(await page.evaluate(() => performance.getEntriesByType("resource").filter(entry => entry.name.includes("/games/")).length)).toBe(0);
		// Let only Trace load. All the other requests stay blocked by the browser fixture.
		await page.route("**/games/arcade/trace-1.webp", (route: { fulfill(reply: object): Promise<void> }) =>
			route.fulfill({ contentType: "image/webp", path: resolve(import.meta.dir, "../../public/games/arcade/trace-1.webp") }));
		await open.click();
		const covers = page.getByRole("list", { name: "Games" }).locator(".arc-screen");
		const trace = covers.locator('img[data-ready][src$="/trace-1.webp"]');
		await trace.waitFor();
		expect(await covers.evaluateAll((items: HTMLElement[]) => items.map(item =>
			[item.dataset.game, item.getAttribute("aria-hidden"), item.querySelector("img")?.getAttribute("src")]))).toEqual(
			["trace", "misprint", "bookmoth", "recess"].map(id => [id, "true", "/games/arcade/" + id + "-1.webp"]));
		const offline = page.locator('.arc-list [data-game="misprint"]');
		expect(await offline.locator("img").isVisible()).toBe(false);
		expect(await offline.locator("svg").isVisible()).toBe(true);

		const play = page.getByRole("button", { name: "Play Trace" });
		await play.focus();
		const accent = () => trace.evaluate((image: HTMLImageElement) => getComputedStyle(image.parentElement!, "::after").animationName);
		expect(await accent()).not.toBe("none");
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.locator('.arcade[data-calm="true"]').waitFor();
		expect(await accent()).toBe("none");
		await page.emulateMedia({ reducedMotion: "no-preference" });
		await page.locator('.arcade[data-calm="false"]').waitFor();
		await page.evaluate(() => document.documentElement.dataset.reduceMotion = "true");
		await page.locator('.arcade[data-calm="true"]').waitFor();
		expect(await accent()).toBe("none");
		await page.evaluate(() => delete document.documentElement.dataset.reduceMotion);
		await page.locator('.arcade[data-calm="false"]').waitFor();

		await play.click();
		await page.getByRole("button", { name: "Start" }).click();
		await page.locator(".arc-sparks").waitFor();
		await page.evaluate(() => {
			Object.defineProperty(document, "hidden", { value: true });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await page.getByRole("heading", { name: "Paused" }).waitFor();
		expect(await page.locator(".arc-sparks").count()).toBe(0);
		expect(await page.locator(".arc-board > *").first().evaluate((el: HTMLElement) =>
			[null, "::before", "::after"].map(pseudo => getComputedStyle(el, pseudo).animationPlayState))).toEqual(["paused", "paused", "paused"]);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
