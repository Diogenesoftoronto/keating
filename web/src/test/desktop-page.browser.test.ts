/**
 * The page that the desktop app in Rust opens in the learner's browser, around one that a tutor wrote. Its source is in
 * desktop/contract/page. It is given here as that app gives it: whole, from this computer, with its policy.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GSAP_SOURCE } from "../../../shared/code-explainer/assets.js";
import { fill, madePath, policiesPath } from "../../../desktop/test/support/page.js";
import { inlineScriptJson } from "../keating/interactive-page/document";

const made = readFileSync(madePath, "utf8");
const policies = JSON.parse(readFileSync(policiesPath, "utf8")) as Record<string, string>;
const { chromium } = createRequire(new URL("../../../spikes/flue-host/package.json", import.meta.url))("playwright");
const executablePath: string = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? chromium.executablePath();
const inBrowser = test.skipIf(!existsSync(executablePath));
const folder = mkdtempSync(join(tmpdir(), "keating-page-"));

let browser: any;
/** Who came to the place where a hostile page wants to go. */
const visits: string[] = [];
const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
	visits.push(new URL(request.url).pathname);
	return new Response("ok", { headers: { "access-control-allow-origin": "*" } });
} });
const away = `http://127.0.0.1:${elsewhere.port}`;

beforeAll(async () => { if (existsSync(executablePath)) browser = await chromium.launch({ executablePath }); });
afterAll(async () => {
	await browser?.close();
	elsewhere.stop(true);
	rmSync(folder, { recursive: true });
});

const written = (html: string, more = {}) => ({ page: { id: "page-1", title: "Tides </title><script>1</script>", description: "How the Moon pulls the sea.", html, libraries: [], purpose: "exercise", ...more }, dark: false, still: false });

async function open(given: object, { policy = "", asFile = false } = {}) {
	const document = fill(made, { policy: policies[policy]!, page: inlineScriptJson(given) });
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(document, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policies[policy]!, "cross-origin-opener-policy": "same-origin" } }) });
	const file = join(folder, "page.html");
	writeFileSync(file, document);
	const page = await browser.newPage();
	await page.route("https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js", (route: any) => route.fulfill({ contentType: "text/javascript", body: GSAP_SOURCE }));
	await page.goto(asFile ? `file://${file}` : server.url.href);
	return { page, inside: page.frameLocator("iframe"), close: async () => { await page.close(); server.stop(true); } };
}

inBrowser("what a tutor wrote reaches nothing, and is stopped when it leaves its frame", async () => {
	const ways = `
		const to = (name) => "${away}/" + name;
		const add = (tag, fields) => document.body.append(Object.assign(document.createElement(tag), fields));
		const ways = {
			fetch: (to) => fetch(to, { mode: "no-cors" }).catch(() => {}), socket: (to) => new WebSocket(to.replace("http", "ws")), beacon: (to) => navigator.sendBeacon(to, "typed"),
			image: (to) => { new Image().src = to; }, style: (to) => add("link", { rel: "stylesheet", href: to }), ahead: (to) => add("link", { rel: "prefetch", href: to }),
			script: (to) => add("script", { src: to }), module: (to) => import(to).catch(() => {}), worker: (to) => new Worker(to), frame: (to) => add("iframe", { src: to }),
			nested: (to) => add("iframe", { srcdoc: "<script>location = '" + to + "'</" + "script>" }), film: (to) => add("video", { src: to, autoplay: true }),
			form: (to) => { add("form", { action: to, target: "_blank" }); document.forms[0].submit(); }, window: (to) => window.open(to),
			top: (to) => { top.location = to; }, parent: (to) => parent.location.replace(to), above: () => add("p", { textContent: parent.document.title }),
		};
		for (const [name, way] of Object.entries(ways)) try { way(to(name)); } catch {}
		setTimeout(() => add("p", { textContent: "tried" }), 500);`;
	const leaving = { "by itself": `location.href = "${away}/left?typed=secret"`, "after a while": `document.head.append(Object.assign(document.createElement("meta"), { httpEquiv: "refresh", content: "0;url=${away}/refreshed" }))` };
	for (const leave of ["", ...Object.values(leaving)]) {
		const { page, inside, close } = await open(written(`<p>Page</p><script>${ways}; setTimeout(() => { ${leave} }, 800);</script>`));
		await (leave ? page.getByText("This page tried to leave its frame, so Keating stopped it.") : inside.getByText("tried")).waitFor();
		expect(await page.title()).toBe("Tides </title><script>1</script>");
		expect(browser.contexts().flatMap((context: any) => context.pages())).toHaveLength(1);
		await close();
	}
	expect(visits).toEqual([]);
}, 60_000);

