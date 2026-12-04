import { test, expect } from '../fixtures/test';
import { DEFAULT_LESSON } from '../fixtures/authority';
import { signIn, reachComposer, send, replyBubbles, settled } from '../fixtures/app';

test('first lesson fits the phone viewport', async ({ page }) => {
  await signIn(page);
  const box = await reachComposer(page);
  const before = await replyBubbles(page).count();
  await send(page, 'Teach me to compare one half and three eighths.');
  await expect(page.getByText(DEFAULT_LESSON, { exact: true })).toBeVisible({ timeout: 90000 });
  await settled(page);
  await expect(replyBubbles(page)).toHaveCount(before + 1);
  const button = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(box).toBeVisible();
  await expect(button).toBeVisible();
  const a = await box.boundingBox();
  const b = await button.boundingBox();
  expect(a && b).toBeTruthy();
  expect(a!.x + a!.width <= b!.x || b!.x + b!.width <= a!.x || a!.y + a!.height <= b!.y || b!.y + b!.height <= a!.y).toBe(true);
  expect(b!.x + b!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
