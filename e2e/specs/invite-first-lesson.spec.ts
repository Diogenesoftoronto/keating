/**
 * Matrix A2, A3, A7, L1 in fixture mode. Mirrors K's connected driver
 * (handoff/keating-launch web/scripts/invite-lesson-browser.ts, owned by K, used for the connected run on mist)
 * so the base-versus-candidate matrix has a browser row for the whole invite path. Contract v2 §2.1–2.2.
 */
import { test, expect } from "../fixtures/test";
import { DEFAULT_LESSON } from "../fixtures/authority";
import { reachComposer, replyBubbles, send, settled } from "../fixtures/app";

const INVITE = "fixture-fractions";
const RETURN_TO = "/chat?fixture=invite";

test("A2/A3/A7/L1 fresh invitee confirms email in a new tab, returns with the invite and gets one lesson without choosing a model", async ({ page, context, authority }) => {
	authority.reset({ emailConfirmed: false, invite: INVITE });
	await page.goto(`/notorganic/callback?${new URLSearchParams({ invite: INVITE, returnTo: RETURN_TO })}`);
	// A3: Keating explains what the invite unlocks and that email confirmation may be needed.
	await expect(page.locator("main")).toContainText(/invite gives you access/i);
	await expect(page.locator("main")).toContainText(/confirm/i);
	await page.getByRole("button", { name: "Continue with Not Organic" }).click();
	await expect(page.getByRole("heading", { name: "Confirm your email to get started." })).toBeVisible();

	const signup = authority.authorizations[0];
	expect(signup.get("invite")).toBe(INVITE);
	expect(signup.get("app")).toBe("keating");
	expect(signup.get("prompt")).toBe("create");
	const returnTo = new URL(signup.get("return_to")!);
	expect(returnTo.pathname).toBe("/notorganic/callback");
	expect(returnTo.searchParams.get("returnTo")).toBe(RETURN_TO);

	// Confirmation link opened in a fresh tab (no PKCE state from the first tab).
	const confirmed = await context.newPage();
	await confirmed.goto(`${authority.publicOrigin}/confirm`);
	await expect(confirmed.locator("main")).toContainText(/Return to Keating|invite will carry over/i);
	await confirmed.getByRole("button", { name: "Continue to Keating" }).click();
	await confirmed.waitForURL(url => url.pathname === "/chat");
	const second = authority.authorizations.at(-1)!;
	expect(second.get("invite")).toBe(INVITE);
	expect(second.has("prompt")).toBe(false);

	await reachComposer(confirmed);
	// L1: no model choice offered or needed.
	await expect(confirmed.getByRole("button", { name: /Change model/ })).toHaveCount(0);
	const before = await replyBubbles(confirmed).count();
	await send(confirmed, "Teach me to compare one half and three eighths, then give me a practice question.");
	await expect(confirmed.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
	await settled(confirmed);
	await expect(replyBubbles(confirmed)).toHaveCount(before + 1);
	expect(authority.exchanges).toBe(1);
	expect(authority.judgementCalls.length).toBeGreaterThan(0);

	// A7: reopening the confirmation link does not redeem twice (fixture counter; the real guarantee is NotOrganic's).
	const replay = await context.newPage();
	await replay.goto(`${authority.publicOrigin}/confirm`);
	expect(authority.redemptions).toBe(1);
});
