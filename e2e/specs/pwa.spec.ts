import { writeFile } from 'node:fs/promises';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { test as base, expect, composer, replyBubbles, APP_URL, type Guard } from '../fixtures/test';
import { reachComposer, send, settled, signIn } from '../fixtures/app';
import { learnerCall, lesson, oneAnswer } from '../fixtures/chat-helpers';
import { DEFAULT_LESSON, type FixtureAuthority } from '../fixtures/authority';
import { startDeployProxy, NEW_ASSETS } from '../support/deploy-proxy';

type Release = Awaited<ReturnType<typeof startDeployProxy>>;

// `release` is the app behind a proxy that can deploy a second build mid-session (support/deploy-proxy.ts).
const test = base.extend<{ release: Release }>({
  release: async ({ context, network }, use) => {
    void network;
    const release = await startDeployProxy(APP_URL);
    await context.route(`${release.origin}/**`, route => route.continue());
    await use(release);
    const log = test.info().outputPath('proxy-requests.json');
    await writeFile(log, JSON.stringify(release.requests, null, 1));
    await test.info().attach('proxy-requests.json', { path: log, contentType: 'application/json' });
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

// The shell does render offline. The console guard fails this test on the requests the app still makes
// while offline (KQ-004, an app defect, also on main d22b203f), so those errors are not allowed here.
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

/** How long a recovery gets to clear something or reload before "it did not" is concluded. */
const SETTLE_MS = 8_000;

/**
 * What stale-build recovery did to `page`. Reported to the test process as it happens, so it survives
 * a reload, a browser error page, and the app registering a worker and filling caches again.
 */
async function watchRecovery(context: BrowserContext, page: Page) {
  const seen = { importFailures: [] as string[], unregistered: [] as string[], cachesDeleted: [] as string[], documents: 0, refreshReloads: 0, evicted: [] as string[], state: undefined as object | undefined };
  await context.exposeBinding('qaRecovery', (source, kind: 'importFailures' | 'unregistered' | 'cachesDeleted', detail: string) => {
    if (source.page === page) seen[kind].push(detail);
  });
  await context.addInitScript(() => {
    const record = (kind: string, detail: string) => void (window as unknown as { qaRecovery?: (kind: string, detail: string) => void }).qaRecovery?.(kind, detail);
    window.addEventListener('vite:preloadError', event => record('importFailures', String((event as Event & { payload?: Error }).payload?.message)));
    if (!('caches' in window) || !('ServiceWorkerRegistration' in window)) return;
    const remove = CacheStorage.prototype.delete;
    CacheStorage.prototype.delete = function (name) { record('cachesDeleted', name); return remove.call(this, name); };
    const unregister = ServiceWorkerRegistration.prototype.unregister;
    ServiceWorkerRegistration.prototype.unregister = function () { record('unregistered', new URL(this.scope).pathname); return unregister.call(this); };
  });
  page.on('request', request => {
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
    seen.documents++;
    if (request.url().includes('keating-refresh=')) seen.refreshReloads++;
  });
  observed.push(seen);
  return seen;
}
const observed: object[] = [];
test.afterEach(async ({}, testInfo) => {
  if (!observed.length) return;
  const log = testInfo.outputPath('recovery-observed.json');
  await writeFile(log, JSON.stringify(observed.splice(0), null, 1));
  await testInfo.attach('recovery-observed.json', { path: log, contentType: 'application/json' });
});

/** A second page on the app's origin that runs no app code, to read registrations and caches from. */
async function openObserver(context: BrowserContext, origin: string) {
  const observer = await context.newPage();
  await observer.goto(`${origin}/registerSW.js`);
  return observer;
}
const buildState = (observer: Page) => observer.evaluate(async () => ({
  registrations: (await navigator.serviceWorker.getRegistrations()).map(r => `${new URL(r.scope).pathname} active=${r.active ? new URL(r.active.scriptURL).pathname : 'none'}`),
  entries: (await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys()).map(request => `${name} ${new URL(request.url).pathname}`)))).flat(),
}));

/** Registrations unchanged and every cached entry still there (entries the app adds are not a loss). */
async function expectNothingCleared(observer: Page, before: Awaited<ReturnType<typeof buildState>>, seen: Awaited<ReturnType<typeof watchRecovery>>, when: string) {
  const after = await buildState(observer);
  const kept = new Set(after.entries);
  const lost = before.entries.filter(entry => !kept.has(entry));
  const perCache = (entries: string[]) => entries.reduce<Record<string, number>>((count, entry) => {
    const name = entry.split(' ')[0];
    count[name] = (count[name] ?? 0) + 1;
    return count;
  }, {});
  seen.state = { before: { registrations: before.registrations, caches: perCache(before.entries) }, after: { registrations: after.registrations, caches: perCache(after.entries) } };
  expect.soft(seen.unregistered, `${when}: recovery must not call unregister() on a service worker registration`).toEqual([]);
  expect.soft(seen.cachesDeleted, `${when}: recovery must not delete any cache`).toEqual([]);
  expect.soft(after.registrations, `${when}: service worker registrations must be unchanged`).toEqual(before.registrations);
  expect.soft(lost.length, `${when}: ${lost.length} of ${before.entries.length} cached entries are gone, for example ${lost.slice(0, 3).join(', ')}`).toBe(0);
}

/** `earlier` is the number of failures already seen before the step under test. */
const importFailed = (seen: Awaited<ReturnType<typeof watchRecovery>>, earlier = 0) =>
  expect.poll(() => seen.importFailures.length, { message: 'precondition: the dynamic import failed, so stale-build recovery was triggered', timeout: 30_000 }).toBeGreaterThan(earlier);

