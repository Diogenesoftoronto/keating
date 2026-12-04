import { test, expect } from '../fixtures/test';

const routes = ['/', '/chat', '/labs/systems', '/live', '/usage', '/coming-up', '/bench', '/training-data', '/review', '/review/learning-profile', '/review/sessions/missing-id', '/usage/evolution/missing-id', '/u/did:plc:fixture', '/learn', '/learn/missing-id', '/courses', '/courses/join/bad-token', '/courses/missing-id', '/rooms', '/rooms/join/bad-token', '/rooms/missing-id', '/s/missing-id', '/oauth/callback', '/notorganic/callback', '/not-a-route'];
for (const route of routes) {
  test(`route ${route} renders`, async ({ page }) => {
    await page.goto(route);
    await expect(page.locator('main:visible, h1:visible, h2:visible').first()).toBeVisible();
  });
}
