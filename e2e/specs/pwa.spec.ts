import { test, expect } from '../fixtures/test';

test.use({ serviceWorkers: 'allow' });

test('manifest and service worker provide a cached app shell', async ({ page }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBeTruthy();
  const manifest = await page.evaluate(async url => (await fetch(url!)).json(), href);
  expect(manifest.name).toBeTruthy();
  expect(manifest.start_url).toBeTruthy();
  expect(['standalone', 'fullscreen', 'minimal-ui']).toContain(manifest.display);
  expect(manifest.icons.length).toBeGreaterThan(0);
  const cached = await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    const urls = (await Promise.all(keys.map(async key => (await (await caches.open(key)).keys()).map(r => new URL(r.url).pathname)))).flat();
    return urls;
  });
  expect(cached.some(url => url === '/' || url.endsWith('/index.html'))).toBe(true);
});

test('offline chat reload shows an app shell or offline screen', async ({ page, context }) => {
  await page.goto('/chat');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.locator('main:visible, h1:visible, h2:visible').first()).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test('a changed service worker activates an update', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  let intercepted = false;
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.route('**/sw.js', async route => {
    intercepted = true;
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\n/* QA update */\n' });
  });
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    (window as unknown as { qaOldWorker: ServiceWorker | null }).qaOldWorker = registration.active;
    await registration.update();
  });
  expect(intercepted, 'browser must intercept the service worker update request').toBe(true);
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const old = (window as unknown as { qaOldWorker: ServiceWorker | null }).qaOldWorker;
    return registration.active !== old || !!registration.waiting;
  }), { timeout: 15000 }).toBe(true);
  await expect.poll(async () => navigations > 0 || await page.getByRole('button', { name: /refresh|reload|update/i }).isVisible(), { timeout: 15000 }).toBe(true);
});
