import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { GameContent } from "../keating/arcade/content";
import { openBrowserPage } from "./fixtures/browser-page";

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
	const { page, errors, close } = await openBrowserPage("arcade-play", `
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
	`);
	try {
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
		await close();
	}
}, 60_000);

test("over a page with no chat, a miss opens the lines that settle it and is handed over with them", async () => {
	const calls: GameContent = {
		...lesson, items: [{ type: "sequence", id: "calls", skill: "ordering", prompt: "Put the calls in the order they run.", why: "A server listens before it can accept.", source: { path: "src/serve.ts", lines: [30, 41] }, steps: ["listen", "accept", "route", "reply"] }],
	};
	const { page, errors, close } = await openBrowserPage("arcade-page", `
		import "../components/codebase/codebase.css";
		import { useState } from "react";
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import Arcade from "../components/arcade/Arcade";

		window.asked = [];
		function Repository() {
			const [host, setHost] = useState(null), [open, setOpen] = useState(true), [view, setView] = useState("map");
			return <div className="cb">
				<button type="button" onClick={() => setView("map")}>The browser goes back</button>
				<div ref={setHost} className="cb-work" data-arcade-host="" style={{ height: "80vh" }}><main className="cb-main">You are looking at: {view}</main></div>
				{open && <Arcade content={${JSON.stringify(calls)}} mode="calm" host={host} page={view} onClose={() => setOpen(false)}
					onOpen={source => setView(source.path)} onDraft={(draft, source) => window.asked.push([draft, source])} />}
			</div>;
		}
		const router = createRouter({ routeTree: createRootRoute({ component: Repository }), history: createMemoryHistory() });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`);
	try {
		await page.getByText("This repository has 1 sequence", { exact: false }).waitFor();
		// Recess and Keating's own activities need a chat to happen in.
		expect(await page.getByRole("list", { name: "Games" }).getByRole("heading").allTextContents()).toEqual(["Trace", "Misprint", "Bookmoth"]);
		expect(await page.getByRole("heading", { name: "With Keating, in the chat" }).count()).toBe(0);
		// Let the unlit bulb load, but leave the lit one offline. Each needs its own fallback.
		await page.route("**/games/trace/cold-1.webp", (route: { fulfill(reply: object): Promise<void> }) =>
			route.fulfill({ contentType: "image/webp", path: resolve(import.meta.dir, "../../public/games/trace/cold-1.webp") }));
		await page.getByRole("button", { name: "Play Trace" }).first().click();
		await page.getByRole("switch", { name: "Play against the clock" }).click();
		await page.getByRole("button", { name: "Start" }).click();

		// The page clears the room around its own lists, and the boards keep theirs.
		const step = (name: string) => page.locator(".trace-node", { hasText: name });
		const left = async (selector: string) => (await page.locator(selector).first().boundingBox()).x;
		expect(await left(".trace-node") - await left(".trace-field")).toBeGreaterThan(8);
		await page.locator(".trace-cold[data-ready]").waitFor();
		expect(await page.locator(".trace-lamp svg").isVisible()).toBe(false);
		await step("reply").click();
		expect(await page.locator(".trace-fuses [data-blown]").count()).toBe(1);
		for (const name of ["listen", "accept", "route", "reply"]) if (await step(name).getAttribute("aria-disabled") === null) await step(name).click();
		await page.locator(".trace-field[data-lit] .trace-lamp svg").waitFor();
		expect(await page.locator(".trace-cold").evaluate((img: HTMLElement) => getComputedStyle(img).opacity)).toBe("0");
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Leave the game" }).click();

		// The arcade stands aside for the lines, although showing them changes the page, and comes back to the same results.
		const behind = page.getByText("You are looking at");
		const covered = () => behind.evaluate((element: HTMLElement) => element.inert);
		expect(await covered()).toBe(true);
		await page.getByRole("region", { name: "What you missed" }).getByText("A server listens before it can accept.").waitFor();
		await page.getByRole("button", { name: "src/serve.ts:30–41" }).click();
		await page.getByText("src/serve.ts:30–41 settles it.").waitFor();
		await page.getByText("You are looking at: src/serve.ts").waitFor();
		expect(await covered()).toBe(false);
		await page.keyboard.press("Enter");
		await page.getByRole("region", { name: "What you missed" }).waitFor();
		expect(await covered()).toBe(true);
		expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("src/serve.ts:30–41");
		await page.getByRole("button", { name: "Ask Keating about the miss" }).click();
		const [[draft, source]] = await page.evaluate(() => (window as unknown as { asked: [string, object][] }).asked);
		expect(draft).toMatch(/^In Trace I was asked: Put the calls in the order they run: what comes /);
		expect(source).toEqual({ path: "src/serve.ts", lines: [30, 41] });

		// Any other change underneath it closes the arcade.
		await page.getByRole("button", { name: "The browser goes back" }).click();
		await page.locator(".arcade").waitFor({ state: "detached" });
		expect(await covered()).toBe(false);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);

test("with larger text a circuit has fewer columns, so its names keep their room", async () => {
	const names = ["editorDelChar", "editorRowDelChar", "editorUpdateRow", "editorRefreshScreen", "editorInsertNewline", "editorProcessKeypress"];
	const calls: GameContent = { ...lesson, items: [{ type: "sequence", id: "calls", skill: "ordering", prompt: "Put the calls in the order they run.", steps: names }] };
	const { page, errors, close } = await openBrowserPage("arcade-larger-text", `
		import "../base.css";
		import { useState } from "react";
		import { createRoot } from "react-dom/client";
		import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
		import Arcade from "../components/arcade/Arcade";

		function Page() {
			const [host, setHost] = useState(null);
			return <div ref={setHost} style={{ position: "relative", height: "95vh" }}><Arcade content={${JSON.stringify(calls)}} mode="calm" host={host} onClose={() => {}} onOpen={() => {}} onDraft={() => {}} /></div>;
		}
		const router = createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory() });
		createRoot(document.querySelector("main")).render(<RouterProvider router={router} />);
	`, { device: { viewport: { width: 760, height: 1000 } } });
	try {
		// Half as large again as the standard text, which leaves this window the room of a phone.
		await page.evaluate(() => { document.documentElement.style.fontSize = "31.2px"; });
		await page.getByRole("button", { name: "Play Trace" }).first().click();
		await page.getByRole("switch", { name: "Play against the clock" }).click();
		await page.getByRole("button", { name: "Start" }).click();
		await page.locator(".trace-node").nth(5).waitFor();
		const lefts = await page.locator(".trace-node").evaluateAll((cards: HTMLElement[]) => cards.map(card => card.offsetLeft));
		expect(new Set(lefts).size).toBe(2);
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
}, 60_000);
