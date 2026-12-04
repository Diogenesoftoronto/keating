/**
 * Matrix A4, A5, A6 (handoff: make the path from invite to access explicit; contract v2 §2.3).
 * Each NotOrganic error code must reach the learner as its own message, never collapsed into the
 * generic "sign-in was not approved" / "could not finish sign-in" strings the base shows (audit §2).
 * Expected copy is K's candidate wording (web/src/notorganic-provider/authorization-contract.ts).
 */
import { test, expect } from "../fixtures/test";
import { reachComposer, send, signIn } from "../fixtures/app";

const GENERIC = /sign-in was not approved|could not finish sign-in/i;

const callbackCases: Array<{ id: string; code: string; copy: RegExp; not?: RegExp }> = [
	{ id: "A4", code: "email_not_verified", copy: /Confirm your email to get started/, not: /invite|credit|wallet/i },
	{ id: "A5", code: "verification_unknown", copy: /couldn.t check your email confirmation/i, not: /invite code is invalid|Confirm your email/i },
	{ id: "A5", code: "invite_invalid", copy: /invite code is invalid/i, not: /Confirm your email/i },
	{ id: "A5", code: "invite_expired", copy: /invite has expired/i, not: /Confirm your email/i },
	{ id: "A5", code: "invite_already_redeemed", copy: /already used by another account/i, not: /Confirm your email/i },
];

test.describe("sign-in errors at the callback", () => {
	for (const c of callbackCases) {
		test(`${c.id} ${c.code} is shown as its own message`, async ({ page, authority }) => {
			authority.reset({ authorizeError: c.code });
			await page.goto("/notorganic/callback?returnTo=%2Fchat");
			await page.getByRole("button", { name: /Try sign-in again|Continue with Not Organic/ }).first().click();
			await page.waitForURL(/\/notorganic\/callback\?.*error=/);
			const alert = page.locator("main");
			await expect(alert).toContainText(c.copy);
			await expect(alert).not.toContainText(GENERIC);
			if (c.not) await expect(alert).not.toContainText(c.not);
			// Contract v2: the support id reaches the learner so support can correlate.
			await expect(alert).toContainText(/Support reference sup_fixture_/);
			expect(authority.exchanges).toBe(0);
		});
	}
});

const tokenCases: Array<{ id: string; status: number; code: string; category: string; copy: RegExp }> = [
	{ id: "A6", status: 403, code: "email_not_verified", category: "verification", copy: /Confirm your email to get started/ },
	{ id: "A6", status: 503, code: "verification_unknown", category: "readiness", copy: /couldn.t check your email confirmation/i },
	{ id: "A6", status: 401, code: "invalid_authorization", category: "auth", copy: /expired or was rejected/i },
	{ id: "A6", status: 429, code: "rate_limited", category: "limits", copy: /too many requests/i },
];

test.describe("sign-in errors at the token exchange", () => {
	for (const c of tokenCases) {
		test(`${c.id} token ${c.status} ${c.code} is shown as its own message`, async ({ page, authority }) => {
			authority.reset({ tokenError: { status: c.status, code: c.code, category: c.category } });
			await page.goto("/notorganic/callback?returnTo=%2Fchat");
			await page.getByRole("button", { name: /Try sign-in again|Continue with Not Organic/ }).first().click();
			await page.waitForURL(/\/notorganic\/callback\?.*code=/);
			const main = page.locator("main");
			await expect(main).toContainText(c.copy, { timeout: 30_000 });
			await expect(main).not.toContainText(GENERIC);
		});
	}
});

test.describe("gateway errors during a lesson", () => {
	test("A6 wallet 402 on the tutor call is a credit message, not a sign-in or invite error", async ({ page, authority }) => {
		await signIn(page, "/chat");
		await reachComposer(page);
		authority.onModel(() => true, { status: 402, errorBody: { error: { code: "insufficient_funds", category: "wallet", operation: "responses.create",
			app: "keating", accountId: "did:plc:fixture", supportId: "sup_fixture_wallet" }, code: "insufficient_funds" } });
		await send(page, "Teach me to compare one half and three eighths.");
		await expect(page.getByText(/credit|wallet|balance/i).first()).toBeVisible({ timeout: 60_000 });
		await expect(page.locator("body")).not.toContainText(/invite code is invalid|Confirm your email/i);
	});

	test("A6 upstream provider billing 502 is not shown as the learner's wallet problem", async ({ page, authority }) => {
		await signIn(page, "/chat");
		await reachComposer(page);
		authority.onModel(() => true, { status: 502, errorBody: { error: { code: "provider_billing_error", category: "provider_billing", app: "keating",
			supportId: "sup_fixture_upstream" }, code: "provider_billing_error" } });
		await send(page, "Teach me to compare one half and three eighths.");
		await expect(page.getByText(/provider|try again/i).first()).toBeVisible({ timeout: 60_000 });
		await expect(page.locator("body")).not.toContainText(/doesn.t have enough credit|Add Keating credits/i);
	});
});
