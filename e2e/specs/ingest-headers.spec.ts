/**
 * KQ-024: only allow-listed request headers leave through the server's /ingest proxy.
 * Needs KEATING_E2E_POSTHOG=1 build, KEATING_E2E_HTTPS_GATEWAY=1 and KEATING_E2E_SERVER_CAPTURE.
 * The offline guard refuses every upstream and records what the proxy was about to send.
 * The last test is the other direction. It starts its own server (a free loopback port) whose PostHog
 * fetches go to a stub that answers with headers aimed at this origin, and runs the real SDK against it.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page, Response } from '@playwright/test';
import { test, expect } from '../fixtures/accounts';
import { signIn } from '../fixtures/app';
import { APP_URL } from '../fixtures/test';

const PH_TOKEN = 'phc_keating_e2e_fixture';
const CAPTURE = process.env.KEATING_E2E_SERVER_CAPTURE!;
const PATHS = ['/ingest', '/ingest/e/', '/ingest/array', `/ingest/array/${PH_TOKEN}/config.js`, '/ingest/static', '/ingest/static/web-vitals.js'];
const ALLOWED = ['accept', 'accept-encoding', 'content-encoding', 'content-length', 'content-type', 'user-agent', 'origin', 'referer'];
/** The learner's address: withheld, so PostHog neither stores nor geolocates it (coordinator, 2026-12-04). */
const CLIENT_ADDRESS = ['cf-connecting-ip', 'forwarded', 'true-client-ip', 'x-client-ip', 'x-forwarded-for', 'x-real-ip'];
const ADDRESS = '203.0.113.7';

interface Outbound { method: string; url: string; headers: Record<string, string> }
const captured = (): Outbound[] => fs.existsSync(CAPTURE)
	? fs.readFileSync(CAPTURE, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Outbound)
	: [];

async function createInvite(page: Page) {
	await signIn(page);
	await page.goto('/rooms');
	await page.getByRole('button', { name: 'New room' }).click();
	await page.getByLabel('Title', { exact: true }).fill(`Ingest ${randomUUID().slice(0, 6)}`);
	await page.getByText('When asked', { exact: true }).click();
	await page.getByRole('button', { name: 'Create room', exact: true }).click();
	await expect(page).toHaveURL(/\/rooms\/[^/]+$/);
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	await page.getByRole('button', { name: 'Create invite link' }).click();
	const link = new URL(await page.getByLabel('Invitation link').inputValue());
	return { link, secret: link.pathname.split('/').pop()! };
}

