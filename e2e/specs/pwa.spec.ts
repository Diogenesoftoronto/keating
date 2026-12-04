import type { BrowserContext, Page } from '@playwright/test';
import { test as base, expect, APP_URL } from '../fixtures/test';
import { reachComposer } from '../fixtures/app';
import { startDeployProxy, NEW_ASSETS } from '../support/deploy-proxy';

// `release` is the app behind a proxy that can deploy a second build mid-session (support/deploy-proxy.ts).
const test = base.extend<{ release: Awaited<ReturnType<typeof startDeployProxy>> }>({
  release: async ({ context, network }, use) => {
    void network;
    const release = await startDeployProxy(APP_URL);
    await context.route(`${release.origin}/**`, route => route.continue());
    await use(release);
    await release.close();
  },
});

test.use({ serviceWorkers: 'allow' });

/** Paths held by the service worker's precache. */
const precached = (page: Page) => page.evaluate(async () => {
  const name = (await caches.keys()).find(key => key.includes('precache'));
  return name ? (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname) : [];
});
const deployVersion = (page: Page) => page.evaluate(() => document.querySelector('meta[name="qa-deploy"]')?.getAttribute('content') ?? 'v1');
async function controlled(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await expect.poll(async () => (await precached(page)).some(path => path.startsWith('/assets/'))).toBe(true);
}
const newWorkerInstalled = (page: Page, path: string) => expect.poll(async () => {
  const paths = await precached(page);
  return paths.some(entry => entry.startsWith(path)) && !paths.some(entry => entry.startsWith('/assets/'));
}, { message: 'the new worker precached the new build and dropped the old one', timeout: 60_000 }).toBe(true);
/** A visit in another tab is what makes the browser check sw.js again. */
async function visitInAnotherTab(context: BrowserContext, origin: string) {
  const other = await context.newPage();
  await other.goto(`${origin}/`);
  return other;
}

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

test('PW3: after a deploy the next visit gets the new build and the new worker takes over', async ({ page, release }) => {
  await page.goto(`${release.origin}/`);
  await controlled(page);
  expect(await deployVersion(page)).toBe('v1');
  release.deploy();
  await page.reload();
  expect(await deployVersion(page)).toBe('v2');
  await newWorkerInstalled(page, NEW_ASSETS);
});

test('PW3: the new worker does not reload a tab the learner is using', async ({ page, context, release }) => {
  await page.goto(`${release.origin}/`);
  await controlled(page);
  await page.evaluate(() => {
    (window as unknown as { qaSameDocument: boolean }).qaSameDocument = true;
    navigator.serviceWorker.addEventListener('controllerchange', () => { (window as unknown as { qaTookOver: boolean }).qaTookOver = true; });
  });
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await page.waitForFunction(() => (window as unknown as { qaTookOver?: boolean }).qaTookOver === true);
  expect(await page.evaluate(() => (window as unknown as { qaSameDocument?: boolean }).qaSameDocument)).toBe(true);
  expect(await deployVersion(page)).toBe('v1');
});

/** Open /courses, deploy while it is open, then navigate to a route whose file the deploy removed. */
async function navigateAcrossDeploy(page: Page, context: BrowserContext, release: Awaited<ReturnType<typeof startDeployProxy>>) {
  await page.goto(`${release.origin}/courses`);
  await controlled(page);
  // The app bar's back link is a client-side navigation, so it loads the chat route's own chunk.
  const link = page.getByRole('link', { name: 'Chat', exact: true });
  await expect(link).toBeVisible();
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  // A synthetic click does not hover, so the route is first requested by this navigation.
  await link.dispatchEvent('click');
  await expect(page).toHaveURL(/keating-refresh=/, { timeout: 30_000 });
  await reachComposer(page);
  expect(await deployVersion(page)).toBe('v2');
}
const REMOVED_ASSET = /Failed to load resource: .*404.*\/assets\//;

test('PW3: an open tab that needs a file the deploy removed refreshes itself into the new build', async ({ page, context, release, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed; recovery is what is under test');
  guard.allow(/TypeError: Cannot read properties of undefined \(reading 'Chat'\)/, 'new defect, asserted by the next test');
  await navigateAcrossDeploy(page, context, release);
});

test('PW3: that refresh happens without an application error', async ({ page, context, release, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed; recovery is what is under test');
  await navigateAcrossDeploy(page, context, release);
});
