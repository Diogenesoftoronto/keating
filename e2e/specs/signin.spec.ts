/** Matrix A1, A8: sign-in through NotOrganic (PKCE + DPoP) and sign-out. */
import { test, expect, composer } from "../fixtures/test";
import { DEFAULT_LESSON } from "../fixtures/authority";
import { reachComposer, send, signIn } from "../fixtures/app";
import { learnerBubbles } from "../fixtures/content-helpers";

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

	test("A8 signing out clears the session; the menu then offers sign-in", async ({ page }) => {
		await signIn(page, "/chat");
		await reachComposer(page);
		await page.getByRole("button", { name: "More menu" }).click();
		await page.getByRole("button", { name: "Sign out" }).click();
		// The menu may stay open after signing out (the item turns into "Sign in") or close; open it only if needed.
		const signInItem = page.getByRole("button", { name: "Sign in", exact: true });
		await expect(async () => {
			if (!(await signInItem.isVisible())) await page.getByRole("button", { name: "More menu" }).click();
			await expect(signInItem).toBeVisible({ timeout: 2_000 });
		}).toPass({ timeout: 15_000 });
		await page.reload();
		await page.getByRole("button", { name: "More menu" }).click();
		await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
	});
});

// A2.8 (K1 pin 3cdb939b): a session refresh must carry top-level email_verified: true. The access token lives
// 20 s and the client renews 15 s before expiry, so after ~6 s the next authenticated call renews first.
const LESSON_ASK = "Teach me to compare one half and three eighths. Ref refresh-heron.";
// Contract copy for a successful token or refresh response without the proof (K, cd3af181): the service
// retry wording or the email-confirmation-status wording, never "Confirm your email".
const PROOF_RECOVERY_COPY = /couldn.t verify your sign-in|Try again in a moment|couldn.t check your email confirmation status/i;
async function signInWithShortToken(page: import("@playwright/test").Page) {
	await signIn(page, "/chat");
	await reachComposer(page);
	// Let the short-lived token enter the client's refresh margin. Time-based by nature; no app signal exists.
	await page.waitForTimeout(6_000);
}

test.describe("session refresh", () => {
	test("A2.8 a refresh answered with email_verified: true renews the session and the lesson is delivered", async ({ page, authority }) => {
		authority.reset({ refresh: { accessTtlSeconds: 20 } });
		await signInWithShortToken(page);
		await send(page, LESSON_ASK);
		await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
		expect(authority.refreshes.length, "the client renewed the session").toBeGreaterThan(0);
		expect(authority.refreshes.every(r => r.status === 200 && r.verified), "every refresh answered with proof").toBe(true);
		expect(authority.exchanges, "no second sign-in").toBe(1);
	});

	test("A2.8 a 200 refresh without email_verified shows service retry copy and keeps the learner turn", async ({ page, authority }) => {
		authority.reset({ refresh: { accessTtlSeconds: 20, omitVerified: true } });
		await signInWithShortToken(page);
		await send(page, LESSON_ASK);
		await expect(page.getByText(PROOF_RECOVERY_COPY).first(), "proof-recovery copy").toBeVisible({ timeout: 60_000 });
		await expect(page.locator("body")).not.toContainText(/Confirm your email/i);
		expect(authority.refreshes.length, "the client attempted a refresh").toBeGreaterThan(0);
		expect(authority.refreshes.some(r => r.status === 200 && !r.verified)).toBe(true);
		expect(authority.callsFor("refresh-heron"), "no model call made with the unproven session").toHaveLength(0);
		await expect.poll(async () => (await learnerBubbles(page).filter({ hasText: "refresh-heron" }).count()) > 0
			|| (await composer(page).inputValue()).includes("refresh-heron"), { message: "the learner turn is kept (bubble or restored draft)" }).toBe(true);
	});

	// KQ-020 (K, pin bcce46e7): one unproven renewal in total, none after the copy, no inference, the session
	// dropped, the learner turn kept, and exactly one explicit "Sign in again". cd3af181 repeated the unproven
	// refresh 8 times in ~52 s, so this is expected to fail before bcce46e7.
	test("A2.8 a refresh without email_verified is not repeated and leaves one explicit Sign in again", async ({ page, authority }) => {
		authority.reset({ refresh: { accessTtlSeconds: 20, omitVerified: true } });
		await signInWithShortToken(page);
		await send(page, LESSON_ASK);
		await expect(page.getByText(PROOF_RECOVERY_COPY).first(), "proof-recovery copy").toBeVisible({ timeout: 60_000 });
		const shown = authority.refreshes.length;
		const copyAt = Date.now();
		// Watch for repeats for 30 s after the copy appears; a count, so a fixed window is the measure itself.
		await page.waitForTimeout(30_000);
		await test.info().attach("refreshes.json", { body: JSON.stringify(authority.refreshes, null, 2), contentType: "application/json" });
		expect(authority.refreshes.filter(r => r.status === 200 && !r.verified).length, "exactly one unproven renewal").toBe(1);
		expect(authority.refreshes.length - shown, "no renewal after the recovery copy is shown").toBe(0);
		expect(authority.callsFor("refresh-heron"), "no model call made with the unproven session").toHaveLength(0);
		// bcce46e7/28028002 keep one marker record `{unprovenRefresh: {issuer, owner, supportId?}}` (owner: a local non-secret login id) so the copy survives a reload
		// and other tabs; it must carry no token, expiry, return destination or scope (no account capability).
		const stored = await page.evaluate(() => localStorage.getItem("keating.notorganic.session"));
		await test.info().attach("stored-session-shape.json", { body: JSON.stringify(stored ? Object.keys(JSON.parse(stored)) : null), contentType: "application/json" });
		if (stored !== null) {
			const record = JSON.parse(stored) as Record<string, unknown>;
			expect(Object.keys(record), "only the unproven-refresh marker is stored").toEqual(["unprovenRefresh"]);
			expect(Object.keys(record.unprovenRefresh as object).every(key => ["issuer", "owner", "supportId"].includes(key)), "the marker holds only issuer, owner and supportId").toBe(true);
			expect(stored, "no token, expiry, return destination or scope is stored").not.toMatch(/token|expires|returnTo|scope|dpop/i);
		}
		// No active account capability: no account, wallet, inference, Jev or search call is made after the copy.
		const authenticatedAfter = authority.requests.filter(r => r.at > copyAt && /^\/v1\/(account|wallet|responses|chat\/completions|judgement|web\/search)/.test(r.path));
		expect(authenticatedAfter, "no authenticated call after the recovery copy").toEqual([]);
		await expect(page.getByRole("button", { name: "Sign in again", exact: true }), "one explicit Sign in again").toHaveCount(1);
		await expect.poll(async () => (await learnerBubbles(page).filter({ hasText: "refresh-heron" }).count()) > 0
			|| (await composer(page).inputValue()).includes("refresh-heron"), { message: "the learner turn is kept (bubble or restored draft)" }).toBe(true);
	});
});

