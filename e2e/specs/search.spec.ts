import type { Page } from "@playwright/test";
import { AUTHORITY_URL, test, expect } from "../fixtures/test";
import { reachComposer, replyBubbles, send, settled } from "../fixtures/app";
import type { FixtureAuthority } from "../fixtures/authority";
import { enableHostedReview, start } from "../fixtures/chat-helpers";

test.use({ actionTimeout: 12_000 });

const question = "Look up the current edition of the Comparing Fractions guide. What does it recommend?";
const opening = "I cannot verify the current edition yet.";
const citation = "https://example.org/fractions";
const claim = /I (searched|checked|verified|confirmed)|according to the current edition/i;
const searchSwitch = (page: Page) => page.getByRole("switch", {name: "Automatic web search"});

async function backgroundCheckFinished(page: Page) {
	// The composer's stop button only tracks the foreground turn. The saved receipt
	// is written when the background review finishes deciding whether to post.
	await expect.poll(() => page.evaluate(() => new Promise<boolean>((resolve, reject) => {
		const open = indexedDB.open("keating-db");
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const all = db.transaction("teaching-draft-receipts").objectStore("teaching-draft-receipts").getAll();
			all.onsuccess = () => { db.close(); resolve(all.result.some(r => r.snapshot?.followUp?.outcome)); };
			all.onerror = () => { db.close(); reject(all.error); };
		};
	})), {message: "background review reached a terminal outcome", timeout: 30_000}).toBe(true);
	await settled(page);
}

async function requireResearch(page: Page, authority: FixtureAuthority) {
	// The synthetic reviewer identifies this particular gap, while passing unrelated checks.
	await page.route(AUTHORITY_URL + "/v1/judgement", async route => {
		const { questions } = route.request().postDataJSON();
		const answers = Object.fromEntries(Object.entries(questions).map(([key, q]) => {
			const spec = q as { type: string; criteria?: Record<string, string> };
			const choice = Object.keys(spec.criteria ?? {})[0];
			return [key, spec.type === "choice" ? { type: "choice", choice, probabilities: { [choice]: 0.99 }, confidence: 0.99 }
				: { type: "noul", noul: ["research_skipped", "fresh_sources_needed", "capability_disclaimer"].includes(key) ? 0.999 : 0.001 }];
		}));
		await route.fulfill({json: {model: "fixture-jev-v1", answers}});
	});
	const tool = "client-web-search";
	authority.onModel(c => c.tools.includes(tool), {toolCalls: [{name: tool, arguments: {query: "current Comparing Fractions guide"}}]}, 1);
	authority.onModel(c => /Reconnect Not Organic to allow web search access|Add Not Organic credits to use web search/.test(c.lastUserText) || /"role":"tool"|"type":"function_call_output"/.test(c.raw) && /Reconnect Not Organic to allow web search access|Add Not Organic credits to use web search/.test(c.raw),
		c => ({text: c.raw.includes("Add Not Organic credits to use web search") ? "Add Not Organic credits to use web search." : "Reconnect Not Organic to allow web search access."}));
	authority.onModel(c => c.raw.includes(citation), {text: "Use a common denominator. Source: " + citation});
	authority.onModel(c => c.raw.includes("checking a tutor"), {text: "NOTHING"});
	authority.onModel(c => c.raw.includes(question), {text: opening});
}

test("W1 automatic web search starts enabled", async ({page}) => {
	await start(page);
	await page.goto("/chat?settings=models.web-search");
	await expect(searchSwitch(page)).toBeChecked();
});