for (const account of ['signed out', 'signed in'] as const) {
	test(`KQ-024: ${account}, only allow-listed headers leave through /ingest`, async ({ page, learner, invitee }, testInfo) => {
		void learner;
		// The host is set-up only: answering its /ingest here keeps the capture to the invitee.
		await page.context().route(url => url.pathname.startsWith('/ingest'), route => new URL(route.request().url()).pathname.endsWith('.js')
			? route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
			: route.fulfill({ status: 200, json: { status: 1 } }));
		const { link, secret } = await createInvite(page);

		const guest = await invitee();
		guest.guard.allow(/Failed to load resource: .*502 .*\/ingest(\/|\?|\])/, 'the offline guard refuses the upstream');
		await guest.context.addInitScript(() => {
			if (location.protocol.startsWith('http')) localStorage.setItem('keating.analytics.preferences.v1', JSON.stringify({ captureEnabled: true, replayEnabled: true, arizeEvaluationEnabled: false }));
			const agent = navigator.userAgent.replace('HeadlessChrome', 'Chrome');
			Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => agent });
			Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
			Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
		});
		await guest.context.addCookies([{ name: 'ph_phc_retired_posthog', value: secret, url: APP_URL }, { name: 'keating_e2e_app_cookie', value: 'unrelated', url: APP_URL }]);
		const guestPage = await guest.context.newPage();
		const sent: Array<Promise<Record<string, string>>> = [];
		guest.context.on('request', request => {
			if (new URL(request.url()).pathname.startsWith('/ingest')) sent.push(request.allHeaders().catch(() => ({})));
		});

		if (account === 'signed in') await signIn(guestPage);
		const before = captured().length;
		await guestPage.goto(`${link.pathname}?from=email`);
		await expect(guestPage.getByRole('button', { name: account === 'signed in' ? 'Join as learner' : 'Check account' })).toBeVisible({ timeout: 60_000 });
		if (account === 'signed in') await expect.poll(async () => (await guest.context.cookies()).some(c => c.name === 'keating_course_session')).toBe(true);
		await guestPage.mouse.move(40, 40);
		await guestPage.mouse.move(200, 160, { steps: 5 });
		// From the invitation page: every proxy rule, with headers an app request might carry.
		await guestPage.evaluate(async paths => {
			// Client address headers too, as an edge proxy would add them, in mixed letter case.
			const headers = { authorization: 'DPoP fixture-access-token', dpop: 'fixture-proof', 'x-keating-course-account': 'fixture-account', 'x-api-key': 'fixture-key',
				'X-Forwarded-For': '203.0.113.7, 10.0.0.1', 'X-REAL-IP': '203.0.113.7', 'Cf-Connecting-Ip': '203.0.113.7', Forwarded: 'for=203.0.113.7', 'TRUE-CLIENT-IP': '203.0.113.7', 'x-client-ip': '203.0.113.7' };
			for (const path of paths) {
				await fetch(path, { headers, referrerPolicy: 'unsafe-url' }).catch(() => undefined);
				await fetch(path, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain', 'content-encoding': 'identity' }, body: 'x' }).catch(() => undefined);
			}
		}, PATHS);
		// Leaving the page flushes the SDK's queue by beacon.
		await guestPage.waitForTimeout(8_000);
		await guestPage.reload();
		await guestPage.waitForTimeout(6_000);

		const outbound = captured().slice(before).filter(r => /(^|\.)i\.posthog\.com$/.test(new URL(r.url).hostname));
		const browser = await Promise.all(sent);
		const names = [...new Set(outbound.flatMap(r => Object.keys(r.headers)))].sort();
		const findings = {
			browserRequests: browser.length,
			browserSentHeaderNames: [...new Set(browser.flatMap(h => Object.keys(h)))].sort(),
			browserSent: {
				courseSessionCookie: browser.filter(h => h.cookie?.includes('keating_course_session=')).length,
				appCookie: browser.filter(h => h.cookie?.includes('keating_e2e_app_cookie')).length,
				authorization: browser.filter(h => h.authorization).length,
				tokenInReferer: browser.filter(h => h.referer?.includes(secret)).length,
				clientAddress: browser.filter(h => CLIENT_ADDRESS.every(name => h[name]?.includes(ADDRESS))).length,
			},
			outboundRequests: outbound.length,
			outboundHeaderNames: names,
			notAllowed: names.filter(name => !ALLOWED.includes(name)),
			clientAddressOut: names.filter(name => CLIENT_ADDRESS.includes(name.toLowerCase())),
			requestsWithAddress: outbound.filter(r => Object.values(r.headers).some(v => v.includes(ADDRESS))).length,
			headersWithToken: [...new Set(outbound.flatMap(r => Object.entries(r.headers).filter(([, v]) => v.includes(secret)).map(([n]) => n)))],
			urlsWithToken: outbound.filter(r => r.url.includes(secret)).length,
			originValues: [...new Set(outbound.map(r => r.headers.origin ?? '(none)'))],
			refererValues: [...new Set(outbound.map(r => (r.headers.referer ?? '(none)').replaceAll(secret, '<ROOM-TOKEN>')))],
			// Which of the SDK's own requests would arrive with no Origin, and what Referer they have instead.
			withoutOrigin: [...new Set(outbound.filter(r => !r.headers.origin).map(r => `${r.method} ${new URL(r.url).pathname} referer=${(r.headers.referer ?? '(none)').replaceAll(secret, '<ROOM-TOKEN>')}`))],
		};
		const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<ROOM-TOKEN>');
		fs.writeFileSync(testInfo.outputPath('ingest-headers.json'), redacted);

		// Controls: the browser really did send what has to be dropped.
		expect(findings.browserSent.appCookie).toBeGreaterThan(0);
		expect(findings.browserSent.authorization).toBeGreaterThan(0);
		expect(findings.browserSent.tokenInReferer).toBeGreaterThan(0);
		if (account === 'signed in') expect(findings.browserSent.courseSessionCookie).toBeGreaterThan(0);
		expect(findings.browserSent.clientAddress, 'control: the page sent all six client address headers').toBeGreaterThan(0);
		for (const path of PATHS) {
			const upstream = path.replace(/^\/ingest/, '') || '/';
			for (const method of ['GET', 'POST']) expect(outbound.some(r => r.method === method && new URL(r.url).pathname === upstream), `${method} ${path} forwarded`).toBe(true);
		}
		expect.soft(findings.notAllowed, 'outbound header names outside the allow-list').toEqual([]);
		expect.soft(findings.clientAddressOut, 'client address headers sent to PostHog').toEqual([]);
		expect.soft(findings.requestsWithAddress, 'PostHog requests carrying the learner address').toBe(0);
		expect.soft(findings.headersWithToken, 'outbound headers carrying the room token').toEqual([]);
		expect.soft(findings.urlsWithToken).toBe(0);
		for (const value of findings.originValues) expect.soft(['(none)', new URL(APP_URL).origin]).toContain(value);
		for (const value of findings.refererValues) expect.soft(['(none)', `${new URL(APP_URL).origin}/`]).toContain(value);
	});
}