/** Wait until every file in the worker's precache manifest is cached. */
const fullyPrecached = (page: Page) => expect.poll(async () => {
  const listed = await page.evaluate(async () => [...(await (await fetch('/sw.js', { cache: 'no-store' })).text()).matchAll(/url:"([^"]+)"/g)].map(match => `/${match[1]}`));
  const held = new Set(await precached(page));
  return listed.length ? listed.filter(path => !held.has(path)).length : -1;
}, { message: 'precondition: the precache holds every file in its manifest', timeout: 60_000 }).toBe(0);

/** Open /courses, deploy while it is open, and let the new worker take over. The tab stays on the old build. */
async function openAcrossDeploy(page: Page, context: BrowserContext, release: Release) {
  await page.goto(`${release.origin}/courses`);
  await controlled(page);
  // The app bar's back link is a client-side navigation, so it loads the chat route's own chunk.
  const link = page.getByRole('link', { name: 'Chat', exact: true });
  await expect(link).toBeVisible();
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  return link;
}
/** Then navigate to a route whose file the deploy removed, and wait for the recovery to land. */
async function navigateAcrossDeploy(page: Page, context: BrowserContext, release: Release) {
  const seen = await watchRecovery(context, page);
  const link = await openAcrossDeploy(page, context, release);
  const since = release.requests.length;
  // A synthetic click does not hover, so the route is first requested by this navigation.
  await link.dispatchEvent('click');
  await expect(page).toHaveURL(/keating-refresh=/, { timeout: 30_000 });
  await reachComposer(page);
  expect(await deployVersion(page)).toBe('v2');
  return { seen, since };
}
const REMOVED_ASSET = /Failed to load resource: .*404.*\/assets\//;
const CHAT_TYPE_ERROR = /Cannot read properties of undefined \(reading 'Chat'\)/;
/**
 * What a failed lazy import may itself log. Neither pattern is tied to the import a test aims at: both
 * accept any lazy chunk of the removed build (any loopback /assets/ file).
 * The TypeError of KQ-015 is allowed only where another test asserts it.
 */
function allowFailedImport(guard: Guard) {
  guard.allow(/Failed to fetch dynamically imported module: http:\/\/127\.0\.0\.1:\d+\/assets\//, 'a lazy import of the removed build fails');
  // The same failure when Vite's stylesheet preload fails first. It names only a stylesheet, and not necessarily that of
  // the chunk under test: the line recorded by KP (1c2db8ae case 3 under 759a8edb) was ModelSelector-*.css.
  guard.allow(/Unable to preload CSS for http:\/\/127\.0\.0\.1:\d+\/assets\/[^\s/]+\.css\b/, 'any lazy chunk of the removed build, failing on its stylesheet first');
  guard.allow(CHAT_TYPE_ERROR, 'KQ-015, asserted by "PW3: that refresh happens without an application error"');
}

test('PW3: an open tab that needs a file the deploy removed refreshes itself into the new build', async ({ page, context, release, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed; recovery is what is under test');
  guard.allow(CHAT_TYPE_ERROR, 'KQ-015, asserted by the next test');
  const { seen, since } = await navigateAcrossDeploy(page, context, release);
  await page.waitForTimeout(SETTLE_MS);
  expect(seen.refreshReloads, 'exactly one recovery reload (keating-refresh= document requests)').toBe(1);
  // The worker can render a page from its cached shell; only the proxy's log shows the new entry was reached.
  const entry = release.requests.slice(since).filter(request => request.navigation && request.refresh);
  expect(entry.map(({ status, version }) => ({ status, version })), 'the recovery navigation reached the server over the network and got the new entry (an empty list means a cached shell answered)')
    .toEqual([{ status: 200, version: 2 }]);
});

test('PW3: that refresh happens without an application error', async ({ page, context, release, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed; recovery is what is under test');
  await navigateAcrossDeploy(page, context, release);
  expect(guard.issues.map(issue => issue.text).filter(text => CHAT_TYPE_ERROR.test(text)),
    "KQ-015: the failed import resolved to undefined and the route read .Chat from it").toEqual([]);
});

/** Delete matching files from every cache. */
const evict = (page: Page, paths: string[]) => page.evaluate(async wanted => {
  const gone: string[] = [];
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname;
      if (wanted.includes(path)) { await cache.delete(request); gone.push(path); }
    }
  }
  return gone;
}, paths);

/** Cached scripts, and those the shell and the chat route import statically (they cannot load without them). */
const scriptGraph = (page: Page) => page.evaluate(async () => {
  const cached = new Map<string, Response>();
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    for (const request of await cache.keys()) cached.set(new URL(request.url).pathname, (await cache.match(request))!);
  }
  const html = await cached.get('/index.html')!.clone().text();
  const queue = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map(match => match[1]);
  queue.push(...[...cached.keys()].filter(path => /^\/assets\/Chat-[^/]+\.js$/.test(path)));
  const shell = new Set<string>();
  while (queue.length) {
    const path = queue.pop()!;
    if (shell.has(path) || !cached.has(path)) continue;
    shell.add(path);
    // Static imports only: `import(...)` has a parenthesis before the specifier.
    for (const match of (await cached.get(path)!.clone().text()).matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) queue.push(`/assets/${match[1]}`);
  }
  return { all: [...cached.keys()], shell: [...shell] };
});

const clearHttpCache = async (context: BrowserContext, page: Page) => (await context.newCDPSession(page)).send('Network.clearBrowserCache');

async function goOffline(context: BrowserContext, release: Release) {
  release.offline(true);
  await context.setOffline(true);
}
async function goOnline(context: BrowserContext, release: Release) {
  release.offline(false);
  await context.setOffline(false);
}
const OFFLINE_NOISE = /Failed to load resource: net::ERR_(INTERNET_DISCONNECTED|EMPTY_RESPONSE|FAILED)/;

test('stale build offline: a missing route import keeps the installed app, shows connection guidance and opens once online', async ({ page, context, release, guard }) => {
  allowFailedImport(guard);
  guard.allow(OFFLINE_NOISE, 'the browser is offline on purpose');
  const seen = await watchRecovery(context, page);
  await page.goto(`${release.origin}/courses`);
  await controlled(page);
  await fullyPrecached(page);
  const link = page.getByRole('link', { name: 'Chat', exact: true });
  await expect(link).toBeVisible();
  const observer = await openObserver(context, release.origin);
  // Chat-*.js imports nodepod-runtime-*.js statically: without that one file the chat route cannot load.
  const runtime = (await scriptGraph(observer)).all.filter(path => /^\/assets\/nodepod-runtime-[^/]+\.js$/.test(path));
  seen.evicted = await evict(observer, runtime);
  expect(seen.evicted.length, 'precondition: the nodepod-runtime chunk was precached and has been removed').toBeGreaterThan(0);
  await clearHttpCache(context, page);
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);

  await goOffline(context, release);
  const since = release.requests.length;
  await link.dispatchEvent('click');
  await importFailed(seen);
  expect(seen.importFailures.join('\n'), 'precondition: it is the chat route import that failed').toMatch(/\/assets\/Chat-/);
  await page.waitForTimeout(SETTLE_MS);
  expect(release.requests.slice(since).filter(request => request.status !== 0), 'precondition: nothing was answered over the network while offline').toEqual([]);
  expect.soft(seen.refreshReloads, 'offline: no recovery navigation (keating-refresh=)').toBe(0);
  await expectNothingCleared(observer, before, seen, 'offline');
  // Chromium's own "No internet" page is not the app's guidance.
  expect.soft(page.url().startsWith(release.origin), `offline: the app must stay on screen, but the tab shows ${page.url()}`).toBe(true);
  if (page.url().startsWith(release.origin)) {
    await expect.soft(page.getByText(GUIDANCE).filter({ visible: true }).first(), 'offline: the page must show connection guidance, not a blank page or an application error').toBeVisible({ timeout: 5_000 });
    await expect.soft(page.getByText(/Something went wrong|reading 'Chat'/).filter({ visible: true }), 'offline: no application error screen').toHaveCount(0);
  }

  await goOnline(context, release);
  await page.goto(`${release.origin}/chat`);
  await reachComposer(page);
  expect(await deployVersion(page)).toBe('v1');
});
const GUIDANCE = /check your (internet )?connection|can[’']t connect|you(’|'| a)re offline|connection unavailable|reconnect/i;

