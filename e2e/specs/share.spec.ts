/**
 * Lesson plan view and shared sessions (matrix S1–S3). The scripted model answers with an OpenUI
 * LearningSurface holding a StudyPlan; the chat renders it, and the learner shares it through the UI
 * to the local Nitro share store.
 */
import type { Browser, Page, TestInfo } from "@playwright/test";
import { test, expect, composer, replyBubbles, APP_URL, Guard } from "../fixtures/test";
import type { FixtureAuthority } from "../fixtures/authority";
import { reachComposer, settled, signIn } from "../fixtures/app";
import { sendButton } from "../fixtures/content-helpers";

const PLAN = "Developing the concept proposal";
const REF = "teal-heron";
const STEP = "Define the reader and the ask";

interface Surface { title: string; lead: string; overview: string; intro?: string }

function lessonReply({ title, lead, overview, intro }: Surface): string {
	return [
		"Here is a plan you can work through.",
		"",
		"```openui lifecycle=workspace id=concept-proposal-path",
		`root = LearningSurface([${intro ? "intro, " : ""}proposalPlan], ${JSON.stringify(title)}, ${JSON.stringify(lead)}, "workspace")`,
		...(intro ? [`intro = Explanation(${JSON.stringify(intro)})`] : []),
		`proposalPlan = StudyPlan("concept-proposal-path", ${JSON.stringify(PLAN)}, [`,
		`{ id: "audience", title: ${JSON.stringify(STEP)}, estimatedMinutes: 15 },`,
		`{ id: "thesis", title: "State the concept in a few sentences", dependsOn: ["audience"], estimatedMinutes: 20 }`,
		`], "workspace", ${JSON.stringify(overview)})`,
		"```",
	].join("\n");
}

/** Same title on the surface and the plan, with a second node beside the plan. */
const REPEATED: Surface = { title: PLAN, lead: "A short path from the early sketch to a clear proposal.", overview: "Times are estimates.", intro: "Write for one specific reader." };
/** A lesson with its own title and lead-in above the plan. */
const DISTINCT: Surface = { title: "Your next two weeks", lead: "We will turn the sketch into something a reviewer can approve.", overview: "Times are estimates.", intro: "Write for one specific reader." };
/** Only a plan under its own title, but with a lead-in that says something the plan overview does not. */
const SAME_TITLE_OWN_LEAD: Surface = { title: PLAN, lead: "We will turn the sketch into something a reviewer can approve.", overview: "Times are estimates." };

async function lesson(page: Page, authority: FixtureAuthority, surface: Surface) {
	authority.onModel(call => call.lastUserText.includes(REF), { text: lessonReply(surface) });
	await signIn(page);
	await reachComposer(page);
	await composer(page).fill(`Help me plan my writing. Ref ${REF}.`);
	await sendButton(page).click();
	await expect(page.getByText(STEP, { exact: true }).first()).toBeVisible({ timeout: 90_000 });
	await settled(page);
	// Scoped to the reply in the thread: the Materials panel that opens beside it holds its own copy.
	return replyBubbles(page).locator("[data-shared-openui-document]");
}

async function shareThroughUi(page: Page): Promise<string> {
	await page.getByRole("button", { name: "Share session", exact: true }).click();
	const sheet = page.getByRole("dialog", { name: "Share session" });
	await sheet.getByRole("checkbox", { name: /anyone with the link/i }).check();
	await sheet.getByRole("button", { name: "Share publicly" }).click();
	const link = sheet.getByRole("textbox", { name: "Read-only session link" });
	await expect(link).toHaveValue(/\/s\/[\w-]+$/, { timeout: 30_000 });
	return link.inputValue();
}

/**
 * Open the link as a stranger: a new context with no session or storage. The suite's guard watches
 * it, and it gets the same rule as the main context: nothing leaves except to the app under test.
 */
async function openSignedOut(browser: Browser, guard: Guard, url: string, testInfo: TestInfo) {
	const context = await browser.newContext({ serviceWorkers: "block" });
	const app = new URL(APP_URL).origin;
	const outside: string[] = [];
	await context.route("**/*", route => {
		const target = new URL(route.request().url());
		if (target.origin === app || target.protocol === "data:" || target.protocol === "blob:") return route.continue();
		if (/^fonts\.(googleapis|gstatic)\.com$/.test(target.hostname)) return route.fulfill({ status: 200, contentType: "text/css", body: "" });
		outside.push(target.origin + target.pathname);
		guard.blockedUrls.add(route.request().url());
		return route.abort("blockedbyclient");
	});
	await context.addInitScript(() => {
		window.addEventListener("unhandledrejection", event => console.error(`[e2e-unhandledrejection] ${String(event.reason)}`));
	});
	const page = await context.newPage();
	guard.attach(page);
	expect(new URL(url).origin).toBe(app);
	await page.goto(url);
	await expect(page.getByText("Read only").first()).toBeVisible({ timeout: 60_000 });
	return {
		page,
		close: async () => {
			await testInfo.attach("shared-page.txt", { body: await page.locator("body").innerText(), contentType: "text/plain" });
			await context.close();
			expect(outside.filter(entry => /notorganic\.info|openai\.com|anthropic\.com/.test(entry)), "live services").toEqual([]);
		},
	};
}

