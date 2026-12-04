import { test, expect } from "../fixtures/test";
import { send, settled } from "../fixtures/app";
import { start } from "../fixtures/chat-helpers";
import { installed, offlineReload } from "../fixtures/offline-helpers";

test.use({ serviceWorkers: "allow" });

type WorkspaceRegistry = Window & {
	webMCP?: { availableTools: Map<string, {
		execute(args: { requests: { operation: string; path: string }[] }): Promise<{
			content: { text: string }[];
			isError?: boolean;
		}>;
	}> };
};

// Offline console noise that is not what these cases test. Each pattern is narrow: one origin, named paths.
const APP = String.raw`\[https?:\/\/(?:127\.0\.0\.1|localhost):\d+`;
const failed = (path: string) => new RegExp(String.raw`^Failed to load resource: net::ERR_(?:INTERNET_DISCONNECTED|FAILED) ` + APP + path + String.raw`\]$`);
type Allow = { allow(pattern: RegExp, reason: string): void };
function allowOfflineNoise(guard: Allow, removedSandbox = false) {
	guard.allow(failed(String.raw`\/api\/(?:courses\/session|courses\/account-session|agent-runtime\/config|observability\/v1\/arize\/config)`),
		"KQ-004 (after launch): online-only API requests log failures on an offline load; pwa.spec PW2 keeps this visible");
	guard.allow(failed(String.raw`\/brand\/[\w./-]+\.avif`), "KQ-004 (after launch): brand images are not precached; KP follow-up");
	guard.allow(failed(String.raw`\/assets\/__worker__-[\w-]+\.js`), "KQ-004 family: worker HEAD probe while offline; KP follow-up (HEAD on precached asset)");
	if (removedSandbox) guard.allow(failed(String.raw`\/assets\/nodepod-(?:boot-core|boot-files|wasm)-[\w-]+\.js`),
		"X10 deletes these chunks on purpose; the go-online message is what is under test");
}

/** Model-call count once no new call has arrived for two seconds (the returning-learner greeting lands after New session). */
async function settledCalls(authority: { modelCalls: unknown[] }) {
	let last = -1;
	let since = Date.now();
	await expect.poll(() => {
		if (authority.modelCalls.length !== last) { last = authority.modelCalls.length; since = Date.now(); }
		return Date.now() - since;
	}, { timeout: 30_000, intervals: [250], message: "model calls settle before going offline" }).toBeGreaterThanOrEqual(2_000);
	return authority.modelCalls.length;
}

test("X7 cold offline WebMCP inspection lists bundled source without inference", async ({ page, authority, guard }) => {
	allowOfflineNoise(guard);
	await start(page);
	await offlineReload(page, async () => {
		const name = "keating.workspace_inspect";
		await expect.poll(() => page.evaluate(key =>
			Boolean((window as WorkspaceRegistry).webMCP?.availableTools.has(key)), name),
			{ timeout: 60_000, message: "Offline page registers the production workspace tool" }).toBe(true);
		const result = await page.evaluate(key =>
			(window as WorkspaceRegistry).webMCP!.availableTools.get(key)!.execute({
				requests: [{ operation: "list", path: "src/core" }],
			}), name);
		expect(result.isError).toBeFalsy();
		const listing = result.content.map(part => part.text).join("\n");
		expect(listing).toContain("fs.list");
		expect(listing).toMatch(/\bproject\.ts\b/);
		expect(authority.modelCalls).toHaveLength(0);
	});
});