// QA's X10 trigger: the app shell and a saved lesson are cached, the sandbox payload is not.
test('stale build offline: missing sandbox chunks when the saved lesson opens keep the installed app on screen', async ({ page, context, release, authority, guard }) => {
  allowFailedImport(guard);
  guard.allow(OFFLINE_NOISE, 'the browser is offline on purpose');
  guard.allow(/Cannot read properties of undefined \(reading '(Nodepod|NODEPOD_BOOT_FILES)'\)/, 'KQ-015 at sandbox boot: the failed import resolves to undefined; what recovery then does is asserted here');
  // Seen with recovery switched off too, so it is not part of this contract; the registration itself is asserted below.
  guard.allow(/Failed to register a ServiceWorker for scope \('http:\/\/127\.0\.0\.1:\d+\/'\) with script \('http:\/\/127\.0\.0\.1:\d+\/sw\.js'\): An unknown error occurred when fetching the script/,
    'offline app start: a register("/sw.js") call is refused while offline');
  authority.appOrigin = release.origin;
  const seen = await watchRecovery(context, page);
  await signIn(page, '/chat', release.origin);
  await reachComposer(page);
  await send(page, lesson);
  await oneAnswer(page, DEFAULT_LESSON);
  await settled(page);
  await controlled(page);
  await fullyPrecached(page);
  // Leave the app so that it holds no connection to the sandbox snapshot store.
  await page.goto(`${release.origin}/registerSW.js`);
  const observer = await openObserver(context, release.origin);
  const graph = await scriptGraph(observer);
  // A chunk the shell imports statically stays: without it nothing starts, which is not this case.
  const sandbox = graph.all.filter(path => /^\/assets\/nodepod-(boot-core|boot-files|wasm)-[^/]+\.js$/.test(path) && !graph.shell.includes(path));
  seen.evicted = await evict(observer, sandbox);
  expect(seen.evicted.some(path => path.includes('nodepod-boot-files')), `precondition: the sandbox boot files were cached and have been removed (removed: ${seen.evicted.join(', ')})`).toBe(true);
  expect(await observer.evaluate(() => new Promise<string>(resolve => {
    const request = indexedDB.deleteDatabase('keating-nodepod');
    request.onsuccess = () => resolve('deleted');
    request.onerror = () => resolve('error');
    request.onblocked = () => resolve('blocked');
  })), 'precondition: the sandbox snapshot store is gone').toBe('deleted');
  await clearHttpCache(context, observer);
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);

  await goOffline(context, release);
  const since = release.requests.length;
  // A recovery navigation may interrupt this one.
  await page.goto(`${release.origin}/chat`, { waitUntil: 'commit' }).catch(() => undefined);
  await importFailed(seen);
  await page.waitForTimeout(SETTLE_MS);
  expect(release.requests.slice(since).filter(request => request.status !== 0), 'precondition: nothing was answered over the network while offline').toEqual([]);
  expect.soft(seen.refreshReloads, 'offline: no recovery navigation (keating-refresh=)').toBe(0);
  await expectNothingCleared(observer, before, seen, 'offline');
  await expect.soft(composer(page), `offline: the lesson must stay on screen, not a blank or error page (tab shows ${page.url()})`).toBeVisible({ timeout: 5_000 });

  await goOnline(context, release);
  await page.goto(`${release.origin}/chat`);
  await reachComposer(page);
  expect(await deployVersion(page)).toBe('v1');
});

test('stale build with an unreachable new entry: recovery clears nothing and does not reload', async ({ page, context, release, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  guard.allow(/Failed to load resource: .*503.*\[http:\/\/127\.0\.0\.1:\d+\/(index\.html|manifest\.webmanifest|chat(\?[^\]]*)?)?\]/, 'the proxy answers the entry and manifest with 503');
  // Recovery checks for a new build before reloading; with the entry unreachable that probe gets the 503 above.
  // Chrome logs every 503, so the probe's own line is expected here (KP 1c2db8ae). Only a 503, only this probe.
  guard.allow(/^Failed to load resource: the server responded with a status of 503 .*\[http:\/\/127\.0\.0\.1:\d+\/index\.html\?keating-build-check=[^\]\s&#]*\]$/, 'recovery\'s own new-build probe meets the unreachable entry (503)');
  const seen = await watchRecovery(context, page);
  const observer = await context.newPage();
  const link = await openAcrossDeploy(page, context, release);
  await observer.goto(`${release.origin}/registerSW.js`);
  // The new worker is in; now the new entry and manifest stop answering.
  release.deploy({ entryUnreachable: true });
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);
  await page.evaluate(() => { (window as unknown as { qaSameDocument: boolean }).qaSameDocument = true; });
  const documents = seen.documents;
  const since = release.requests.length;
  await link.dispatchEvent('click');
  await importFailed(seen);
  await page.waitForTimeout(SETTLE_MS);
  await expectNothingCleared(observer, before, seen, 'entry unreachable');
  const asked = release.requests.slice(since).filter(request => request.status === 503).map(request => `${request.path}${request.refresh ? '?keating-refresh' : ''}`);
  expect.soft(seen.refreshReloads, `entry unreachable: no keating-refresh= navigation (503 answers: ${asked.join(', ') || 'none'})`).toBe(0);
  expect.soft(seen.documents - documents, 'entry unreachable: the tab must not load another document').toBe(0);
  expect.soft(await page.evaluate(() => (window as unknown as { qaSameDocument?: boolean }).qaSameDocument ?? false), 'entry unreachable: the learner is still in the same document').toBe(true);
});

test('stale build in an open lesson: unsent composer text survives the recovery', async ({ page, context, release, authority, guard }) => {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  guard.allow(/Cannot read properties of undefined \(reading 'default'\)/, 'KQ-015 for a React.lazy dialog: the failed import resolves to undefined; text loss is what this test asserts');
  authority.appOrigin = release.origin;
  const seen = await watchRecovery(context, page);
  await signIn(page, '/chat', release.origin);
  await reachComposer(page);
  await send(page, lesson);
  await oneAnswer(page, DEFAULT_LESSON);
  await controlled(page);
  // Opens a lazily loaded dialog over the lesson, leaving the composer in place.
  const progress = page.getByRole('button', { name: 'Study progress', exact: true });
  await expect(progress).toBeVisible();
  const draft = 'unsent: why is three eighths less than one half?';
  await composer(page).fill(draft);
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  await expect(composer(page), 'precondition: the draft is still there before anything fails').toHaveValue(draft);
  const since = release.requests.length;
  await progress.dispatchEvent('click');
  await importFailed(seen);
  expect(release.requests.slice(since).some(request => request.status === 404 && /StudyGameDialog/.test(request.path)), 'precondition: the dialog chunk is gone from the new build').toBe(true);
  // A recovery may reload (then wait for the lesson to come back) or leave the page alone.
  await page.waitForTimeout(SETTLE_MS);
  const errorScreen = page.getByRole('main', { name: /Something went wrong/ });
  await composer(page).or(errorScreen).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  const replaced = await errorScreen.isVisible();
  await expect(composer(page), `unsent composer text was lost when the dialog's chunk was gone (${seen.refreshReloads} recovery reload(s); lesson replaced by the app error screen: ${replaced ? 'yes' : 'no'})`)
    .toHaveValue(draft);
});

/** Work that lives only in component state: no field holds it, so nothing but `data-open-work` can see it. */
const QUICK_CHECK = {
  topic: 'Comparing fractions',
  questions: [
    { question: 'Which is greater?', choices: ['one half', 'three eighths'] },
    { question: 'Why is that?', allowText: true },
    { question: 'How sure are you?', choices: ['sure', 'not sure'] },
  ],
};
// The tutor's wire form of a Quick check: the form double-stringified into a tag in the reply text.
const QUICK_CHECK_INTRO = 'Here is a quick check on halves and eighths.';
const QUICK_CHECK_REPLY = `${QUICK_CHECK_INTRO}\n\n<keating-question json=${JSON.stringify(JSON.stringify(QUICK_CHECK))} />`;
const CODE_INTRO = 'Here is a snippet to change.';
const CODE_REPLY = `${CODE_INTRO}\n\n\`\`\`js\nconst half = 4 / 8;\nconsole.log(half);\n\`\`\``;

/** Sign in on the proxy and get one finished lesson reply with `text`, the composer left empty. */
async function openLesson(page: Page, authority: FixtureAuthority, release: Release, text: string, shown: string) {
  authority.appOrigin = release.origin;
  authority.onModel(learnerCall, { text }, 1);
  await signIn(page, '/chat', release.origin);
  await reachComposer(page);
  await send(page, lesson);
  await oneAnswer(page, shown);
  await controlled(page);
}

/**
 * Deploy under the open lesson, then open the lazily loaded study dialog, whose chunk the new build no
 * longer has. The work in the tab must keep recovery from reloading it.
 */
async function missDialogChunkAcrossDeploy(page: Page, context: BrowserContext, release: Release, seen: Awaited<ReturnType<typeof watchRecovery>>) {
  const progress = page.getByRole('button', { name: 'Study progress', exact: true });
  await expect(progress).toBeVisible();
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  await expect(composer(page), 'precondition: no unsent composer text').toHaveValue('');
  await settled(page);
  await page.evaluate(() => { (window as unknown as { qaSameDocument: boolean }).qaSameDocument = true; });
  const documents = seen.documents;
  const since = release.requests.length;
  const earlierFailures = seen.importFailures.length;
  await progress.dispatchEvent('click');
  await importFailed(seen, earlierFailures);
  expect(release.requests.slice(since).some(request => request.status === 404 && /StudyGameDialog/.test(request.path)), 'precondition: the dialog chunk is gone from the new build').toBe(true);
  await page.waitForTimeout(SETTLE_MS);
  expect.soft(seen.refreshReloads, 'open work: no keating-refresh= reload').toBe(0);
  expect.soft(seen.documents - documents, 'open work: the tab must not load another document').toBe(0);
  expect.soft(await page.evaluate(() => (window as unknown as { qaSameDocument?: boolean }).qaSameDocument ?? false), 'open work: the learner is still in the same document').toBe(true);
  // A reloaded tab needs the lesson back before what it kept can be read.
  await composer(page).waitFor({ timeout: 30_000 });
  // The app says this twice, in separate elements with different text, and both are expected: recovery's own
  // notice (web/src/lib/stale-build-recovery.ts) and the fallback where the missing dialog would have rendered
  // (web/src/lib/lazy-chunk.tsx).
  const recoveryNotice = page.locator('#keating-build-recovery-notice[role="status"]').filter({ visible: true });
  await expect.soft(recoveryNotice, 'open work: recovery\'s notice says to finish the work before reloading')
    .toContainText('Finish your work before reloading this page', { timeout: 5_000 });
  const fallback = page.locator('.app-status-chunk-unavailable[role="status"]').filter({ visible: true });
  await expect.soft(fallback, 'open work: the in-place fallback says to finish the work, then refresh')
    .toContainText('Finish your work, then refresh the page', { timeout: 5_000 });
}

function allowMissingDialog(guard: Guard) {
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
}

test('case 5: stale build in a lesson with a Quick check: unsubmitted answers stop the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, QUICK_CHECK_REPLY, QUICK_CHECK_INTRO);
  const quiz = page.locator('.question-frame');
  const tile = quiz.getByRole('button', { name: 'one half', exact: true });
  const next = quiz.getByRole('button', { name: /^(Lock in & next|Skip for now)/ });
  const back = quiz.getByRole('button', { name: 'Back', exact: true });
  const typed = quiz.getByRole('textbox', { name: 'Your answer' });
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await next.click();
  await typed.fill('four eighths is more than three eighths');
  await next.click();
  // Both answers are now only in the renderer's state: neither field nor tile is on the page.
  await expect(page.getByText('How sure are you?')).toBeVisible();
  await expect(typed).toHaveCount(0);
  await expect(tile).toHaveCount(0);

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  // Back to question 1. A reloaded tab starts again at question 1, where Back is disabled.
  await expect(back, 'the Quick check is on screen').toBeVisible({ timeout: 30_000 });
  for (let step = 0; step < 2 && await back.isEnabled(); step++) await back.click();
  await expect.soft(tile, 'open work: the chosen tile is still chosen').toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
  if (await next.isEnabled()) await next.click();
  await expect.soft(typed, 'open work: the typed answer is still there').toHaveValue('four eighths is more than three eighths', { timeout: 5_000 });
});