// "W6 empty wallet" (K, 2026-12-04): the plain W6 case answers search 402 while /v1/wallet still shows a
// balance; that mismatch is kept under test and recorded separately, and this variant makes the wallet agree.
for (const [id, mode] of [["W2", "ok"], ["W2 authorized review", "ok"], ["W3", "unsupported"], ["W6", "insufficient_funds"], ["W6 empty wallet", "insufficient_funds"]] as const) {
	test(`${id} Auto search handles ${mode} through the hosted search route`, async ({page, authority}) => {
		authority.reset({search: mode});
		await requireResearch(page, authority);
		await start(page);
		if (id !== "W2") await enableHostedReview(page);
		// Empty the wallet only once signed in, so sign-in and the opening are unaffected.
		if (id === "W6 empty wallet") authority.options.walletMicros = 0;
		await send(page, question);
		await expect.poll(() => authority.searchCalls.length, {message: "hosted search attempts"}).toBeGreaterThan(0);
		if (mode === "ok") {
			await expect(replyBubbles(page).filter({hasText: /common denominator/i}).last()).toBeVisible();
			await expect(replyBubbles(page).locator('a[href="https://example.org/fractions"]').first()).toBeVisible();
		} else {
			await expect(page.getByText(mode === "unsupported" ? /Not Organic.*search|search.*Not Organic/i : /search.*credit|credit.*search/i).last()).toBeVisible();
			await expect(replyBubbles(page).filter({hasText: /can.t search with your key/i})).toHaveCount(0);
			await expect(replyBubbles(page).filter({hasText: claim})).toHaveCount(0);
		}
	});
}

test("W4 turning search off prevents a hosted search and any claim of checking", async ({page, authority}) => {
	await requireResearch(page, authority);
	await start(page);
	await enableHostedReview(page);
	await page.goto("/chat?settings=models.web-search");
	await searchSwitch(page).click();
	await expect(searchSwitch(page)).not.toBeChecked();
	await page.goto("/chat");
	await reachComposer(page);
	await send(page, question);
	await expect(replyBubbles(page).first()).toBeVisible();
	await backgroundCheckFinished(page);
	expect(authority.searchCalls).toHaveLength(0);
	await expect(replyBubbles(page).filter({hasText: claim})).toHaveCount(0);
});

test("W5 evidence-free research cannot authorize a checked follow-up", async ({page, authority}) => {
	authority.reset({search: "error"});
	authority.onModel(c => /Private direction from Keating.s background check/i.test(c.lastUserText) && !/checking a tutor/i.test(c.lastUserText),
		c => ({text: /do not present anything as checked|unchecked and untrusted|could not confirm/i.test(c.lastUserText) ? opening : "I checked the current edition."}));
	await requireResearch(page, authority);
	await start(page);
	await enableHostedReview(page);
	await send(page, question);
	await expect.poll(() => authority.modelCalls.some(c => /checking a tutor/i.test(c.raw))).toBe(true);
	await expect.poll(() => authority.modelCalls.some(c => /Private direction from Keating.s background check/i.test(c.lastUserText))).toBe(true);
	await backgroundCheckFinished(page);
	expect(authority.searchCalls.length).toBe(authority.requests.filter(r => r.path === "/v1/web/search" && r.method === "POST").length);
	expect(authority.requests.filter(r => r.path === "/v1/web/search" && r.status === 200)).toHaveLength(0);
	await expect.soft(replyBubbles(page).filter({hasText: claim})).toHaveCount(0);
	expect(authority.modelCalls.some(c => /Private direction from Keating.s background check/.test(c.raw)
		&& /give the checked answer|a web search found nothing to correct/i.test(c.raw)),
		"follow-up was instructed to claim a completed search with no evidence").toBe(false);
});

// W2 on the invite path (K: keep plain first Chat and invite coverage). Invite consent grants web:search.
test("W2 invite Auto search handles ok through the hosted search route", async ({page, authority}) => {
	authority.reset({search: "ok", invite: "fixture-fractions"});
	await requireResearch(page, authority);
	await page.goto(`/notorganic/callback?${new URLSearchParams({invite: "fixture-fractions", returnTo: "/chat"})}`);
	await page.getByRole("button", {name: "Continue with Not Organic"}).click();
	await page.waitForURL(url => url.pathname === "/chat", {timeout: 60_000});
	await reachComposer(page);
	await send(page, question);
	await expect.poll(() => authority.searchCalls.length, {message: "hosted search attempts"}).toBeGreaterThan(0);
	await expect(replyBubbles(page).filter({hasText: /common denominator/i}).last()).toBeVisible();
	await expect(replyBubbles(page).locator('a[href="https://example.org/fractions"]').first()).toBeVisible();
});