test("X8 reopened saved JavaScript runs offline", async ({ page, authority, guard }) => {
	allowOfflineNoise(guard);
	const lesson = "Show a runnable JavaScript example";
	const marker = "d6-offline-result-1973";
	authority.onModel(call => call.lastUserText.trimEnd().endsWith(lesson), {
		text: 'Try this example.\n\n```js\nconsole.log("d6-offline-result-" + 1973)\n```',
	});
	await start(page);
	await send(page, lesson);
	const run = page.getByRole("button", { name: "Run", exact: true });
	await expect(run).toBeVisible({ timeout: 60_000 });
	await settled(page);
	const session = page.getByRole("button", { name: /^Open session / });
	const expand = page.getByRole("button", { name: "Expand session panel" });
	if (await expand.isVisible()) await expand.click();
	await expect(session).toHaveCount(1);
	const savedName = await session.getAttribute("aria-label");
	await page.getByRole("button", { name: "New session", exact: true }).click();
	await expect(run).toBeHidden();
	const calls = await settledCalls(authority);
	await offlineReload(page, async () => {
		if (await expand.isVisible()) await expand.click();
		await page.getByRole("button", { name: savedName!, exact: true }).click();
		await run.click();
		await expect(page.getByRole("region", { name: "Snippet output" })).toContainText(marker, { timeout: 60_000 });
		expect(authority.modelCalls).toHaveLength(calls);
	});
});

// KP's launch boundary: connectivity lost in an open lesson, no reload. NodePod booted online (the workspace
// tool is advertised), then the browser disconnects and the learner clicks Run on an already-rendered JS block
// for the first time. A build that defers the first boot past this point would hit the offline /sw.js preflight (KQ-013).
test("X9 open lesson: disconnect after the online boot, then the first Run of a rendered JS block works", async ({ page, authority }) => {
	const lesson = "Show a runnable JavaScript example";
	const marker = "x9-open-offline-2741";
	authority.onModel(call => call.lastUserText.trimEnd().endsWith(lesson), {
		text: 'Try this example.\n\n```js\nconsole.log("x9-open-offline-" + 2741)\n```',
	});
	await start(page);
	await send(page, lesson);
	const run = page.getByRole("button", { name: "Run", exact: true });
	await expect(run).toBeVisible({ timeout: 60_000 });
	await settled(page);
	const name = "keating.workspace_inspect";
	await expect.poll(() => page.evaluate(key => Boolean((window as WorkspaceRegistry).webMCP?.availableTools.has(key)), name),
		{ timeout: 60_000, message: "online boot finished: the production workspace tool is advertised" }).toBe(true);
	await installed(page);
	const calls = authority.modelCalls.length;
	await page.context().setOffline(true);
	try {
		expect(await page.evaluate(() => navigator.onLine), "the open page sees the disconnect").toBe(false);
		await run.click();
		await expect(page.getByRole("region", { name: "Snippet output" })).toContainText(marker, { timeout: 60_000 });
		await expect(page.getByText("NodePod could not boot in this browser session.")).toHaveCount(0);
		// The in-memory pod also still answers a local workspace inspection.
		const result = await page.evaluate(key => (window as WorkspaceRegistry).webMCP!.availableTools.get(key)!.execute({
			requests: [{ operation: "list", path: "src/core" }],
		}), name);
		expect(result.isError).toBeFalsy();
		expect(result.content.map(part => part.text).join("\n")).toMatch(/\bproject\.ts\b/);
		expect(authority.modelCalls, "no inference while offline").toHaveLength(calls);
	} finally {
		await page.context().setOffline(false);
	}
});