test('case 5: stale build in a lesson with edited code: the edit stops the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, CODE_REPLY, CODE_INTRO);
  const edited = 'const threeEighths = 3 / 8;';
  await page.getByRole('button', { name: 'Edit code', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Editable code' });
  await editor.fill(edited);
  await page.getByRole('button', { name: 'Preview code', exact: true }).click();
  // The edit is now only in the block's state: the textarea is gone.
  await expect(editor).toHaveCount(0);
  const preview = page.locator('.ch-code').getByText('threeEighths');
  await expect(preview).toBeVisible();

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  await expect.soft(preview, 'open work: the edited code is still shown').toBeVisible({ timeout: 5_000 });
});

// Activities whose answers KP marks as open work: the scored quiz and shared Quick check from 66e28dbd on,
// a language round in progress from 1e637862 on.

// A scored quiz in the chat: the tutor's tag opens a "Start Quiz" panel, and answers stay in the renderer until the quiz is submitted.
const SCORED_QUIZ = {
  topic: 'Halves and eighths',
  slug: 'halves-and-eighths',
  generatedAt: '2026-12-04T00:00:00.000Z',
  totalPoints: 2,
  questions: [
    { id: 'q1', type: 'multiple_choice', level: 'recall', question: 'Which fraction is larger?', options: ['one half', 'three eighths'], correctAnswer: 'one half', explanation: 'One half is four eighths.' },
    { id: 'q2', type: 'short_answer', level: 'comprehension', question: 'How did you compare them?', correctAnswer: 'Write both in eighths.', explanation: 'A shared denominator.' },
  ],
};
const SCORED_QUIZ_INTRO = 'Here is a scored quiz on halves and eighths.';
const SCORED_QUIZ_REPLY = `${SCORED_QUIZ_INTRO}\n\n<keating-quiz json=${JSON.stringify(JSON.stringify(SCORED_QUIZ))} />`;

// A shared-document "Quick check" (QuestionGroup), which is not the keating-question form above.
const GROUP_QUESTIONS = [
  { question: 'Which is greater?', choices: ['one half', 'three eighths'] },
  { question: 'Why is that?', type: 'text' },
];
const GROUP_INTRO = 'Here is a shared check on halves and eighths.';
const GROUP_REPLY = [
  GROUP_INTRO,
  '',
  '```openui id=halves-check',
  'root = LearningSurface([check], "Halves and eighths", "", "ephemeral")',
  `check = Question(${JSON.stringify(GROUP_QUESTIONS)}, "ephemeral", "Comparing fractions")`,
  '```',
].join('\n');

// A one-round language practice: nothing is finished yet, so the tapped words are only in the round's state.
const PRACTICE_ROUNDS = [{
  id: 'coffee',
  kind: 'word-order',
  prompt: 'Build: I want a coffee',
  tokens: [{ id: 'coffee', label: 'café' }, { id: 'a', label: 'un' }, { id: 'want', label: 'Quiero' }],
  correctOrder: ['want', 'a', 'coffee'],
}];
const PRACTICE_INTRO = 'Here is a short word-order practice.';
const PRACTICE_REPLY = [
  PRACTICE_INTRO,
  '',
  '```openui id=coffee-practice',
  'root = LearningSurface([practice], "A little Spanish", "", "ephemeral")',
  `practice = LanguagePractice("coffee-practice", "A little Spanish", "Spanish", ${JSON.stringify(PRACTICE_ROUNDS)}, "ephemeral")`,
  '```',
].join('\n');

// `data-open-work` is what recovery reads. These two show the marker comes from the person's answer: nothing in the
// page carries it before one, and the activity carries it after (soft, so a build without it still shows its reload).
const expectNothingMarked = (page: Page) =>
  expect(page.locator('[data-open-work]'), 'precondition: nothing is marked as open work before the answer').toHaveCount(0);
const expectMarked = (activity: Locator) =>
  expect.soft(activity, 'the answer marks the activity as open work').toHaveAttribute('data-open-work', 'true', { timeout: 5_000 });

test('case 5: stale build in a lesson with a scored quiz: an unsubmitted answer stops the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, SCORED_QUIZ_REPLY, SCORED_QUIZ_INTRO);
  await page.getByRole('button', { name: 'Start Quiz' }).click();
  const tile = page.locator('.quiz-frame').getByRole('button', { name: 'one half', exact: true });
  await expect(tile).toBeVisible();
  await expectNothingMarked(page);
  await tile.click();
  // Question 1 is answered and the quiz is not submitted; the tile is a button, so no field holds the answer.
  await expect(tile).toHaveAttribute('aria-pressed', 'true');
  await expectMarked(page.locator('.quiz-frame'));

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  // A reloaded tab shows "Start Quiz" again, with no tile.
  await expect.soft(tile, 'open work: the answer to question 1 is still chosen').toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
});

