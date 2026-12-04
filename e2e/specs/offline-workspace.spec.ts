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

test("X7 cold offline WebMCP inspection lists bundled source without inference", async ({ page, authority }) => {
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

test("X8 reopened saved JavaScript runs offline", async ({ page, authority }) => {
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
	const calls = authority.modelCalls.length;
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