// X10 (KP, KQ-013 message case): the app shell and the saved JS lesson are cached, but the sandbox boot data is
// not (NodePod boot-core, boot-files and wasm chunks gone from every cache and from the HTTP cache, NodePod snapshot store deleted). Offline,
// Run must say plainly what to do, without inference and without a result. X7/X8/X9 stay the controls.
// nodepod-runtime-* stays: Chat, AssistantChatPanel and MarkdownBlock import it statically (KP, 9ae1fc0e), so it is
// part of the chat shell. Its absence is a missing route import, covered with KQ-015 in pwa.spec.
const SANDBOX_ASSET = /\/assets\/nodepod-(boot-core|boot-files|wasm)-[^/]*$/;
const GO_ONLINE = "Go online once to set up the sandbox, then try again.";
test("X10 offline Run without the cached sandbox boot data tells the learner to go online once", async ({ page, authority, guard }) => {
	allowOfflineNoise(guard, true);
	const lesson = "Show a runnable JavaScript example";
	const marker = "x10-missing-cache-5309";
	authority.onModel(call => call.lastUserText.trimEnd().endsWith(lesson), {
		text: 'Try this example.\n\n```js\nconsole.log("x10-missing-cache-" + 5309)\n```',
	});
	const consoleLines: string[] = [];
	page.on("console", message => { if (/nodepod|sandbox|sw\.js|service worker/i.test(message.text())) consoleLines.push(`${message.type()} ${message.text()}`); });
	page.on("pageerror", error => consoleLines.push(`pageerror ${error.message}`));
	await start(page);
	await send(page, lesson);
	const run = page.getByRole("button", { name: "Run", exact: true });
	await expect(run).toBeVisible({ timeout: 60_000 });
	await settled(page);
	const session = page.getByRole("button", { name: /^Open session / });
	const expand = page.getByRole("button", { name: "Expand session panel" });
	if (await expand.isVisible()) await expand.click();
	await expect(session).toHaveCount(1);
	const savedName = await session.getAttribute("aria-label");
	await installed(page);
	// Remove the sandbox boot data from a page that holds no IndexedDB connection (the manifest), so the delete
	// is not blocked by the app's open snapshot store.
	const manifest = await page.locator('link[rel="manifest"]').getAttribute("href");
	await page.goto(manifest!);
	const removed = await page.evaluate(async source => {
		const pattern = new RegExp(source);
		const urls: string[] = [];
		for (const key of await caches.keys()) {
			const cache = await caches.open(key);
			for (const request of await cache.keys()) {
				if (pattern.test(new URL(request.url).pathname.replace(/\.gz$/, ""))) { await cache.delete(request); urls.push(`${key} ${new URL(request.url).pathname}`); }
			}
		}
		const idb = await new Promise<string>(resolve => {
			const request = indexedDB.deleteDatabase("keating-nodepod");
			request.onsuccess = () => resolve("deleted");
			request.onerror = () => resolve(`error ${request.error?.message}`);
			request.onblocked = () => resolve("blocked");
		});
		let shell = false;
		for (const key of await caches.keys()) {
			if ((await (await caches.open(key)).keys()).some(entry => ["/", "/index.html"].includes(new URL(entry.url).pathname))) shell = true;
		}
		return { urls, idb, shell };
	}, SANDBOX_ASSET.source);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Network.clearBrowserCache");
	await cdp.detach();
	await test.info().attach("removed-sandbox-data.json", { body: JSON.stringify(removed, null, 2), contentType: "application/json" });
	expect(removed.urls.length, "the build cached sandbox boot chunks that the test removed").toBeGreaterThan(0);
	expect(removed.idb, "the NodePod snapshot store was deleted").toBe("deleted");
	expect(removed.shell, "the app shell stays cached").toBe(true);
	const calls = await settledCalls(authority);
	await page.context().setOffline(true);
	try {
		await page.goto("/chat", { waitUntil: "domcontentloaded" });
		expect(await page.evaluate(() => navigator.onLine)).toBe(false);
		if (await expand.isVisible()) await expand.click();
		await page.getByRole("button", { name: savedName!, exact: true }).click();
		await run.click();
		const output = page.getByRole("region", { name: "Snippet output" });
		try {
			await expect(page.getByText(GO_ONLINE, { exact: true }), "plain go-online instruction").toBeVisible({ timeout: 60_000 });
		} finally {
			// The boot stage of any secondary failure: the app logs "[nodepod] Boot failed during <stage>".
			const shown = await output.textContent({ timeout: 1_000 }).catch(() => null);
			await test.info().attach("offline-run.txt", { body: [`snippet output: ${shown}`, ...consoleLines].join("\n"), contentType: "text/plain" });
		}
		await expect(output).not.toContainText(marker);
		expect(authority.modelCalls, "no inference while offline").toHaveLength(calls);
	} finally {
		await page.context().setOffline(false);
	}
});