test('case 5: stale build in a lesson with a shared Quick check: answers given before Next stop the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, GROUP_REPLY, GROUP_INTRO);
  const check = page.locator('[data-question-group]');
  const choice = check.getByRole('radio', { name: 'one half' });
  await expect(choice).toBeVisible();
  await expectNothingMarked(page);
  await choice.check();
  await expectMarked(check);
  await check.getByRole('button', { name: 'Next', exact: true }).click();
  // The answer is now only in the group's state: question 1's radios are gone.
  await expect(check.getByText('Why is that?')).toBeVisible();
  await expect(choice).toHaveCount(0);

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  // Back to question 1. A reloaded tab starts there, with "Previous question" disabled.
  const previous = check.getByRole('button', { name: 'Previous question' });
  await expect(previous, 'the Quick check is on screen').toBeVisible({ timeout: 30_000 });
  if (await previous.isEnabled()) await previous.click();
  await expect.soft(choice, 'open work: the chosen answer is still chosen').toBeChecked({ timeout: 5_000 });
});

test('case 5: stale build in a lesson with a language practice: words tapped in the first round stop the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, PRACTICE_REPLY, PRACTICE_INTRO);
  // The copy in the thread: the Materials panel that opens beside it holds its own.
  const practice = replyBubbles(page).locator('[data-language-practice]');
  const bank = practice.getByRole('group', { name: 'Word bank' });
  const sentence = practice.getByRole('group', { name: 'Your sentence' }).getByRole('button');
  await expect(bank.getByRole('button', { name: 'Quiero', exact: true })).toBeVisible();
  await expectNothingMarked(page);
  for (const word of ['Quiero', 'un']) await bank.getByRole('button', { name: word, exact: true }).click();
  await expect(sentence).toHaveText(['Quiero', 'un']);
  // The round in progress carries it; the practice's own frame is marked only once a round is finished.
  await expectMarked(practice.locator('.language-round'));

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  await expect.soft(sentence, 'open work: both tapped words are still in "Your sentence"').toHaveText(['Quiero', 'un'], { timeout: 5_000 });
});

// The stepped shared Quiz ([data-quiz]), one question at a time. A question without a timeLimit gets 120 s and then
// advances on its own, and the contract takes no 0, so each question gets an hour.
const STEPPED_QUESTIONS = [
  { id: 'q1', type: 'multiple_choice', question: 'Which is greater?', options: ['one half', 'three eighths'], timeLimit: 3600 },
  { id: 'q2', type: 'short_answer', question: 'Why is that?', timeLimit: 3600 },
];
const STEPPED_INTRO = 'Here is a stepped quiz on halves and eighths.';
const STEPPED_REPLY = [
  STEPPED_INTRO,
  '',
  '```openui id=stepped-quiz',
  'root = LearningSurface([quiz], "Halves and eighths", "", "ephemeral")',
  `quiz = Quiz("stepped-quiz", "Comparing fractions", ${JSON.stringify(STEPPED_QUESTIONS)}, "ephemeral")`,
  '```',
].join('\n');

test('case 5: stale build in a lesson with a stepped quiz: an answer left behind by Next stops the recovery reload', async ({ page, context, release, authority, guard }) => {
  allowMissingDialog(guard);
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, STEPPED_REPLY, STEPPED_INTRO);
  const quiz = replyBubbles(page).locator('[data-quiz]');
  const choice = quiz.getByRole('radio', { name: 'one half' });
  await expect(choice).toBeVisible();
  await expectNothingMarked(page);
  // The radio sits under the choice's letter badge, so click the label's text as a learner does.
  await quiz.getByText('one half', { exact: true }).click();
  await expect(choice).toBeChecked();
  await expectMarked(quiz);
  await quiz.getByRole('button', { name: 'Next', exact: true }).click();
  // The answer is now only in the quiz's state: question 1's radios are gone and nothing is submitted.
  await expect(quiz.getByText('Why is that?')).toBeVisible();
  await expect(choice).toHaveCount(0);

  await missDialogChunkAcrossDeploy(page, context, release, seen);

  // Back to question 1. A reloaded tab starts there, with "Previous question" disabled.
  const previous = quiz.getByRole('button', { name: 'Previous question' });
  await expect(previous, 'the quiz is on screen').toBeVisible({ timeout: 30_000 });
  if (await previous.isEnabled()) await previous.click();
  await expect.soft(choice, 'open work: the chosen answer is still chosen').toBeChecked({ timeout: 5_000 });
});

// Cases 6, 6b and 6c: when recovery is missing they wait out more timeouts before failing than a passing run does
// (observed up to 1.9 min), so they get twice the suite's budget and a red run fails on its assertions.
const SANDBOX_CASE_TIMEOUT = 240_000;

// The sandbox boot catches its own failed import (web/src/keating/nodepod-runtime.ts, bootNodePod), so no route or
// lazy-component wrapper and no unhandled rejection sees it: only the app's `vite:preloadError` listener does.
test('case 6: stale build when Run boots the sandbox: the preload listener alone refreshes the tab into the new build', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  // In chat, the default runtime ("browser-only") boots the sandbox when the session starts, which loads its chunks
  // before any deploy. A "host" deployment (KEATING_WEB_AGENT_MODE) boots it on the first Run, so that Run is what meets
  // the stale build.
  let configAnswers = 0;
  await context.route(`${release.origin}/api/agent-runtime/config`, route => { configAnswers++; return route.fulfill({ json: { mode: 'host' } }); });
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, CODE_REPLY, CODE_INTRO);
  expect(configAnswers, 'precondition: the app asked for its runtime mode and got "host"').toBeGreaterThan(0);
  const run = page.locator('.ch-code').getByRole('button', { name: 'Run', exact: true });
  const output = page.getByRole('region', { name: 'Snippet output' });
  await expect(run).toBeEnabled();

  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  const observer = await openObserver(context, release.origin);
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);
  await expect(composer(page), 'precondition: no unsent composer text').toHaveValue('');
  await settled(page);
  await expectNothingMarked(page);
  expect(await deployVersion(page), 'precondition: the tab is still on the old build').toBe('v1');
  const since = release.requests.length;
  const earlierFailures = seen.importFailures.length;
  await run.click();
  await importFailed(seen, earlierFailures);
  expect(release.requests.slice(since).some(request => request.status === 404 && /nodepod-boot-files/.test(request.path)), 'precondition: the sandbox boot files are gone from the new build').toBe(true);
  await page.waitForTimeout(SETTLE_MS);
  expect.soft(seen.refreshReloads, 'exactly one recovery reload (keating-refresh= document requests)').toBe(1);
  await expect.soft(page.getByText('NodePod could not boot'), 'the learner is not left with a sandbox that could not boot').toHaveCount(0);

  await composer(page).waitFor({ timeout: 30_000 });
  expect.soft(await deployVersion(page), 'the tab is on the new build').toBe('v2');
  await run.click();
  await expect.soft(output, 'Run works').toContainText('0.5', { timeout: 30_000 });
  expect.soft(seen.refreshReloads, 'still one recovery reload after running again').toBeLessThanOrEqual(1);
  await expectNothingCleared(observer, before, seen, 'online stale build');
});

