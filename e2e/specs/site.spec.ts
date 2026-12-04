/**
 * RT2: the website build (KEATING_E2E_BUILD_TARGET=site). These routes exist only there; the app build
 * leaves them out (web/src/App.tsx routeTree, web/nitro.config.ts ignore list), so the spec skips on it.
 *
 * Redirects to the documentation and blog sites are read as HTTP answers from the local server
 * (no browser navigation leaves loopback). A browser click that would leave for those sites is answered
 * by the suite's network guard (aborted, and failed as a live-service request), so none is clicked here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, APP_URL } from '../fixtures/test';

const OUTPUT = path.resolve(process.env.KEATING_E2E_OUTPUT ?? path.join(import.meta.dirname, '../../web/.output'));
const STAMP = (() => { try { return fs.readFileSync(path.join(OUTPUT, 'e2e-build.txt'), 'utf8'); } catch { return ''; } })();
test.skip(!/\btarget=site\b/.test(STAMP), 'needs a KEATING_E2E_BUILD_TARGET=site build');

const DOCS = 'https://docs.keating.help/';  // web/src/lib/tutorial-links.ts DOCUMENTATION_URL
const BLOG = 'https://blog.keating.help/';  // web/src/lib/blog-links.ts BLOG_URL

const PAGES: Array<[string, RegExp]> = [
	['/', /What do you keep looking up\?/],  // web/src/components/landing-first-lessons.ts, the default opening
	['/paper', /Keating: A Metaharness for/i],
	['/download', /Download/i],
	['/pricing', /Plans/i],
	['/terms', /Terms of Service/i],
	['/privacy', /Privacy Policy/i],
	// This heading is the title of one commit (the `title` prop in web/src/pages/LatestCommitReview.tsx). It must change
	// here whenever that page is moved to another commit.
	['/review/latest-commit', /Fix web agent project file access/],
];

for (const [route, heading] of PAGES) {
	test(`RT2 site page ${route} renders its own content`, async ({ page }) => {
		const response = await page.goto(route);
		expect(response?.status(), `${route} answers`).toBeLessThan(400);
		await expect(page.locator('main:visible, h1:visible, h2:visible, [role="heading"]:visible').first()).toBeVisible();
		await expect(page.getByRole('heading', { name: heading }).first(), `${route} heading`).toBeVisible();
		// Not the app's not-found page.
		await expect(page.getByRole('heading', { name: /this page isn.t here/i })).toHaveCount(0);
	});
}

// The `request` fixture does not go through the context's network guard, so these only run against a loopback app.
const LOOPBACK_APP = ['127.0.0.1', 'localhost'].includes(new URL(APP_URL).hostname);
const NOT_LOOPBACK = 'KEATING_E2E_APP_URL is not loopback, and the request fixture bypasses the network guard';

// HTTP redirects answered by the site server (web/server/routes/tutorial.ts and blog/[...path].ts).
for (const [route, location] of [
	['/tutorial', DOCS],
	['/tutorial/', DOCS],
	['/blog', BLOG],
	['/blog/', BLOG],
	['/blog/first-post', `${BLOG}blog/first-post`],
	['/blog/first-post/?utm_source=share', `${BLOG}blog/first-post/?utm_source=share`],
] as const) {
	test(`RT2 ${route} redirects to ${location}`, async ({ request }) => {
		test.skip(!LOOPBACK_APP, NOT_LOOPBACK);
		const response = await request.get(new URL(route, APP_URL).toString(), { maxRedirects: 0 });
		expect([301, 302, 307, 308], `${route} status`).toContain(response.status());
		expect(response.headers()['location'], `${route} Location`).toBe(location);
	});
}

test('RT2 a path that only starts with "blog" is not sent to the blog', async ({ request }) => {
	test.skip(!LOOPBACK_APP, NOT_LOOPBACK);
	const response = await request.get(new URL('/blogger', APP_URL).toString(), { maxRedirects: 0 });
	// No server route claims /blogger, so the site answers it like any unknown path: 200 with its app shell.
	// A 308 here would mean the blog redirect had matched by prefix.
	expect(response.status(), '/blogger status').toBe(200);
	expect(response.headers()['content-type'], '/blogger is a page').toMatch(/^text\/html/);
	expect(response.headers()['location'], '/blogger Location').toBeUndefined();
});

test('RT2 the pricing page states what is available without calling a payment provider', async ({ page, context, network }) => {
	// A checkout from here would go to this app's /api/notorganic/provider/checkout, or, with the public client this
	// build has configured, to the gateway's /v1/billing/checkout. Both are loopback, so `network.blocked` sees neither.
	const apiCalls: string[] = [];
	context.on('request', request => {
		const url = new URL(request.url());
		if (['127.0.0.1', 'localhost'].includes(url.hostname) && /^\/(api|v1)\//.test(url.pathname)) apiCalls.push(`${request.method()} ${url.pathname}`);
	});
	await page.goto('/pricing');
	await expect(page.getByRole('heading', { name: /Plans/i }).first()).toBeVisible();
	await page.waitForLoadState('networkidle');
	// Every plan action is a link or button the learner can see; none opens a checkout on load.
	const actions = page.getByRole('main').getByRole('link').or(page.getByRole('main').getByRole('button'));
	expect(await actions.count(), 'pricing offers at least one action').toBeGreaterThan(0);
	expect(network.blocked.filter(entry => /stripe|polar|checkout/i.test(entry.url)), 'no checkout request on load').toEqual([]);
	expect(apiCalls.filter(call => /checkout|billing|payment/i.test(call)), 'no checkout, billing or payment API request on load').toEqual([]);
});