/** Visible occurrences of a phrase on the page, counted in its rendered text. */
const occurrences = async (page: Page, phrase: string) => (await page.locator("body").innerText()).toLowerCase().split(phrase.toLowerCase()).length - 1;

test.describe("lesson plan in the chat", () => {
	test("S2 chat: a plan beside other lesson content shows its title once, in the plan card", async ({ page, authority }) => {
		const surface = await lesson(page, authority, REPEATED);
		await expect(surface).toHaveCount(1);
		await expect(surface.getByText(REPEATED.intro!, { exact: true })).toBeVisible();
		await expect(surface.getByText(REPEATED.overview, { exact: true })).toBeVisible();
		await expect(surface.getByText(PLAN, { exact: true })).toHaveCount(1);
		// The distinct lead-in is not a repeat, so removing the duplicate title must not take it away.
		await expect(surface.getByText(REPEATED.lead, { exact: true })).toBeVisible();
	});

	test("S3 chat: a distinct lesson title and lead-in stay above the plan", async ({ page, authority }) => {
		const surface = await lesson(page, authority, DISTINCT);
		await expect(surface.getByRole("heading", { name: DISTINCT.title })).toBeVisible();
		await expect(surface.getByText(DISTINCT.lead, { exact: true })).toBeVisible();
		await expect(surface.getByText(PLAN, { exact: true })).toHaveCount(1);
	});

	test("S3 chat: under the plan's own title, a lead-in with different wording is not hidden", async ({ page, authority }) => {
		const surface = await lesson(page, authority, SAME_TITLE_OWN_LEAD);
		await expect(surface.getByText(PLAN, { exact: true })).toHaveCount(1);
		await expect(surface.getByText(SAME_TITLE_OWN_LEAD.overview, { exact: true })).toBeVisible();
		await expect(surface.getByText(SAME_TITLE_OWN_LEAD.lead, { exact: true })).toBeVisible();
	});
});

test.describe("shared lesson page", () => {
	test("S1 a shared lesson opens signed out from the share server", async ({ page, authority, browser, guard, network }, testInfo) => {
		await lesson(page, authority, DISTINCT);
		const url = await shareThroughUi(page);
		expect(network.appApi.some(request => request.method === "POST" && request.path === "/api/share")).toBe(true);
		const shared = await openSignedOut(browser, guard, url, testInfo);
		await expect(shared.page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(shared.page.getByText("Here is a plan you can work through.")).toBeVisible();
		await expect(shared.page.getByText(REF, { exact: false }).first()).toBeVisible();
		await shared.close();
	});

	test("S2 shared page: the plan appears exactly once", async ({ page, authority, browser, guard }, testInfo) => {
		await lesson(page, authority, REPEATED);
		const shared = await openSignedOut(browser, guard, await shareThroughUi(page), testInfo);
		await expect(shared.page.getByText("Here is a plan you can work through.")).toBeVisible();
		await expect(shared.page.getByText(PLAN, { exact: true }).first()).toBeVisible();
		expect(await occurrences(shared.page, PLAN), "times the plan title is on the shared page").toBe(1);
		await shared.close();
	});

	test("S3 shared page: a distinct lesson title and lead-in are shown with the plan", async ({ page, authority, browser, guard }, testInfo) => {
		await lesson(page, authority, DISTINCT);
		const shared = await openSignedOut(browser, guard, await shareThroughUi(page), testInfo);
		await expect(shared.page.getByText(PLAN, { exact: true }).first()).toBeVisible();
		expect.soft(await occurrences(shared.page, PLAN), "times the plan title is on the shared page").toBe(1);
		await expect.soft(shared.page.getByText(DISTINCT.title, { exact: false }).first(), "distinct lesson title").toBeVisible({ timeout: 5_000 });
		await expect.soft(shared.page.getByText(DISTINCT.lead, { exact: false }).first(), "distinct lesson lead-in").toBeVisible({ timeout: 5_000 });
		await shared.close();
	});
});