const OUTPUT = path.resolve(process.env.KEATING_E2E_OUTPUT ?? path.join(import.meta.dirname, '../../web/.output'));
const SDK_DIST = path.join(OUTPUT, '../node_modules/posthog-js/dist');
const REFUSED: Record<string, string> = {
	'set-cookie': 'keating_course_session=planted; Path=/', 'clear-site-data': '"cookies", "storage"',
	'content-security-policy': "default-src 'none'", 'content-security-policy-report-only': "default-src 'none'",
	'service-worker-allowed': '/', 'access-control-allow-origin': 'https://elsewhere.example', 'access-control-allow-credentials': 'true',
	'strict-transport-security': 'max-age=63072000', 'permissions-policy': 'microphone=()',
	link: '<https://elsewhere.example/x.js>; rel=preload; as=script', refresh: '60; url=https://elsewhere.example/',
	location: 'https://elsewhere.example/', 'content-disposition': 'attachment', 'cross-origin-opener-policy': 'unsafe-none',
	'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin', 'x-frame-options': 'ALLOWALL',
	'origin-agent-cluster': '?1', 'alt-svc': 'h3=":443"', nel: '{"report_to":"x","max_age":60}',
	'report-to': '{"group":"x","max_age":60,"endpoints":[]}', 'reporting-endpoints': 'default="https://reports.example"',
	'timing-allow-origin': '*', 'referrer-policy': 'unsafe-url', 'www-authenticate': 'Basic realm="x"', 'x-upstream': 'unlisted',
};
const REMOTE_CONFIG = {
	supportedCompression: ['gzip-js'], hasFeatureFlags: true, autocaptureExceptions: true, heatmaps: true, captureDeadClicks: true,
	capturePerformance: { web_vitals: true, network_timing: true }, sessionRecording: { endpoint: '/s/' }, surveys: false,
};
const RETRY_AFTER_SECONDS = 15;
/** Every origin outside this server that the app asks for; each is aborted before it is resolved. */
const KNOWN_OUTSIDE = ['https://fonts.googleapis.com'];
/**
 * Switches for checking the response test itself, none on unless named in KEATING_E2E_INGEST_FAULTS
 * (comma list).
 * - skip-read: the headers of the /flags response are never read. The test must fail.
 * - outside: the page asks for an origin the suite does not know (aborted like any other). The test must fail.
 * - late-reads: every header read is 25 s late. The test must still pass, because it waits for them.
 */
const FAULT_NAMES = ['late-reads', 'skip-read', 'outside'];
const FAULTS = (process.env.KEATING_E2E_INGEST_FAULTS ?? '').split(',').filter(Boolean);
/** The app sets these on every response itself; its values, never the stub's, must be what arrives. */
const APP_OWN: Record<string, string> = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' };

async function freePort() {
	const probe = http.createServer();
	await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
	const { port } = probe.address() as AddressInfo;
	await new Promise(resolve => probe.close(resolve));
	return port;
}