// Case 6 in the default runtime. The sandbox boots once per tab, with the first chat session, so a tab that has not
// opened a chat still lacks its boot files. This deploy drops only those: the old Chat route itself still loads.
test('case 6b: stale build when the first chat session boots the sandbox: the preload listener alone refreshes the tab into the new build', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  authority.appOrigin = release.origin;
  authority.onModel(learnerCall, { text: CODE_REPLY }, 1);
  // Signing in lands on /chat, which boots the sandbox in that document. So another tab signs in and is closed; the
  // tab under test is a new document that goes to /courses.
  const signer = await context.newPage();
  await signIn(signer, '/chat', release.origin);
  await reachComposer(signer);
  await controlled(signer);
  await signer.close();
  const seen = await watchRecovery(context, page);
  await page.goto(`${release.origin}/courses`);
  await controlled(page);
  const link = page.getByRole('link', { name: 'Chat', exact: true });
  await expect(link).toBeVisible();

  release.deploy({ removeOnly: /^\/assets\/nodepod-boot-files-[^/]+\.js$/ });
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  // So the old files this tab still needs come from the server as it is now, not from before the deploy.
  await clearHttpCache(context, page);
  const observer = await openObserver(context, release.origin);
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);
  expect(await deployVersion(page), 'precondition: the tab is still on the old build').toBe('v1');
  const since = release.requests.length;
  // A client-side navigation: the old document opens its first chat.
  await link.dispatchEvent('click');
  await importFailed(seen);
  await page.waitForTimeout(SETTLE_MS);
  const asked = release.requests.slice(since);
  expect(asked.some(request => request.status === 200 && /^\/assets\/Chat-[^/]+\.js$/.test(request.path)), 'precondition: the old Chat route chunk still loads').toBe(true);
  const missing = asked.filter(request => request.status === 404 && request.path.startsWith('/assets/')).map(request => request.path);
  expect(missing.length, 'precondition: the sandbox boot files were asked for and are gone').toBeGreaterThan(0);
  expect(missing.filter(path => !path.startsWith('/assets/nodepod-boot-files-')), 'precondition: nothing else is missing').toEqual([]);
  expect.soft(seen.refreshReloads, 'exactly one recovery reload (keating-refresh= document requests)').toBe(1);

  await reachComposer(page);
  expect.soft(await deployVersion(page), 'the tab is on the new build').toBe('v2');
  await send(page, lesson);
  await oneAnswer(page, CODE_INTRO);
  await page.locator('.ch-code').getByRole('button', { name: 'Run', exact: true }).click();
  await expect.soft(page.getByRole('region', { name: 'Snippet output' }), 'Run works').toContainText('0.5', { timeout: 30_000 });
  expect.soft(seen.refreshReloads, 'still one recovery reload after running').toBeLessThanOrEqual(1);
  await expectNothingCleared(observer, before, seen, 'online stale build');
});

// Case 6c: a self-paced course page has no agent session, so in the default runtime nothing there boots the sandbox
// until Run. A submitted answer is saved on the device; a typed one that is not yet submitted is open work (a field
// the learner typed into that still holds text; the page sets no data-open-work). Nobody reads answers in words on a
// fresh device, so an answer here is saved and then compared by the learner.
const COURSE_PLAN = {
  title: 'Equivalent fractions',
  promise: 'Compare two fractions by rewriting them over one denominator.',
  prerequisites: [],
  activities: [
    { id: 'a1', title: 'Same value, new name', kind: 'learn', purpose: 'Explain why 1/2 equals 4/8.', source: { label: 'Basics' }, dependsOn: [] },
    { id: 'a2', title: 'Rewrite and compare', kind: 'practice', purpose: 'Rewrite fractions to compare them.', source: { label: 'Basics' }, dependsOn: ['a1'] },
    { id: 'a3', title: 'From memory', kind: 'recall', purpose: 'Recall the method.', source: { label: 'Basics' }, dependsOn: ['a2'] },
    { id: 'a4', title: 'A new problem', kind: 'transfer', purpose: 'Compare fractions in a recipe.', source: { label: 'Basics' }, dependsOn: ['a2'] },
  ],
};
// A ~~~ fence: preparation takes the first ``` pair in the model's reply for the JSON itself, so a ``` block fails.
const COURSE_MATERIAL = {
  explanation: 'A half is four eighths.\n\n~~~js\nconst half = 4 / 8;\nconsole.log(half);\n~~~',
  // Two questions with a key, because practice, recall and transfer are not prepared without them.
  questions: [
    { kind: 'multiple_choice', prompt: 'Which fraction equals 1/2?', choices: ['4/8', '2/8', '4/6'], answer: '4/8', explanation: 'Half of eight is four.', hint: 'Halve the bottom number.' },
    { kind: 'fill_in', prompt: '1/2 is ____ eighths.', answers: ['4'], explanation: 'Half of eight is four.', hint: 'What times 2 makes 8?' },
    { kind: 'open', prompt: 'How do you write 1/2 in eighths?', rubric: 'Answers 4/8.', hint: 'What times 2 makes 8?' },
  ],
};
const TYPED_ANSWER = 'four eighths';

const selfPacedActivity = (page: Page) => {
  const question = page.locator('.self-paced__question', { has: page.getByLabel('Your answer', { exact: true }) });
  return {
    question,
    answer: question.getByLabel('Your answer', { exact: true }),
    attempts: page.getByRole('list', { name: 'Your answers' }),
    run: page.locator('.self-paced__material .ch-code').getByRole('button', { name: 'Run', exact: true }),
    output: page.getByRole('region', { name: 'Snippet output' }),
  };
};

/** Another tab signs in and prepares a course; the tab under test then loads only the course page and opens its first activity. */
async function openSelfPacedActivity(page: Page, context: BrowserContext, authority: FixtureAuthority, release: Release) {
  authority.appOrigin = release.origin;
  authority.onModel(/You design short self-paced courses/, { text: JSON.stringify(COURSE_PLAN) });
  authority.onModel(/You prepare study material/, { text: JSON.stringify(COURSE_MATERIAL) });
  const author = await context.newPage();
  await signIn(author, '/chat', release.origin);
  await reachComposer(author);
  await author.goto(`${release.origin}/learn`);
  await author.getByLabel('Paper, topic or repository').fill(COURSE_PLAN.title);
  await author.getByRole('button', { name: 'Draft a plan' }).click();
  await expect(author).toHaveURL(/\/learn\/[^/]+$/);
  await author.getByRole('button', { name: 'Approve and start preparing' }).click();
  await expect(author.getByText('All 4 activities are prepared.')).toBeVisible({ timeout: 60_000 });
  const course = new URL(author.url()).pathname;
  await author.close();
  const seen = await watchRecovery(context, page);
  await page.goto(`${release.origin}${course}`);
  await controlled(page);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(selfPacedActivity(page).run).toBeEnabled();
  return seen;
}