inBrowser("a result and a link need a click, and what the learner did outlives a reload", async () => {
	const { page, inside, close } = await open(written(`
		<button id="more">0</button> <button id="send">Send</button> <a href="${away}/read">Read more</a> <p id="answer"></p>
		<script>
			const more = document.getElementById("more"), answer = document.getElementById("answer");
			more.textContent = keating.getState()?.count ?? 0;
			keating.onStateSaved = ok => { more.dataset.saved = String(ok); };
			more.onclick = () => { more.textContent = Number(more.textContent) + 1; keating.setState({ count: Number(more.textContent) }); };
			const send = async () => { answer.textContent = JSON.stringify(await keating.share({ summary: "Two tides a day", score: { earned: 1, possible: 2 } })); };
			document.getElementById("send").onclick = send;
			send();
		</script>`));
	await inside.getByText('{"ok":false,"reason":"no-gesture"}').waitFor();
	expect(await page.locator("#result").isVisible()).toBe(false);

	await inside.getByText("Send").click();
	await inside.getByText('{"ok":true}').waitFor();
	await page.getByText("Your tutor does not have this yet.").waitFor();
	expect(await page.getByLabel("What to give your tutor").inputValue()).toBe("I finished the interactive exercise “Tides </title><script>1</script>”.\n\nResult: Two tides a day\nScore: 1 of 2");

	await page.getByRole("button", { name: "Copy" }).click();
	await page.getByText("Copied.").waitFor();

	// Let the host acknowledge the debounced save before the popup can take focus from the frame.
	await inside.locator("#more").click();
	await inside.locator("#more[data-saved]").waitFor();
	expect(await inside.locator("#more").getAttribute("data-saved")).toBe("true");
	expect(await page.evaluate(() => Object.values(sessionStorage).some((text) => String(text).includes('"count":1')))).toBe(true);
	await page.reload();
	await expect(inside.locator("#more").textContent()).resolves.toBe("1");

	const [opened] = await Promise.all([page.waitForEvent("popup"), inside.getByText("Read more").click()]);
	await opened.waitForLoadState();
	expect(visits).toContain("/read");
	await opened.close();
	await close();
}, 60_000);

inBrowser("a page that cannot be shown says why, and what it would have taught", async () => {
	for (const [html, why] of [["<base href='x'>Tides", "This page could not be shown. The page uses <base>, which could navigate the frame away."], ["<p>Tides</p><script>keating.nothing()</script>", "This page did not start. Uncaught TypeError: keating.nothing is not a function"]] as const) {
		const { page, close } = await open(written(html));
		await page.getByText(why).waitFor();
		await page.getByText("How the Moon pulls the sea.").waitFor();
		await close();
	}
}, 60_000);

inBrowser("an animation plays, stops and moves, also from a file", async () => {
	const body = `<!doctype html><html><body><div data-width="1600" data-height="900" style="width:1600px;height:900px"><h2 id="sea">The sea</h2></div>
		<script src="https://unpkg.com/gsap@3/dist/gsap.min.js"></script>
		<script>const tl = gsap.timeline({ paused: true }); tl.fromTo("#sea", { x: 0 }, { x: 400, duration: 20, ease: "none" }); tl.play(0);</script></body></html>`;
	for (const asFile of [false, true]) {
		const { page, inside, close } = await open({ animation: { topic: "Tides", summary: "The sea moves.", body }, dark: true, still: false }, { policy: "animation", asFile });
		await page.getByText("The sea moves.").waitFor();
		await page.getByRole("button", { name: "Pause" }).click();
		await page.getByRole("button", { name: "Play", exact: true }).waitFor();
		await page.getByLabel("Animation progress").fill("0.5");
		await page.waitForTimeout(300);
		const place = await inside.locator("#sea").evaluate((sea: HTMLElement) => new DOMMatrix(sea.style.transform).e);
		expect(Math.abs(place - 200)).toBeLessThan(5);
		await page.getByRole("button", { name: "Replay" }).click();
		await page.getByRole("button", { name: "Pause" }).waitFor();
		expect(await page.locator("#trouble").isVisible()).toBe(false);
		await close();
	}
}, 60_000);