test('KQ-024: what the analytics host answers cannot act on this origin, and analytics still works', async ({ browser }, testInfo) => {
	test.setTimeout(240_000);
	expect(FAULTS.filter(fault => !FAULT_NAMES.includes(fault)), 'unknown fault names').toEqual([]);
	const arrived: Array<{ at: number; method: string; url: string }> = [];
	const scripts = new Map<string, string>();
	let failedAt = 0;
	const upstream = http.createServer((request, response) => {
		let received = 0;
		request.on('data', (chunk: Buffer) => { received += chunk.length; }).on('end', () => {
		const url = new URL(request.url!, 'http://stub');
		const [, host, ...rest] = url.pathname.split('/');
		const route = `/${rest.join('/')}`;
		arrived.push({ at: Date.now(), method: request.method!, url: `${host}${route}${url.search}` });
		let status = 200;
		let type = 'application/json';
		let text = JSON.stringify({ status: 1 });
		const extra: Record<string, string> = {};
		if (route === `/array/${PH_TOKEN}/config.js`) {
			type = 'application/javascript';
			text = `window._POSTHOG_REMOTE_CONFIG=window._POSTHOG_REMOTE_CONFIG||{};window._POSTHOG_REMOTE_CONFIG[${JSON.stringify(PH_TOKEN)}]={config:${JSON.stringify(REMOTE_CONFIG)},siteApps:[]};`;
		} else if (route === `/array/${PH_TOKEN}/config`) {
			text = JSON.stringify(REMOTE_CONFIG);
		} else if (route.startsWith('/static/') && route.endsWith('.js')) {
			type = 'application/javascript';
			const file = path.join(SDK_DIST, path.basename(route));
			text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
		} else if (route.startsWith('/flags')) {
			text = JSON.stringify({ flags: { 'kq-relay-flag': { key: 'kq-relay-flag', enabled: true, reason: { code: 'condition_match' }, metadata: { id: 1, version: 1 } } }, errorsWhileComputingFlags: false, requestId: 'kq' });
		} else if (route === '/e/' && request.method === 'POST' && received > 1 && !failedAt) {
			// The SDK's own capture; the probes below send one byte.
			failedAt = Date.now();
			status = 503;
			extra['retry-after'] = String(RETRY_AFTER_SECONDS);
		}
		if (type === 'application/javascript') scripts.set(route, text);
		const body = gzipSync(text);
		response.writeHead(status, { ...REFUSED, ...extra, 'content-type': type, 'content-encoding': 'gzip', 'content-length': body.length, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
		response.end(body);
		});
	});
	await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));

	const preload = testInfo.outputPath('stub-posthog.mjs');
	fs.writeFileSync(preload, `const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
	return url.hostname.endsWith('.posthog.com') ? original(process.env.KQ_STUB + '/' + url.hostname + url.pathname + url.search, init) : original(input, init);
};
`);
	const port = await freePort();
	const state = testInfo.outputPath('server-state');
	fs.mkdirSync(state, { recursive: true });
	const origin = `http://127.0.0.1:${port}`;
	const server = spawn('node', ['--import', path.join(import.meta.dirname, '../support/offline-guard.mjs'), '--import', preload, path.join(OUTPUT, 'server/index.mjs')], {
		cwd: state,
		stdio: 'ignore',
		env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', NITRO_PORT: String(port), NITRO_HOST: '127.0.0.1', NODE_ENV: 'production',
			KEATING_SERVER_STATE_DIR: state, KEATING_COURSES_STORAGE_DIR: path.join(state, 'courses'), KEATING_SHARE_STORAGE_DIR: path.join(state, 'share'),
			KQ_STUB: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
			// The suite's teardown also sees anything this server tries to reach.
			...(process.env.KEATING_E2E_SERVER_BLOCKS ? { KEATING_E2E_SERVER_BLOCKS: process.env.KEATING_E2E_SERVER_BLOCKS } : {}) },
	});
	const context = await browser.newContext({ serviceWorkers: 'block' });
	try {
		await expect.poll(() => fetch(`${origin}/`).then(r => r.ok, () => false), { timeout: 60_000 }).toBe(true);
		await context.addInitScript(() => {
			localStorage.setItem('keating.analytics.preferences.v1', JSON.stringify({ captureEnabled: true, replayEnabled: true, arizeEvaluationEnabled: false }));
			const agent = navigator.userAgent.replace('HeadlessChrome', 'Chrome');
			Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => agent });
			Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
			Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
		});
		// This context is not the suite's guarded one: abort anything but loopback before it is resolved.
		const outside: string[] = [];
		await context.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname), route => {
			outside.push(new URL(route.request().url()).origin);
			return route.abort('blockedbyclient');
		});
		await context.addCookies([{ name: 'keating_e2e_app_cookie', value: 'unrelated', url: origin }]);
		const page = await context.newPage();
		const logged: string[] = [];
		page.on('console', message => { if (/posthog|ingest|CORS|MIME|Content Security|Failed to load/i.test(message.text())) logged.push(`${message.type()}: ${message.text()}`); });
		const seen: Array<{ path: string; status: number; headers: Record<string, string>; body: Promise<string> }> = [];
		const raw: Array<Promise<Array<{ name: string; value: string }>>> = [];
		const reads: Array<Promise<void>> = [];
		const collect = (response: Response) => {
			const { pathname } = new URL(response.url());
			if (!pathname.startsWith('/ingest')) return;
			raw.push(response.headersArray().catch(() => []));
			// A beacon or keepalive body may never be readable, so each read is bounded.
			const body = Promise.race([response.text().catch(() => '<unread>'), new Promise<string>(resolve => setTimeout(resolve, 20_000, '<unread>'))]);
			seen.push({ path: pathname, status: response.status(), headers: {}, body });
			const row = seen[seen.length - 1]!;
			const read = async () => {
				if (FAULTS.includes('late-reads')) await new Promise(resolve => setTimeout(resolve, 25_000));
				if (FAULTS.includes('skip-read') && pathname === '/ingest/flags/') return;
				row.headers = await response.allHeaders();
			};
			reads.push(read().catch(() => undefined));
		};
		page.on('response', collect);

		await page.goto(origin);
		if (FAULTS.includes('outside')) await page.evaluate(() => fetch('https://kq-unknown-origin.invalid/x').catch(() => undefined));
		await page.evaluate(() => localStorage.setItem('kq_origin_marker', 'kept'));
		await page.mouse.move(40, 40);
		await page.mouse.move(200, 160, { steps: 5 });
		await page.mouse.click(200, 160);
		// Every proxy rule, whatever the SDK happens to ask for.
		await page.evaluate(async paths => {
			for (const target of paths) {
				await fetch(target).then(r => r.text()).catch(() => undefined);
				await fetch(target, { method: 'POST', body: 'x' }).then(r => r.text()).catch(() => undefined);
			}
		}, PATHS);
		await expect.poll(() => arrived.filter(r => r.url.startsWith('us.i.posthog.com/e/') && r.url.includes('retry_count=1')).length, { timeout: 90_000 }).toBeGreaterThan(0).catch(() => undefined);
		await page.waitForTimeout(3_000);
		// No more rows, and every row's headers read before anything looks at them.
		page.off('response', collect);
		await Promise.all(reads);

		const retried = arrived.find(r => r.url.startsWith('us.i.posthog.com/e/') && r.url.includes('retry_count=1'));
		const sdk = await page.evaluate(token => {
			const w = window as unknown as { _POSTHOG_REMOTE_CONFIG?: Record<string, unknown>; __PosthogExtensions__?: Record<string, unknown> };
			// The SDK splits its storage over several `ph_<token>_posthog*` entries; flags are not in the main one.
			const entries = Object.keys(localStorage).filter(key => key.startsWith(`ph_${token}_posthog`));
			const stored = Object.assign({}, ...entries.map(key => JSON.parse(localStorage.getItem(key)!) as object)) as Record<string, unknown>;
			return {
				remoteConfigLoaded: Boolean(w._POSTHOG_REMOTE_CONFIG?.[token]),
				extensions: Object.keys(w.__PosthogExtensions__ ?? {}).sort(),
				storageKeys: entries.sort(),
				flags: stored.$enabled_feature_flags ?? null,
				marker: localStorage.getItem('kq_origin_marker'),
			};
		}, PH_TOKEN);
		const cookies = (await context.cookies()).map(c => c.name);
		const own = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding']);
		const assets = await Promise.all(seen.filter(r => r.path.endsWith('.js') && r.headers['content-type']).map(async r => ({
			path: r.path, status: r.status, type: r.headers['content-type'], encoding: r.headers['content-encoding'] ?? '(decoded by the server)',
			intact: (await r.body) === scripts.get(r.path.replace(/^\/ingest/, '')),
		})));
		const posts = await Promise.all(seen.filter(r => /^\/ingest\/(e|flags|s)\/$/.test(r.path)).map(async r => ({ path: r.path, status: r.status, type: r.headers['content-type'], body: (await r.body).slice(0, 60) })));
		const rawHeaders = await Promise.all(raw);
		const findings = {
			faults: FAULTS,
			responses: seen.length,
			upstreamResponses: arrived.length,
			setCookieResponses: rawHeaders.filter(list => list.some(h => h.name.toLowerCase() === 'set-cookie')).length,
			headerNames: [...new Set(seen.flatMap(r => Object.keys(r.headers)))].sort(),
			refusedSeen: Object.entries(REFUSED).filter(([name, value]) => seen.some(r => r.headers[name]?.includes(value))).map(([name]) => name),
			// Any row without the header is recorded as `(absent)`: `toEqual` can overlook an `undefined` in the list.
			appOwn: Object.fromEntries(Object.keys(APP_OWN).map(name => [name, [...new Set(seen.map(r => r.headers[name] ?? '(absent)'))]])),
			cookies, marker: sdk.marker, remoteConfigLoaded: sdk.remoteConfigLoaded, extensions: sdk.extensions, storageKeys: sdk.storageKeys, flags: sdk.flags,
			assets: [...new Map(assets.map(a => [JSON.stringify(a), a])).values()],
			posts: [...new Map(posts.map(p => [`${p.path} ${p.status}`, p])).values()],
			retryDelaySeconds: failedAt && retried ? (retried.at - failedAt) / 1000 : null,
			outsideBlocked: [...new Set(outside)],
			upstreamPaths: [...new Set(arrived.map(r => `${r.method} ${r.url.split('?')[0]}`))].sort(),
			console: [...new Set(logged)].slice(0, 20),
		};
		fs.writeFileSync(testInfo.outputPath('ingest-response-headers.json'), JSON.stringify(findings, null, 2));

		expect(findings.responses).toBeGreaterThan(PATHS.length);
		// Every stub answer has a content type, so a row without one is a row whose headers were not read.
		expect.soft(seen.filter(r => !r.headers['content-type']).map(r => r.path), 'responses with no headers read').toEqual([]);
		expect.soft(findings.outsideBlocked, 'origins outside this server').toEqual(KNOWN_OUTSIDE);
		// `cache-control` and `vary` here are the app's too: its route rule overrides the host's.
		expect.soft(findings.headerNames.filter(name => !own.has(name)).sort(), 'response header names the browser saw').toEqual(
			['cache-control', 'content-type', ...Object.keys(APP_OWN), 'retry-after', 'vary', 'x-content-type-options'].sort());
		expect.soft(findings.appOwn).toEqual(Object.fromEntries(Object.entries(APP_OWN).map(([name, value]) => [name, [value]])));
		// Every stub answer carries a Set-Cookie, so this cannot pass for want of one.
		expect(findings.upstreamResponses).toBeGreaterThan(0);
		expect.soft(findings.setCookieResponses, 'no set-cookie is relayed').toBe(0);
		expect.soft(findings.refusedSeen, 'refused headers the browser saw').toEqual([]);
		expect.soft(findings.cookies, 'the origin keeps its cookies').toContain('keating_e2e_app_cookie');
		expect.soft(findings.cookies).not.toContain('keating_course_session');
		expect.soft(findings.marker, 'the origin keeps its storage').toBe('kept');
		expect.soft(findings.remoteConfigLoaded, 'array config.js ran').toBe(true);
		expect.soft(findings.extensions.length, 'static scripts ran').toBeGreaterThan(0);
		expect.soft(findings.flags, '/flags was usable').toEqual({ 'kq-relay-flag': true });
		expect.soft(findings.assets.some(a => a.path.startsWith('/ingest/static/'))).toBe(true);
		for (const asset of findings.assets) expect.soft(asset, 'asset loads decoded, with its type').toMatchObject({ status: 200, type: 'application/javascript', intact: true });
		expect.soft(findings.posts.some(p => p.path === '/ingest/e/' && p.status === 200 && p.body === '{"status":1}'), '/e/ was usable').toBe(true);
		expect.soft(findings.retryDelaySeconds, 'the SDK waited as Retry-After asked').toBeGreaterThanOrEqual(RETRY_AFTER_SECONDS - 0.5);
	} finally {
		await context.close();
		server.kill();
		upstream.closeAllConnections();
		upstream.close();
	}
});