/**
 * Answering finishes the first activity, and a freshly loaded page has its activities closed: open it again. Its toggle
 * reads "Review" when closed and "Close" when open (a tab that did not reload).
 */
async function openAnsweredActivity(page: Page) {
  const toggle = page.getByRole('button', { name: /^(Review|Close)$/ });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Deploy v2 (every old asset gone) under the open page, then press a Run button and wait for the import to fail. `chunk`
 * is a file this press is the first to ask for; the defaults are the course page's Run and the sandbox boot files.
 */
async function runAcrossDeploy(page: Page, context: BrowserContext, release: Release, seen: Awaited<ReturnType<typeof watchRecovery>>,
  button: Locator = selfPacedActivity(page).run, chunk = /nodepod-boot-files/) {
  release.deploy();
  const other = await visitInAnotherTab(context, release.origin);
  await newWorkerInstalled(other, NEW_ASSETS);
  await other.close();
  const observer = await openObserver(context, release.origin);
  const before = await buildState(observer);
  expect(before.registrations.length, 'precondition: a registered service worker').toBe(1);
  expect(await deployVersion(page), 'precondition: the tab is still on the old build').toBe('v1');
  await expectNothingMarked(page);
  await page.evaluate(() => { (window as unknown as { qaSameDocument: boolean }).qaSameDocument = true; });
  const documents = seen.documents;
  const since = release.requests.length;
  const earlierFailures = seen.importFailures.length;
  await button.click();
  await importFailed(seen, earlierFailures);
  expect(release.requests.slice(since).some(request => request.status === 404 && chunk.test(request.path)), `precondition: this press is the first to ask for ${chunk.source}, and it is gone`).toBe(true);
  await page.waitForTimeout(SETTLE_MS);
  return { observer, before, documents };
}

test('case 6c: stale build on a self-paced page: a typed answer keeps the tab when Run misses the sandbox files', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const seen = await openSelfPacedActivity(page, context, authority, release);
  const { answer } = selfPacedActivity(page);
  await answer.fill(TYPED_ANSWER);

  const { observer, before, documents } = await runAcrossDeploy(page, context, release, seen);

  expect.soft(seen.refreshReloads, 'open work: no keating-refresh= reload').toBe(0);
  expect.soft(seen.documents - documents, 'open work: the tab must not load another document').toBe(0);
  expect.soft(await page.evaluate(() => (window as unknown as { qaSameDocument?: boolean }).qaSameDocument ?? false), 'open work: the learner is still in the same document').toBe(true);
  await expect.soft(page.locator('#keating-build-recovery-notice[role="status"]'), 'open work: recovery\'s notice says to finish the work before reloading')
    .toContainText('Finish your work before reloading this page', { timeout: 5_000 });
  await expect.soft(answer, 'open work: the typed answer is still there').toHaveValue(TYPED_ANSWER, { timeout: 5_000 });
  await expectNothingCleared(observer, before, seen, 'online stale build');
});

test('case 6c: stale build on a self-paced page: with the answer submitted, Run refreshes the tab into the new build', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const seen = await openSelfPacedActivity(page, context, authority, release);
  const { question, answer, attempts, run, output } = selfPacedActivity(page);
  await answer.fill(TYPED_ANSWER);
  await question.getByRole('button', { name: 'Submit answer' }).click();
  await expect(attempts).toContainText(TYPED_ANSWER);
  await expect(answer, 'precondition: nothing is left in the field').toHaveValue('');

  const { observer, before } = await runAcrossDeploy(page, context, release, seen);

  expect.soft(seen.refreshReloads, 'saved work: exactly one recovery reload (keating-refresh= document requests)').toBe(1);
  await expect(page.getByRole('heading', { name: COURSE_PLAN.title, level: 1 })).toBeVisible({ timeout: 30_000 });
  expect.soft(await deployVersion(page), 'the tab is on the new build').toBe('v2');
  await openAnsweredActivity(page);
  await expect.soft(attempts, 'the submitted answer is back').toContainText(TYPED_ANSWER);
  await run.click();
  await expect.soft(output, 'Run works').toContainText('0.5', { timeout: 30_000 });
  expect.soft(seen.refreshReloads, 'still one recovery reload after running').toBeLessThanOrEqual(1);
  await expectNothingCleared(observer, before, seen, 'online stale build');
});

// The typed case carried on: the first Run's import failed while the answer was only typed, so recovery declined. The
// learner submits, then presses Run again. An answer is saved and settled with what the page loaded at the start, so it
// makes no difference whether this tab has taken one before the deploy.

/** Typed answer, deploy, a Run that fails to import the sandbox, and recovery declining for the open work. */
async function failedRunWithTypedAnswer(page: Page, context: BrowserContext, release: Release, seen: Awaited<ReturnType<typeof watchRecovery>>, typed: string) {
  const { answer, run } = selfPacedActivity(page);
  await answer.fill(typed);
  const across = await runAcrossDeploy(page, context, release, seen);
  expect(seen.refreshReloads, 'precondition: the typed answer kept the tab').toBe(0);
  // Soft, so that without recovery the test goes on and fails on the second Run's missing reload.
  await expect.soft(page.locator('#keating-build-recovery-notice'), 'recovery declines for the typed answer, and says so').toContainText('Finish your work before reloading this page', { timeout: 5_000 });
  await expect(run, 'precondition: Run can be pressed again after the failed boot').toBeEnabled();
  return across;
}

/** Press Run again and expect recovery: one reload into the new build, `answers` still listed, and Run working. */
async function retryReachesRecovery(page: Page, seen: Awaited<ReturnType<typeof watchRecovery>>, { observer, before }: Awaited<ReturnType<typeof runAcrossDeploy>>, answers: string[]) {
  const { attempts, run, output } = selfPacedActivity(page);
  const earlierFailures = seen.importFailures.length;
  await run.click();
  await importFailed(seen, earlierFailures);
  await page.waitForTimeout(SETTLE_MS);
  expect(seen.refreshReloads, 'saved work: the second Run brings exactly one recovery reload (keating-refresh= document requests)').toBe(1);
  await expect(page.getByRole('heading', { name: COURSE_PLAN.title, level: 1 })).toBeVisible({ timeout: 30_000 });
  expect.soft(await deployVersion(page), 'the tab is on the new build').toBe('v2');
  await openAnsweredActivity(page);
  for (const text of answers) await expect.soft(attempts, 'the submitted answer is back').toContainText(text);
  await run.click();
  await expect.soft(output, 'Run works').toContainText('0.5', { timeout: 30_000 });
  expect.soft(seen.refreshReloads, 'still one recovery reload after running').toBeLessThanOrEqual(1);
  await expectNothingCleared(observer, before, seen, 'online stale build');
}

