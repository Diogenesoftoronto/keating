import { test, expect, type Guard } from '../fixtures/test';

/** The server says 404 for a share that does not exist, and Chromium writes every 404 to the console. */
function expectMissingShare(route: string, guard: Guard) {
  if (route === '/s/missing-id') guard.allow(/status of 404 \(Shared session not found\) \[\S+\/api\/share\/missing-id\]$/, 'the share asked for does not exist');
}

const routes = ['/', '/chat', '/labs/systems', '/live', '/usage', '/coming-up', '/bench', '/training-data', '/review', '/review/learning-profile', '/review/sessions/missing-id', '/usage/evolution/missing-id', '/u/did:plc:fixture', '/learn', '/learn/missing-id', '/courses', '/courses/join/bad-token', '/courses/missing-id', '/rooms', '/rooms/join/bad-token', '/rooms/missing-id', '/code', '/code/not a repository', '/s/missing-id', '/oauth/callback', '/notorganic/callback', '/not-a-route'];
for (const route of routes) {
  test(`route ${route} renders`, async ({ page, guard }) => {
    expectMissingShare(route, guard);
    await page.goto(route);
    await expect(page.locator('main:visible, h1:visible, h2:visible, [role="heading"]:visible').first()).toBeVisible();
  });
}

import { signIn } from '../fixtures/app';
for (const route of ['/courses', '/courses/join/bad-token', '/courses/missing-id', '/rooms', '/rooms/join/bad-token', '/rooms/missing-id', '/learn', '/learn/missing-id', '/review', '/review/sessions/missing-id']) {
  test(`signed-in route ${route} renders`, async ({ page }) => {
    await signIn(page);
    await page.goto(route);
    await expect(page.locator('main:visible, h1:visible, h2:visible, [role="heading"]:visible').first()).toBeVisible();
  });
}
for (const [route, heading] of [
  ['/learn/missing-id', /course not found|could not be opened/i],
  ['/review/sessions/missing-id', /review unavailable/i],
  ['/usage/evolution/missing-id', /evolution run unavailable/i],
  ['/s/missing-id', /shared session not found/i],
  ['/not-a-route', /this page isn.t here/i],
] as const) {
  test(`missing route ${route} explains the problem`, async ({ page, guard }) => {
    expectMissingShare(route, guard);
    await page.goto(route);
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  });
}
