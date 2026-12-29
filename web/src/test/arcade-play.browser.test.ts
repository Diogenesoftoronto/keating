import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { GameContent } from "../keating/arcade/content";

/** What another feature would offer: listings from its own files, each with one line that is wrong. */
const lesson: GameContent = {
	id: "repo:serve", title: "How serve answers a request", topic: "serve", origin: "repository",
	items: [
		{ type: "fault", id: "retry", skill: "discrimination", format: "code", prompt: "The retry loop", source: { path: "src/retry.ts", lines: [10, 13] }, firstLine: 10, wrong: 0,
			lines: ["for (let tries = 0; tries <= limit; tries++) {", "  const reply = await send(request);", "  if (reply.ok) return reply;", "}"], fix: "for (let tries = 0; tries < limit; tries++) {" },
		{ type: "fault", id: "route", skill: "discrimination", format: "code", prompt: "Finding the route", source: { path: "src/route.ts", lines: [4, 7] }, firstLine: 4, wrong: 2,
			lines: ["const path = new URL(request.url).pathname;", "const route = routes.get(path);", "if (route) return notFound();", "return route.handle(request);"], fix: "if (!route) return notFound();" },
		{ type: "fault", id: "close", skill: "discrimination", format: "code", prompt: "Closing down", source: { path: "src/close.ts", lines: [21, 23] }, firstLine: 21, wrong: 1,
			lines: ["server.stop();", "connections.forEach(connection => connection.open());", "process.exit(0);"], fix: "connections.forEach(connection => connection.close());" },
	],
};

test("a lesson from another feature is played by keyboard, and what was missed reaches the learner record", async () => {
	const entry = resolve(import.meta.dir, "arcade-play-fixture.tsx");
	const built = await Bun.build({
		entrypoints: [entry], target: "browser",
		external: ["@huggingface/transformers", "onnxruntime-web/*", "*?url"],
		define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
		files: {
			[entry]: `
			import { useState } from "react";
			import { createRoot } from "react-dom/client";
			import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
			import Arcade from "../components/arcade/Arcade";
			import { keatingStorage } from "../hooks/keating-storage";
			import { registerGameContentSource } from "../keating/arcade/content";

			registerGameContentSource(() => (${JSON.stringify(lesson)}));
			window.learnerRecord = () => keatingStorage.getQuestionChecks("serve");
			function Chat() {
				const [host, setHost] = useState(null), [open, setOpen] = useState(false);
				return <div ref={setHost} style={{ position: "relative", height: "90vh" }}>
					<button type="button" onClick={() => setOpen(true)}>Open the arcade</button>
					{open && <Arcade lesson={[]} sessionId="chat-1" mode="calm" host={host} onDraft={() => {}} onRecess={() => {}} onClose={() => setOpen(false)} />}
				</div>;
			}
			const router = createRouter({ routeTree: createRootRoute({ component: Chat }), history: createMemoryHistory() });
			createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
		` },
	});
	if (!built.success) throw new AggregateError(built.logs, "Arcade fixture build failed");
	const output = (extension: string) => built.outputs.find(file => file.path.endsWith(extension))!.text();
	const [script, style] = await Promise.all([output(".js"), output(".css")]);
	const { chromium } = createRequire(resolve(import.meta.dir, "../../../spikes/flue-host/package.json"))("playwright");
	const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
	try {
		const page = await browser.newPage();
		const errors: string[] = [];
		page.on("pageerror", (error: Error) => errors.push(error.message));
		// An origin of its own, for storage. Nothing leaves the page.
		await page.route("**/*", (route: { abort(): Promise<void> }) => route.abort());
		await page.route("http://localhost/", (route: { fulfill(reply: object): Promise<void> }) => route.fulfill({ contentType: "text/html", body: "<!doctype html><main></main>" }));
		await page.goto("http://localhost/");
		await page.addStyleTag({ content: style });
		await page.addScriptTag({ type: "module", content: script });
		const focused = () => page.evaluate(() => document.activeElement?.textContent ?? "");

		const opener = page.getByRole("button", { name: "Open the arcade" });
		await opener.click();
		await page.getByText("This repository has 3 lines to proofread", { exact: false }).waitFor();
		// The chat behind the arcade is out of reach while it is covered.
		expect(await opener.evaluate((button: HTMLElement) => button.inert)).toBe(true);
		await page.getByRole("button", { name: "Play Misprint" }).first().click();
		await page.getByRole("switch", { name: "Play against the clock" }).click();
		await page.getByRole("button", { name: "Start" }).click();

		// Looking away stops the game; Enter counts it back in.
		await page.locator(".arc-stage[data-phase=play]").waitFor();
		await page.evaluate(() => window.dispatchEvent(new Event("blur")));
		await page.getByRole("heading", { name: "Paused" }).waitFor();
		await page.keyboard.press("Enter");
		await page.locator(".arc-stage[data-phase=play]").waitFor();

		for (let sheet = 0; sheet < 3; sheet++) {
			const prompt = await page.locator(".mp-proof .mp-prompt").textContent();
			const item = lesson.items.find(item => item.type === "fault" && item.prompt === prompt);
			if (item?.type !== "fault") throw new Error(`No listing is called ${prompt}`);
			// Each line keeps the number it has in its file, so its key is a letter.
			expect(await page.locator(".mp-proof .mp-number").allTextContents()).toEqual(item.lines.map((_, index) => String(item.firstLine! + index)));
			// The third is answered wrong twice, which shows the line and its correction.
			for (const line of sheet < 2 ? [item.wrong] : item.lines.keys().filter(index => index !== item.wrong).take(2)) await page.keyboard.press(String.fromCharCode(97 + line));
			await page.locator(".mp-line[data-mark=struck]").waitFor();
			await page.keyboard.press("Enter");
		}

		await page.getByText("3 answers added to your learner record.", { exact: false }).waitFor();
		const missed = page.getByRole("region", { name: "What you missed" }).getByRole("listitem");
		expect(await missed.count()).toBe(1);
		expect(await missed.locator(".arc-place").textContent()).toMatch(/^src\/\w+\.ts:\d+–\d+$/);
		const record = await page.evaluate(() => (window as unknown as { learnerRecord(): Promise<{ score: number; grading: string; sessionId: string }[]> }).learnerRecord());
		expect(record.map((check: { score: number }) => check.score).sort()).toEqual([0, 1, 1]);
		expect(record.every((check: { grading: string; sessionId: string }) => check.grading === "auto" && check.sessionId === "chat-1")).toBe(true);

		// Back out by keyboard: the list of games, then the chat, with the focus where it started.
		await page.keyboard.press("Escape");
		await page.getByRole("heading", { name: "The arcade" }).waitFor();
		await page.keyboard.press("Escape");
		await page.getByRole("heading", { name: "The arcade" }).waitFor({ state: "detached" });
		expect(await focused()).toBe("Open the arcade");
		expect(errors).toEqual([]);
	} finally {
		await browser.close();
	}
}, 60_000);
