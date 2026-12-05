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

// K1 review (K, 2026-12-04): reopening an already accepted confirmation link. The client keeps a local record that
// the invite was redeemed, so "Continue to Keating" must end in local recovery (no new authorization carrying the
// invite); "Sign in without this invite" reaches the original safe route with no invite in the next authorization;
// "Enter another invite" is a fresh blank form.
const ALREADY_USED = /already been used|already used/i;
async function acceptInvite(page: import("@playwright/test").Page, context: import("@playwright/test").BrowserContext, authority: import("../fixtures/authority").FixtureAuthority) {
	authority.reset({ emailConfirmed: false, invite: INVITE });
	await page.goto(`/notorganic/callback?${new URLSearchParams({ invite: INVITE, returnTo: RETURN_TO })}`);
	await page.getByRole("button", { name: "Continue with Not Organic" }).click();
	await expect(page.getByRole("heading", { name: "Confirm your email to get started." })).toBeVisible();
	const confirmed = await context.newPage();
	// The confirmation link lands on the sign-in return with the invite and `confirmed=1`. Since 61dec288 the app takes
	// those values off the address as it loads, so the link is the address the browser arrived at, not the one shown.
	const arrival = confirmed.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).pathname === "/notorganic/callback");
	await confirmed.goto(`${authority.publicOrigin}/confirm`);
	await expect(confirmed.getByRole("button", { name: "Continue to Keating" })).toBeVisible();
	const link = (await arrival).url();
	expect(new URL(link).searchParams.get("confirmed"), "the confirmation link carries its one-time values").toBe("1");
	await confirmed.getByRole("button", { name: "Continue to Keating" }).click();
	await confirmed.waitForURL(url => url.pathname === "/chat");
	await reachComposer(confirmed);
	expect(authority.exchanges, "the invite was accepted once").toBe(1);
	return link;
}
async function reopenAndContinue(context: import("@playwright/test").BrowserContext, authority: import("../fixtures/authority").FixtureAuthority, link: string) {
	const tab = await context.newPage();
	const before = authority.authorizations.length;
	await tab.goto(link);
	await tab.getByRole("button", { name: "Continue to Keating" }).click();
	await expect(tab.getByText(ALREADY_USED).first(), "local recovery for an invite this browser already redeemed").toBeVisible({ timeout: 15_000 });
	const sent = authority.authorizations.slice(before);
	expect(sent.filter(params => params.get("invite") === INVITE), "no new authorization carrying the redeemed invite").toEqual([]);
	return { tab, before };
}
const action = (page: import("@playwright/test").Page, name: string) =>
	page.getByRole("button", { name, exact: true }).or(page.getByRole("link", { name, exact: true }));

test("A7b reopened accepted confirmation link: Continue recovers locally; Sign in without this invite returns to the original route with no invite", async ({ page, context, authority }) => {
	const link = await acceptInvite(page, context, authority);
	const { tab, before } = await reopenAndContinue(context, authority, link);
	expect(authority.authorizations.length, "Continue made no authorization request at all").toBe(before);
	// The next sign-in carries no invite, so the fixture stops requiring one.
	authority.options.invite = undefined;
	await action(tab, "Sign in without this invite").click();
	await tab.waitForURL(url => url.pathname === "/chat" && url.searchParams.get("fixture") === "invite", { timeout: 60_000 });
	const next = authority.authorizations.slice(before);
	expect(next.length, "one authorization for the plain sign-in").toBe(1);
	expect(next[0].has("invite"), "no invite in the next authorization").toBe(false);
	// An ordinary sign-in's return_to is app-relative, so resolve it against the page.
	const returnAddress = new URL(next[0].get("return_to") ?? next[0].get("redirect_uri") ?? "/", tab.url());
	expect(returnAddress.searchParams.get("invite"), "no invite in the return address").toBeNull();
	expect(returnAddress.href, "the redeemed invite is not in the return address").not.toContain(INVITE);
	// On 81049424 the plain sign-in sends `return_to=/chat`; the original route itself is kept locally and is
	// checked by the landing above. The return address must stay on this app.
	expect(returnAddress.origin, "the return address stays on the app").toBe(new URL(tab.url()).origin);
	const raw = next[0].get("return_to");
	if (raw !== null && !/^https?:/.test(raw)) expect(raw, "an app-relative return_to is a plain path").toMatch(/^\/(?!\/)/);
	await reachComposer(tab);
	await expect(tab.getByText(ALREADY_USED)).toHaveCount(0);
});

test("A7b reopened accepted confirmation link: Enter another invite is a fresh blank form", async ({ page, context, authority }) => {
	const link = await acceptInvite(page, context, authority);
	const { tab, before } = await reopenAndContinue(context, authority, link);
	await action(tab, "Enter another invite").click();
	await expect(tab.getByRole("heading", { name: "Use your Keating invite" })).toBeVisible();
	await expect(tab.getByRole("textbox", { name: "Invite code" }), "the form starts blank").toHaveValue("");
	await expect(tab.getByRole("button", { name: "Continue with Not Organic" })).toBeDisabled();
	expect(tab.url(), "the redeemed invite is not carried in the form's address").not.toContain(INVITE);
	expect(authority.authorizations.length, "no authorization from opening the form").toBe(before);
});
