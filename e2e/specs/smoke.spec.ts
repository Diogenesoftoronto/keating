import { test, expect } from "../fixtures/test";
import { DEFAULT_LESSON } from "../fixtures/authority";
import { reachComposer, replyBubbles, send, settled, signIn } from "../fixtures/app";

test.describe("smoke", () => {
	test("landing page renders without console errors", async ({ page }) => {
		await page.goto("/");
		await expect(page.locator("body")).toBeVisible();
		await page.waitForLoadState("networkidle");
	});

	test("signed-in learner gets one lesson reply from the scripted model", async ({ page, authority }) => {
		await signIn(page);
		await reachComposer(page);
		const before = await replyBubbles(page).count();
		await send(page, "Teach me to compare one half and three eighths, then give me a practice question.");
		await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toHaveCount(1, { timeout: 90_000 });
		await settled(page);
		await expect(replyBubbles(page)).toHaveCount(before + 1);
		expect(authority.callsFor("compare one half").length).toBeGreaterThan(0);
	});
});
