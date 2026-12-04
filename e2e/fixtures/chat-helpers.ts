import type { Page } from "@playwright/test";
import { expect } from "./test";
import { reachComposer, replyBubbles, send, settled, signIn } from "./app";
import type { FixtureAuthority, ModelCall } from "./authority";

export const lesson = "Teach me to compare one half and three eighths, then give me a practice question.";
export const nextQuestion = "How would that work for fifths?";
export const partial = "Both fractions can be written in eighths.";
export async function start(page: Page) {
	await signIn(page);
	await reachComposer(page);
}
export function learnerCall(call: ModelCall) {
	return call.lastUserText.trimEnd().endsWith(lesson);
}
export async function oneAnswer(page: Page, answer: string, timeout = 30_000) {
	await expect(replyBubbles(page).filter({ hasText: answer })).toHaveCount(1, {timeout});
	await settled(page);
	await expect(replyBubbles(page)).toHaveCount(1);
}
export async function nextHistory(page: Page, authority: FixtureAuthority) {
	await send(page, nextQuestion);
	const next = () => authority.modelCalls.find(c => c.lastUserText.trimEnd().endsWith(nextQuestion));
	await expect.poll(() => Boolean(next())).toBe(true);
	const body = JSON.parse(next()!.raw);
	return JSON.stringify((body.input ?? body.messages).filter((m: {role?: string}) => m.role === "assistant"));
}

/** Exercise reviewer-dependent paths independently of fresh-account scope defaults (L4). */
export async function enableHostedReview(page: Page) {
	await page.goto("/chat?settings=models.checking");
	const grant = page.getByRole("button", { name: "Authorize judgement access" });
	const connected = page.getByText("Not Organic judgement access is connected.", {exact: true});
	await grant.or(connected).waitFor();
	if (await grant.isVisible()) await grant.click();
	await expect(connected).toBeVisible();
	await page.goto("/chat");
	await reachComposer(page);
}