// A11 (K, 2026-12-04): plain first Chat consent asks for the lesson scopes on /chat and on the hosted app's /;
// invite consent requires all three. The fixture grants what is asked, so Jev and Auto search then work (L4, W2).
const LESSON_SCOPES = ["infer:text", "web:search", "judgement:evaluate"];
test.describe("first Chat consent scopes", () => {
	for (const entry of ["/chat", "/"]) {
		test(`A11 plain sign-in from ${entry} requests infer:text, web:search and judgement:evaluate`, async ({ page, authority }) => {
			await signIn(page, entry);
			const scope = (authority.authorizations.at(-1)?.get("scope") ?? "").split(/\s+/);
			for (const wanted of LESSON_SCOPES) expect(scope, `authorize scope includes ${wanted}`).toContain(wanted);
		});
	}
	test("A11 invite consent requests infer:text, web:search and judgement:evaluate", async ({ page, authority }) => {
		authority.reset({ invite: "fixture-fractions" });
		await page.goto(`/notorganic/callback?${new URLSearchParams({ invite: "fixture-fractions", returnTo: "/chat" })}`);
		await page.getByRole("button", { name: "Continue with Not Organic" }).click();
		await page.waitForURL(url => url.pathname === "/chat", { timeout: 60_000 });
		const scope = (authority.authorizations.at(-1)?.get("scope") ?? "").split(/\s+/);
		for (const wanted of LESSON_SCOPES) expect(scope, `invite authorize scope includes ${wanted}`).toContain(wanted);
	});
});

// A12 (K, 2026-12-04): ordinary Chat requires infer:text; web:search and judgement:evaluate are optional if the
// learner refuses them at consent. The fixture grants everything else and answers 403 insufficient_scope to any
// Jev or search call made anyway.
test.describe("first Chat with optional scopes refused", () => {
	test("A12 refusing web:search and judgement:evaluate still delivers the first lesson", async ({ page, authority }) => {
		authority.reset({ refuseScopes: ["web:search", "judgement:evaluate"] });
		await signIn(page, "/chat");
		await reachComposer(page);
		await send(page, "Teach me to compare one half and three eighths. Ref scope-wren.");
		await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
		await expect(page.getByText(/This response did not finish/i)).toHaveCount(0);
		expect(authority.exchanges, "one sign-in, no forced re-consent").toBe(1);
		expect(authority.callsFor("scope-wren").length, "the lesson used inference").toBeGreaterThan(0);
		// Recorded, not required: whether the app still calls Jev or search without the scope.
		expect.soft(authority.judgementCalls.length, "Jev calls made without judgement:evaluate").toBe(0);
		expect.soft(authority.searchCalls.length, "search calls made without web:search").toBe(0);
	});
});
