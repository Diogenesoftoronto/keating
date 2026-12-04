/** Page helpers shared by the specs. Keep selectors role- or label-based so they survive restyling. */
import type { Page } from "@playwright/test";
import { expect, composer, replyBubbles } from "./test";

/**
 * Sign in through the fixture authority without an invite. Works on the base (callback error →
 * "Try sign-in again") and on candidates that add a "Continue with Not Organic" step.
 * Ends on `returnTo` (default /chat) with a DPoP session in the browser. `origin` signs in on another
 * origin that serves the app (the deploy proxy); set `authority.appOrigin` to it too.
 */
export async function signIn(page: Page, returnTo = "/chat", origin = "") {
	await page.goto(`${origin}/notorganic/callback?returnTo=${encodeURIComponent(returnTo)}`);
	const start = page.getByRole("button", { name: /Continue with Not Organic|Try sign-in again|Sign in/i }).first();
	await start.waitFor({ timeout: 30_000 });
	await start.click();
	await page.waitForURL(url => !url.pathname.startsWith("/notorganic/callback"), { timeout: 60_000 });
}

/** Dismiss first-run onboarding if it shows, and wait for the composer. */
export async function reachComposer(page: Page) {
	const skip = page.getByRole("button", { name: "Go straight to chat" });
	const box = composer(page);
	await skip.or(box).first().waitFor({ timeout: 60_000 });
	if (await skip.isVisible()) await skip.click();
	await box.waitFor({ timeout: 60_000 });
	return box;
}

export async function send(page: Page, text: string) {
	const box = composer(page);
	await box.fill(text);
	await page.getByRole("button", { name: "Send message", exact: true }).click();
}

/** Wait until no reply is generating. */
export async function settled(page: Page, timeout = 90_000) {
	await expect(page.getByRole("button", { name: "Stop generating" })).toBeHidden({ timeout });
}

export { replyBubbles, composer };
