/**
 * Learning a repository and reading a paper, in the app as it ships. The nine ready repositories and
 * the index of papers are files of the app, so nothing here may need another server.
 */
import { test, expect } from "../fixtures/test";
import { reachComposer, settled } from "../fixtures/app";
import { pdfFile } from "../fixtures/pdf-files";

const READY = "/code/karpathy/micrograd";

test.describe("codebases", () => {
	test("a ready repository opens from the list, and each way to learn it is there", async ({ page, network }) => {
		await page.goto("/code");
		await expect(page.getByRole("heading", { name: "Learn any codebase" })).toBeVisible();
		await page.getByRole("link", { name: /micrograd/ }).first().click();
		await expect(page).toHaveURL(new RegExp(`${READY}(\\?|$)`));
		await expect(page.getByRole("heading", { level: 1 })).toContainText("micrograd");
		for (const [tab, seen] of [["Course", /units?/i], ["Map", /micrograd/], ["Practice", /question/i]] as const) {
			await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
			await expect(page.getByRole("tabpanel").or(page.getByRole("main")).first()).toContainText(seen);
		}
		expect(network.blocked.filter(({ url }) => !/api\.github\.com/.test(url))).toEqual([]);
	});

	test("what was begun is offered again after a reload", async ({ page }) => {
		await page.goto(`${READY}?view=practice`);
		await page.getByRole("button", { name: /start|begin|practise/i }).first().click();
		await expect(page.getByRole("group").or(page.getByRole("radiogroup")).first()).toBeVisible();
		await page.goto("/code");
		await expect(page.getByRole("heading", { name: "Carry on" })).toBeVisible();
		await expect(page.getByRole("link", { name: /micrograd/ })).toHaveCount(2);
	});

	test("a repository that cannot be reached says so, and can be tried again", async ({ page }) => {
		await page.goto("/code/someone/nowhere");
		await expect(page.getByRole("button", { name: /try again/i })).toBeVisible({ timeout: 90_000 });
	});

	test("a question asked before signing in is put to Keating after it, and the chat is found again in the list", async ({ page, authority }) => {
		const question = "Where does the backward pass begin?";
		await page.goto(READY);
		await page.getByRole("button", { name: /ask a question/ }).click();
		await page.getByRole("combobox", { name: /ask a question/ }).fill(question);
		await page.getByRole("dialog").getByRole("button", { name: "Ask Keating" }).click();
		await page.getByRole("button", { name: "Sign in with Not Organic" }).click();
		await page.getByRole("dialog").getByRole("button", { name: /sign up|sign in|continue/i }).first().click();
		await expect.poll(() => authority.exchanges, { timeout: 60_000 }).toBeGreaterThan(0);
		await page.waitForURL((url) => url.pathname === READY, { timeout: 60_000 });
		const pane = page.getByRole("complementary", { name: "Ask Keating" });
		await expect(pane).toContainText(question);
		await expect.poll(() => authority.callsFor(question).length, { timeout: 30_000 }).toBeGreaterThan(0);
		await settled(page);
		await page.goto("/chat");
		await reachComposer(page);
		await page.getByRole("button", { name: /^Open session .*about karpathy\/micrograd$/ }).first().click();
		await expect(page).toHaveURL(new RegExp(READY));
		await expect(pane).toContainText(question);
	});
});

test.describe("papers", () => {
	test("the index opens, and a paper's own address leads to it on a first visit", async ({ page }) => {
		await page.goto("/papers");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		const response = await page.goto("/papers/arxiv/2201.11903");
		expect(response?.status()).toBe(200);
		await expect(page.getByRole("heading").first()).toBeVisible();
	});

	test("a Japanese PDF that only names the table of its characters can be read", async ({ page, network }) => {
		await page.goto("/papers");
		await page.getByLabel("A PDF from this device").setInputFiles(pdfFile("kiroku.pdf", [{ japanese: ["人は問いを立てることで深く学ぶ。", "答えを先に見ると、記憶に残りにくい。", "間をあけて思い出すと、長く覚えていられる。"] }]));
		await page.getByRole("tab", { name: /^Read/ }).click();
		await expect(page.getByRole("main")).toContainText("間をあけて思い出すと、長く覚えていられる。", { timeout: 30_000 });
		expect(network.blocked).toEqual([]);
	});
});