test('case 6c: stale build on a self-paced page: in a tab that has taken an answer, submitting and running again refreshes the tab', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const seen = await openSelfPacedActivity(page, context, authority, release);
  const { question, answer, attempts } = selfPacedActivity(page);
  const submit = question.getByRole('button', { name: 'Submit answer' });
  await answer.fill(TYPED_ANSWER);
  await submit.click();
  await expect(attempts).toContainText(TYPED_ANSWER);
  await expect(answer, 'precondition: nothing is left in the field').toHaveValue('');
  const second = 'two quarters is four eighths';

  const across = await failedRunWithTypedAnswer(page, context, release, seen, second);
  await submit.click();
  await expect(attempts.getByRole('listitem').filter({ hasText: second }), 'the second answer is saved in the old tab').toContainText('Saved');
  await expect(answer, 'precondition: nothing is left in the field').toHaveValue('');
  expect(seen.refreshReloads, 'precondition: submitting does not itself reload').toBe(0);

  await retryReachesRecovery(page, seen, across, [TYPED_ANSWER, second]);
});

test('case 6c: stale build on a self-paced page: after the failed Run, a first submit and another Run refreshes the tab', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const seen = await openSelfPacedActivity(page, context, authority, release);
  const { question, answer, attempts } = selfPacedActivity(page);

  const across = await failedRunWithTypedAnswer(page, context, release, seen, TYPED_ANSWER);
  await question.getByRole('button', { name: 'Submit answer' }).click();
  await expect(attempts, 'the answer is saved on the device').toContainText(TYPED_ANSWER);
  await expect(question.getByRole('group', { name: 'How does your answer compare?' })).toBeVisible();
  await expect.soft(answer, 'a submitted answer leaves the field').toHaveValue('', { timeout: 5_000 });
  observed.push({ afterSubmit: { attempts: await attempts.innerText(), field: await answer.inputValue(), page: (await page.locator('.self-paced__work').innerText()).split('\n').filter(line => /fail|could not/i.test(line)) } });

  await retryReachesRecovery(page, seen, across, [TYPED_ANSWER]);
  await question.getByRole('button', { name: 'It says some of this' }).click();
  await expect(attempts, 'the saved answer is compared on the new build').toContainText('You found part of it');
});

// Case 6d: a Labs coding challenge in TypeScript, in a chat lesson, default runtime. The chat session has booted the
// sandbox already; the TypeScript compiler is its own chunk, first asked for by "Run tests" (labs/coding-runner.ts,
// transpileTsToJs). The challenge catches the failure and shows it, so only the preload listener starts recovery. The
// challenge marks nothing as open work: only a solution the learner typed in counts (a field that holds their text).
const CODING_STARTER = 'function double(n: number): number {\n  return n * 2;\n}';
const CODING_SOLUTION = 'function double(n: number): number {\n  return n + n;\n}';
const CODING_INTRO = 'Here is a small TypeScript exercise.';
const CODING_REPLY = [
  CODING_INTRO,
  '',
  '```openui id=doubling-challenge',
  'root = LearningSurface([challenge], "Doubling", "", "ephemeral")',
  `challenge = CodingChallenge("double-it", "Double it", "Return twice n.", "typescript", ${JSON.stringify(CODING_STARTER)}, "double", ${JSON.stringify([{ id: 'two', label: 'two', args: [2], expected: 4 }])}, "ephemeral")`,
  '```',
].join('\n');
const TYPESCRIPT_CHUNK = /\/typescript-[^/]+\.js$/;
const PASSED = '1 / 1 sample tests passed';

async function openCodingChallenge(page: Page, context: BrowserContext, authority: FixtureAuthority, release: Release) {
  const seen = await watchRecovery(context, page);
  await openLesson(page, authority, release, CODING_REPLY, CODING_INTRO);
  const frame = replyBubbles(page).locator('[data-coding-challenge]');
  const challenge = {
    solution: frame.getByRole('textbox', { name: 'Your TypeScript solution' }),
    run: frame.getByRole('button', { name: 'Run tests', exact: true }),
    status: frame.locator('.coding-challenge__status'),
  };
  await expect(challenge.solution).toHaveValue(CODING_STARTER);
  await expect(challenge.run).toBeEnabled();
  await expect(composer(page), 'precondition: no unsent composer text').toHaveValue('');
  await settled(page);
  return { seen, ...challenge };
}

test('case 6d: stale build in a TypeScript coding challenge: with the starter code, Run tests refreshes the tab into the new build', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const { seen, solution, run, status } = await openCodingChallenge(page, context, authority, release);

  const { observer, before } = await runAcrossDeploy(page, context, release, seen, run, TYPESCRIPT_CHUNK);

  expect.soft(seen.refreshReloads, 'nothing typed: exactly one recovery reload (keating-refresh= document requests)').toBe(1);
  await composer(page).waitFor({ timeout: 30_000 });
  expect.soft(await deployVersion(page), 'the tab is on the new build').toBe('v2');
  await expect(solution, 'the challenge is back').toHaveValue(CODING_STARTER);
  await run.click();
  await expect.soft(status, 'Run tests works').toContainText(PASSED, { timeout: 30_000 });
  expect.soft(seen.refreshReloads, 'still one recovery reload after running').toBeLessThanOrEqual(1);
  await expectNothingCleared(observer, before, seen, 'online stale build');
});

test('case 6d: stale build in a TypeScript coding challenge: a typed solution keeps the tab when Run tests misses the compiler', async ({ page, context, release, authority, guard }) => {
  test.setTimeout(SANDBOX_CASE_TIMEOUT);
  guard.allow(REMOVED_ASSET, 'the old tab asks for a chunk the deploy removed');
  allowFailedImport(guard);
  const { seen, solution, run, status } = await openCodingChallenge(page, context, authority, release);
  await solution.fill(CODING_SOLUTION);

  const { observer, before, documents } = await runAcrossDeploy(page, context, release, seen, run, TYPESCRIPT_CHUNK);

  expect.soft(seen.refreshReloads, 'open work: no keating-refresh= reload').toBe(0);
  expect.soft(seen.documents - documents, 'open work: the tab must not load another document').toBe(0);
  expect.soft(await page.evaluate(() => (window as unknown as { qaSameDocument?: boolean }).qaSameDocument ?? false), 'open work: the learner is still in the same document').toBe(true);
  await expect.soft(page.locator('#keating-build-recovery-notice[role="status"]'), 'open work: recovery\'s notice says to finish the work before reloading')
    .toContainText('Finish your work before reloading this page', { timeout: 5_000 });
  await expect.soft(solution, 'open work: the typed solution is still there').toHaveValue(CODING_SOLUTION, { timeout: 5_000 });
  await expect.soft(status, 'the tests did not pass: the compiler is gone').not.toContainText(PASSED);
  // Recorded, not asserted: what the challenge says, and whether another Run tests asks for the compiler again.
  const first = { status: await status.innerText(), importFailures: seen.importFailures.length, requests: release.requests.length };
  await run.click();
  await page.waitForTimeout(SETTLE_MS);
  observed.push({ firstRun: first.status, secondRun: { status: await status.innerText(), newImportFailures: seen.importFailures.length - first.importFailures,
    compilerRequests: release.requests.slice(first.requests).filter(request => TYPESCRIPT_CHUNK.test(request.path)).length } });
  expect.soft(seen.refreshReloads, 'open work: still no reload after running again').toBe(0);
  await expect.soft(solution, 'open work: the typed solution is still there').toHaveValue(CODING_SOLUTION, { timeout: 5_000 });
  await expectNothingCleared(observer, before, seen, 'online stale build');
});
