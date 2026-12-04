/** Matrix A1, A8: sign-in through NotOrganic (PKCE + DPoP) and sign-out. */
import { test, expect } from "../fixtures/test";
import { reachComposer, signIn } from "../fixtures/app";

test.describe("sign-in", () => {
	test("A1 sign-in completes one PKCE exchange and returns to chat with a DPoP session", async ({ page, authority }) => {
		await signIn(page, "/chat");
		await expect(page).toHaveURL(/\/chat/);
		await reachComposer(page);
		expect(authority.exchanges).toBe(1);
		const authorize = authority.authorizations.at(-1)!;
		expect(authorize.get("code_challenge_method")).toBe("S256");
		expect(authorize.get("code_challenge")).toBeTruthy();
		expect(authorize.get("state")).toBeTruthy();
		// The authority asserts a DPoP proof on every authenticated call (fixture failures fail the test).
		expect(authority.requests.some(r => r.path === "/v1/account" || r.path === "/v1/models" || r.path === "/v1/wallet")).toBe(true);
	});

	test("A1 callback replay with a used code does not sign in twice", async ({ page, authority }) => {
		await signIn(page, "/chat");
		await reachComposer(page);
		await page.goto("/notorganic/callback?code=fixture-code-replayed&state=stale");
		await expect(page.getByRole("heading", { name: /reconnect|sign/i })).toBeVisible();
		expect(authority.exchanges).toBe(1);
	});

	test("A8 log out clears the session; the menu then offers sign-in", async ({ page }) => {
		await signIn(page, "/chat");
		await reachComposer(page);
		await page.getByRole("button", { name: "More menu" }).click();
		await page.getByRole("button", { name: "Log out" }).click();
		await page.getByRole("button", { name: "More menu" }).click().catch(() => undefined);
		await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
		await page.reload();
		await page.getByRole("button", { name: "More menu" }).click();
		await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
	});
});
