/**
 * KQ-014 / KQ-018: a room invite token must not reach PostHog from a signed-out first landing.
 * Needs a PostHog build and the HTTPS gateway:
 *   KEATING_E2E_POSTHOG=1 e2e/scripts/build.sh <repo>
 *   KEATING_E2E_HTTPS_GATEWAY=1 playwright test specs/analytics-privacy.spec.ts --workers 1
 *
 * In the payload cases every /ingest request is answered here and none reaches the server's PostHog
 * proxy. Bodies are fully decoded, including replay's inner gzip.
 *
 * The proxy cases answer nothing: requests reach the server's /ingest proxy, whose outbound fetch the
 * offline guard refuses and records. They need KEATING_E2E_SERVER_CAPTURE=<file>, and leave the
 * PostHog hosts in KEATING_E2E_SERVER_BLOCKS.
 *
 * Two departures from a learner's browser, both needed to see everything:
 * - Browser routing cannot claim sendBeacon flushes, so the page records their bytes instead of sending.
 * - posthog-js skips replay network timing on 127.0.0.1, so the recorder is served from node_modules
 *   with its list of local host names emptied.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { BrowserContext, Page, Route } from '@playwright/test';
import { test, expect, HTTPS_GATEWAY } from '../fixtures/accounts';
import { signIn } from '../fixtures/app';
import { APP_URL } from '../fixtures/test';

const OUTPUT = path.resolve(process.env.KEATING_E2E_OUTPUT ?? path.join(import.meta.dirname, '../../web/.output'));
const POSTHOG_DIST = path.resolve(OUTPUT, '../node_modules/posthog-js/dist');
const PH_TOKEN = 'phc_keating_e2e_fixture';
const REMOTE_CONFIG = {
	supportedCompression: ['gzip', 'gzip-js'],
	hasFeatureFlags: true,
	sessionRecording: { endpoint: '/s/' },
	capturePerformance: { network_timing: true, web_vitals: true },
	heatmaps: true,
	surveys: false,
	siteApps: [],
};

interface Ingest {
	method: string;
	url: string;
	headers: Record<string, string>;
	hasBody: boolean;
	/** URL query and body after every decoding layer, as one JSON string. */
	decoded: string;
	value: unknown;
	/** Set for a sendBeacon flush: the path of the page that sent it. */
	beaconPage?: string;
}

const isGzip = (bytes: Buffer) => bytes[0] === 0x1f && bytes[1] === 0x8b;

function entryFor(method: string, href: string, headers: Record<string, string>, body: Buffer | null, beaconPage?: string): Ingest {
	const url = new URL(href);
	const query = Object.fromEntries(url.searchParams);
	const value = {
		query: query.data ? { ...query, data: expand(parse(decodeData(query.data))) } : query,
		body: body?.length ? decodeBody(body) : null,
	};
	return { method, url: url.pathname + url.search, headers, hasBody: !!body?.length, decoded: JSON.stringify({ path: url.pathname, ...value }), value, beaconPage };
}

/** Move the beacons the page recorded into the log. Call while the page is on the app origin. */
async function drainBeacons(page: Page, log: Ingest[]) {
	const stored: Array<{ url: string; page: string; body: string | null }> = await page.evaluate(() => {
		const items = JSON.parse(localStorage.getItem('__e2e_beacons') ?? '[]');
		localStorage.removeItem('__e2e_beacons');
		return items;
	});
	for (const beacon of stored) log.push(entryFor('POST', beacon.url, {}, beacon.body ? Buffer.from(beacon.body, 'base64') : null, beacon.page));
}

/** Parse JSON and open the strings replay gzips one by one inside an event. */
function expand(value: unknown): unknown {
	if (typeof value === 'string') {
		if (value.charCodeAt(0) !== 0x1f || value.charCodeAt(1) !== 0x8b) return value;
		return expand(parse(gunzipSync(Buffer.from(value, 'latin1')).toString('utf8')));
	}
	if (Array.isArray(value)) return value.map(expand);
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expand(item)]));
	return value;
}

function parse(text: string): unknown {
	try { return JSON.parse(text); } catch { return text; }
}

function decodeBody(bytes: Buffer): unknown {
	let text = (isGzip(bytes) ? gunzipSync(bytes) : bytes).toString('utf8');
	if (text.startsWith('data=')) text = decodeData(new URLSearchParams(text).get('data')!);
	return expand(parse(text));
}

/** The `data=` form: base64, sometimes of gzip, sometimes plain JSON. */
function decodeData(data: string): string {
	if (/^[\[{]/.test(data)) return data;
	const bytes = Buffer.from(data, 'base64');
	return (isGzip(bytes) ? gunzipSync(bytes) : bytes).toString('utf8');
}

/** Learner state before the app loads: analytics and replay on, and not mistaken for a bot. */
async function prepare(context: BrowserContext, { recordBeacons = true } = {}) {
	await context.addInitScript((recordBeacons: boolean) => {
		// The stored preference Settings writes (lib/analytics-preferences.ts). about:blank has no storage.
		if (location.protocol.startsWith('http')) localStorage.setItem('keating.analytics.preferences.v1', JSON.stringify({ captureEnabled: true, replayEnabled: true, arizeEvaluationEnabled: false }));
		// posthog-js drops every event from an automated or headless browser.
		const agent = navigator.userAgent.replace('HeadlessChrome', 'Chrome');
		Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => agent });
		Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
		Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
		if (!recordBeacons) return;
		// Unload flushes: keep the bytes in storage, synchronously, and send nothing.
		const NativeBlob = window.Blob;
		const parts = new WeakMap<Blob, unknown[]>();
		const RecordingBlob = class extends NativeBlob {
			constructor(content?: BlobPart[], options?: BlobPropertyBag) {
				super(content, options);
				if (content) parts.set(this, Array.from(content));
			}
		};
		Object.defineProperty(RecordingBlob, Symbol.hasInstance, { value: (item: unknown) => NativeBlob.prototype.isPrototypeOf(item as object) });
		window.Blob = RecordingBlob;
		navigator.sendBeacon = (url, data) => {
			const content = typeof data === 'string' ? [data] : parts.get(data as Blob);
			let body: string | null = null;
			if (content?.every(part => typeof part === 'string' || part instanceof ArrayBuffer || ArrayBuffer.isView(part))) {
				const bytes = content.flatMap(part => Array.from(typeof part === 'string' ? new TextEncoder().encode(part)
					: part instanceof ArrayBuffer ? new Uint8Array(part) : new Uint8Array((part as ArrayBufferView).buffer, (part as ArrayBufferView).byteOffset, (part as ArrayBufferView).byteLength)));
				body = btoa(bytes.map(byte => String.fromCharCode(byte)).join(''));
			}
			const stored = JSON.parse(localStorage.getItem('__e2e_beacons') ?? '[]');
			stored.push({ url: new URL(String(url), location.href).href, page: location.pathname, body });
			localStorage.setItem('__e2e_beacons', JSON.stringify(stored));
			return true;
		};
	}, recordBeacons);
}

async function recordIngest(page: Page, log: Ingest[], unserved: string[]) {
	const ingest = (url: URL) => url.origin === new URL(APP_URL).origin && url.pathname.startsWith('/ingest/');
	const answer = async (route: Route) => {
		const request = route.request();
		const url = new URL(request.url());
		log.push(entryFor(request.method(), request.url(), await request.allHeaders(), request.postDataBuffer()));
		if (url.pathname.startsWith('/ingest/static/')) {
			const file = path.join(POSTHOG_DIST, path.basename(url.pathname));
			if (fs.existsSync(file)) {
				let script = fs.readFileSync(file, 'utf8');
				if (path.basename(file) === 'lazy-recorder.js') {
					const localHosts = '["localhost","127.0.0.1"]';
					if (!script.includes(localHosts)) unserved.push(`${url.pathname}: localhost list not found`);
					script = script.replace(localHosts, '[]');
				}
				return route.fulfill({ status: 200, contentType: 'application/javascript', body: script });
			}
			unserved.push(url.pathname);
			return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
		}
		if (url.pathname.endsWith('/config.js')) {
			return route.fulfill({ status: 200, contentType: 'application/javascript', body: `window._POSTHOG_REMOTE_CONFIG=window._POSTHOG_REMOTE_CONFIG||{};window._POSTHOG_REMOTE_CONFIG[${JSON.stringify(PH_TOKEN)}]={config:${JSON.stringify(REMOTE_CONFIG)},siteApps:[]};` });
		}
		if (url.pathname.startsWith('/ingest/array/')) return route.fulfill({ status: 200, json: REMOTE_CONFIG });
		if (/\/(flags|decide)\/?$/.test(url.pathname)) {
			return route.fulfill({ status: 200, json: { flags: {}, featureFlags: {}, featureFlagPayloads: {}, errorsWhileComputingFlags: false, sessionRecording: REMOTE_CONFIG.sessionRecording } });
		}
		return route.fulfill({ status: 200, json: { status: 1 } });
	};
	await page.route(ingest, answer);
	// Unload flushes (sendBeacon) are not claimed by the page's route once the page is leaving.
	await page.context().route(ingest, answer);
}

/** Every object anywhere in the decoded payloads. */
function objects(log: Ingest[]): Array<Record<string, any>> {
	const found: Array<Record<string, any>> = [];
	const walk = (value: unknown) => {
		if (!value || typeof value !== 'object') return;
		if (!Array.isArray(value)) found.push(value as Record<string, any>);
		Object.values(value).forEach(walk);
	};
	log.forEach(entry => walk(entry.value));
	return found;
}

const pageviews = (log: Ingest[]) => objects(log).filter(o => o.event === '$pageview');
const metaHrefs = (log: Ingest[]) => objects(log).filter(o => o.type === 4 && typeof o.data?.href === 'string').map(o => o.data.href as string);
const networkNames = (log: Ingest[]) => objects(log).filter(o => o.plugin === 'rrweb/network@1').flatMap(o => (o.payload?.requests ?? []).map((r: { name?: string }) => r.name ?? ''));
const flagCalls = (log: Ingest[]) => log.filter(entry => /\/(flags|decide)\/?(\?|$)/.test(entry.url));

/** posthog-js's own storage, as the browser holds it right now. */
async function persisted(context: BrowserContext, page: Page, secret: string) {
	const storage = await page.evaluate(() => {
		const read = (store: Storage) => Object.fromEntries(Object.keys(store).filter(key => /^(ph_|__ph)/.test(key)).map(key => [key, store.getItem(key) ?? '']));
		return { localStorage: read(localStorage), sessionStorage: read(sessionStorage) };
	});
	const cookies = Object.fromEntries((await context.cookies()).filter(c => /^(ph_|__ph)/.test(c.name)).map(c => [c.name, decodeURIComponent(c.value)]));
	const report = (entries: Record<string, string>) => ({
		keys: Object.keys(entries),
		containsToken: Object.values(entries).some(value => value.includes(secret)),
		tokenIn: Object.values(entries).flatMap(value => {
			const parsed = parse(value);
			return parsed && typeof parsed === 'object' ? Object.entries(parsed).filter(([, item]) => JSON.stringify(item).includes(secret)).map(([key]) => key) : value.includes(secret) ? ['(value)'] : [];
		}),
	});
	return { cookie: report(cookies), localStorage: report(storage.localStorage), sessionStorage: report(storage.sessionStorage) };
}

/** The signed-in host makes a room and an invitation link for it. */
async function createInvite(page: Page) {
	await signIn(page);
	await page.goto('/rooms');
	await page.getByRole('button', { name: 'New room' }).click();
	await page.getByLabel('Title', { exact: true }).fill(`Privacy ${randomUUID().slice(0, 6)}`);
	await page.getByText('When asked', { exact: true }).click();
	await page.getByRole('button', { name: 'Create room', exact: true }).click();
	await expect(page).toHaveURL(/\/rooms\/[^/]+$/);
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	await page.getByRole('button', { name: 'Create invite link' }).click();
	const link = new URL(await page.getByLabel('Invitation link').inputValue());
	const secret = link.pathname.split('/').pop()!;
	expect(link.pathname).toMatch(/^\/rooms\/join\/[A-Za-z0-9_-]{20,}$/);
	return { link, secret };
}

function needsPostHogBuild() {
	test.skip(!HTTPS_GATEWAY, 'needs KEATING_E2E_HTTPS_GATEWAY=1');
	// Other builds have PostHog off, so these checks are skipped there instead of failing the regular suite.
	test.skip(!fs.readFileSync(path.join(OUTPUT, 'e2e-build.txt'), 'utf8').includes('posthog=1'), 'needs a KEATING_E2E_POSTHOG=1 build');
}

test('KQ-014: a signed-out first landing on a room invite sends PostHog no invite token', async ({ page, context, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	void learner;
	const hostLog: Ingest[] = [];
	const guestLog: Ingest[] = [];
	const unserved: string[] = [];

	await prepare(context);
	await recordIngest(page, hostLog, unserved);
	const { link, secret } = await createInvite(page);

	const guest = await invitee();
	await prepare(guest.context);
	const guestPage = await guest.context.newPage();
	await recordIngest(guestPage, guestLog, unserved);
	const everyIngest: string[] = [];
	guest.context.on('request', request => {
		if (new URL(request.url()).pathname.startsWith('/ingest/')) everyIngest.push(request.url());
	});

	// The first thing this browser ever loads is the invitation, signed out, with a query and a hash.
	await guestPage.goto(`${link.pathname}?from=email#top`);
	await expect(guestPage.getByRole('button', { name: 'Check account' })).toBeVisible();
	// Replay holds its first snapshot back until it has seen the learner do something.
	await guestPage.mouse.move(40, 40);
	await guestPage.mouse.move(200, 160, { steps: 5 });
	await expect.poll(() => pageviews(guestLog).length, { message: 'first $pageview', timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => metaHrefs(guestLog).length, { message: 'first replay snapshot', timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => flagCalls(guestLog).length, { message: 'first flags request', timeout: 30_000 }).toBeGreaterThan(0);
	const atLanding = await persisted(guest.context, guestPage, secret);

	await guestPage.getByRole('button', { name: 'Check account' }).click();
	const before = guestLog.length;
	await guestPage.getByRole('button', { name: 'Sign up / Sign in' }).click();
	await expect(guestPage.getByRole('button', { name: 'Join as learner' })).toBeVisible({ timeout: 60_000 });
	expect(new URL(guestPage.url()).pathname).toBe(link.pathname);
	await guestPage.mouse.move(60, 80, { steps: 5 });
	// Let the returned page send its events, snapshots, network timings and flags request.
	await expect.poll(() => flagCalls(guestLog.slice(before)).length, { message: 'flags after returning', timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => networkNames(guestLog).filter(name => name.includes('/api/rooms/invites/')).length, { message: 'invite API network timing', timeout: 30_000 }).toBeGreaterThan(0);
	await guestPage.waitForTimeout(8_000);
	const afterReturn = await persisted(guest.context, guestPage, secret);
	// Leaving the invitation document makes the SDK flush what is queued, with its $pageleave.
	await guestPage.reload();
	await guestPage.mouse.move(90, 90, { steps: 5 });
	await expect(guestPage.getByRole('button', { name: 'Join as learner' })).toBeVisible();
	await guestPage.waitForTimeout(5_000);
	await guestPage.getByRole('button', { name: 'Join as learner' }).click();
	await expect(guestPage).toHaveURL(/\/rooms\/(?!join\/)[^/]+$/);
	await guestPage.waitForTimeout(8_000);
	const afterJoin = await persisted(guest.context, guestPage, secret);
	await drainBeacons(guestPage, guestLog);
	await drainBeacons(page, hostLog);

	const leaks = (log: Ingest[]) => log.filter(entry => entry.decoded.includes(secret)).map(entry => ({
		request: `${entry.method} ${entry.url.split('?')[0]}${entry.beaconPage ? ' (beacon)' : ''}`,
		where: [...new Set([...entry.decoded.matchAll(new RegExp(`"([^"\\\\]{1,60})":"[^"]{0,300}?${secret}`, 'g'))].map(match => match[1]))],
	}));
	// Headers are outside the payloads, but the server's /ingest proxy would receive them. Reported, not asserted.
	const headerLeaks = (name: string) => [...new Set([...hostLog, ...guestLog].filter(entry => entry.headers[name]?.includes(secret)).map(entry => `${entry.method} ${entry.url.split('?')[0]}`))];
	const all = objects(guestLog);
	const findings = {
		ingest: {
			guestRequests: guestLog.filter(entry => !entry.beaconPage).length,
			guestBeacons: guestLog.filter(entry => entry.beaconPage).length,
			guestBeaconsFromInvitePage: guestLog.filter(entry => entry.beaconPage?.startsWith('/rooms/join/')).length,
			hostRequests: hostLog.filter(entry => !entry.beaconPage).length,
			hostBeacons: hostLog.filter(entry => entry.beaconPage).length,
			paths: [...new Set(guestLog.map(entry => entry.url.split('?')[0]))],
			events: [...new Set(all.flatMap(o => typeof o.event === 'string' ? [o.event] : []))],
			pageviewUrls: [...new Set(pageviews(guestLog).map(o => o.properties?.$current_url))],
			sessionEntryUrls: [...new Set(all.map(o => o.$session_entry_url).filter(Boolean))],
			setOnceObjects: all.filter(o => o.$set_once).length,
			replayMetaHrefs: [...new Set(metaHrefs(guestLog))],
			inviteApiTimingNames: [...new Set(networkNames(guestLog).filter(name => name.includes('/api/rooms/invites/')))],
			flagsRequests: flagCalls(guestLog).length,
			flagsPersonProperties: flagCalls(guestLog).map(entry => (entry.value as any).body?.person_properties?.$initial_current_url ?? null),
			// Coordinator 07:20 (Gemini read of the sign-in range): the first address is kept in $set_once, in the SDK's
			// storage ($initial_person_info) and as heatmap keys. Each is listed so a reader sees them, not only the scan.
			initialCurrentUrls: [...new Set(all.flatMap(o => [o.$set_once?.$initial_current_url, o.$initial_current_url]).filter(Boolean))],
			heatmapEvents: all.filter(o => o.event === '$$heatmap').length,
			heatmapKeys: [...new Set(all.flatMap(o => o.properties?.$heatmap_data && typeof o.properties.$heatmap_data === 'object' ? Object.keys(o.properties.$heatmap_data) : []))],
		},
		unservedScripts: [...new Set(unserved)],
		postWithoutBody: [...hostLog, ...guestLog].filter(entry => entry.method === 'POST' && !entry.hasBody).map(entry => entry.url.split('?')[0]),
		notIntercepted: everyIngest.length - guestLog.filter(entry => !entry.beaconPage).length,
		payloadLeaks: { guest: leaks(guestLog), host: leaks(hostLog) },
		requestHeadersWithToken: { referer: headerLeaks('referer'), cookie: headerLeaks('cookie') },
		persistence: { atLanding, afterReturn, afterJoin },
	};
	const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<ROOM-TOKEN>');
	fs.writeFileSync(testInfo.outputPath('analytics-findings.json'), redacted);
	await testInfo.attach('analytics-findings.json', { body: redacted, contentType: 'application/json' });

	// The checks below only mean something if every kind of payload really arrived and was read.
	expect(findings.postWithoutBody, 'every POST body was readable').toEqual([]);
	expect(findings.notIntercepted, 'every /ingest request was answered here').toBe(0);
	expect(findings.ingest.guestBeaconsFromInvitePage, 'the invitation page flushed on unload').toBeGreaterThan(0);
	expect(findings.unservedScripts, 'every SDK script came from node_modules').toEqual([]);
	expect(findings.ingest.pageviewUrls).toContain(`${new URL(APP_URL).origin}/rooms/join/:token`);
	expect(findings.ingest.replayMetaHrefs).toContain(`${new URL(APP_URL).origin}/rooms/join/:token`);
	expect(findings.ingest.inviteApiTimingNames.length).toBeGreaterThan(0);

	expect.soft(findings.payloadLeaks.guest, 'invitee /ingest payloads containing the token').toEqual([]);
	expect.soft(findings.payloadLeaks.host, 'host /ingest payloads containing the token').toEqual([]);
	for (const [moment, state] of Object.entries(findings.persistence)) {
		expect.soft(state.cookie.containsToken, `${moment}: PostHog cookie`).toBe(false);
		expect.soft(state.localStorage.containsToken, `${moment}: PostHog localStorage`).toBe(false);
		expect.soft(state.sessionStorage.containsToken, `${moment}: PostHog sessionStorage`).toBe(false);
	}
	// The three first-visit places, named: $initial_current_url, heatmap keys (storage is checked above).
	expect(findings.ingest.initialCurrentUrls.length, 'the SDK sent a first-visit address ($initial_current_url)').toBeGreaterThan(0);
	expect.soft(findings.ingest.initialCurrentUrls.filter(url => url.includes(secret)), 'first-visit address carries no token').toEqual([]);
	expect(findings.ingest.heatmapEvents, 'heatmap data was sent and read').toBeGreaterThan(0);
	expect.soft(findings.ingest.heatmapKeys.filter(key => key.includes(secret)), 'heatmap keys carry no token').toEqual([]);
});

const mixedCase = (pathname: string) => pathname.replace('/rooms/join/', '/Rooms/Join/');

test('KQ-018: a mixed-case first landing on a room invite sends PostHog no invite token', async ({ page, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	void learner;
	// The host is set-up only: its /ingest is answered here.
	await recordIngest(page, [], []);
	const { link, secret } = await createInvite(page);
	const landing = mixedCase(link.pathname);
	expect(landing).not.toBe(link.pathname);

	const guest = await invitee();
	await prepare(guest.context);
	const guestPage = await guest.context.newPage();
	const log: Ingest[] = [];
	const unserved: string[] = [];
	await recordIngest(guestPage, log, unserved);

	await guestPage.goto(`${landing}?from=email#top`);
	await expect(guestPage.getByRole('button', { name: 'Check account' })).toBeVisible();
	expect(new URL(guestPage.url()).pathname, 'the router accepts this spelling as it is').toBe(landing);
	await guestPage.mouse.move(40, 40);
	await guestPage.mouse.move(200, 160, { steps: 5 });
	await expect.poll(() => pageviews(log).length, { message: 'first $pageview', timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => metaHrefs(log).length, { message: 'first replay snapshot', timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => flagCalls(log).length, { message: 'first flags request', timeout: 30_000 }).toBeGreaterThan(0);
	await guestPage.waitForTimeout(8_000);
	const atLanding = await persisted(guest.context, guestPage, secret);
	await guestPage.reload();
	await expect(guestPage.getByRole('button', { name: 'Check account' })).toBeVisible();
	await guestPage.waitForTimeout(5_000);
	const afterReload = await persisted(guest.context, guestPage, secret);
	await drainBeacons(guestPage, log);

	const findings = {
		requests: log.filter(entry => !entry.beaconPage).length,
		beacons: log.filter(entry => entry.beaconPage).length,
		pageviewUrls: [...new Set(pageviews(log).map(o => o.properties?.$current_url))],
		replayMetaHrefs: [...new Set(metaHrefs(log))],
		payloadsWithToken: log.filter(entry => entry.decoded.includes(secret)).map(entry => `${entry.method} ${entry.url.split('?')[0]}`),
		unservedScripts: [...new Set(unserved)],
		persistence: { atLanding, afterReload },
	};
	const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<ROOM-TOKEN>');
	fs.writeFileSync(testInfo.outputPath('analytics-mixed-case.json'), redacted);

	expect(findings.unservedScripts, 'every SDK script came from node_modules').toEqual([]);
	expect(findings.beacons, 'the invitation page flushed on unload').toBeGreaterThan(0);
	const masked = `${new URL(APP_URL).origin}/rooms/join/:token`;
	expect.soft(findings.replayMetaHrefs).toEqual([masked]);
	expect.soft(findings.pageviewUrls).toEqual([masked]);
	expect.soft(findings.payloadsWithToken, '/ingest payloads containing the token').toEqual([]);
	for (const [moment, state] of Object.entries(findings.persistence)) {
		expect.soft(state.cookie.containsToken, `${moment}: PostHog cookie`).toBe(false);
		expect.soft(state.localStorage.containsToken, `${moment}: PostHog localStorage`).toBe(false);
		expect.soft(state.sessionStorage.containsToken, `${moment}: PostHog sessionStorage`).toBe(false);
	}
});

interface Outbound { method: string; url: string; headers: Record<string, string> }

const CAPTURE = process.env.KEATING_E2E_SERVER_CAPTURE;
const captured = (): Outbound[] => CAPTURE && fs.existsSync(CAPTURE)
	? fs.readFileSync(CAPTURE, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Outbound)
	: [];

/** One path behind each of the six /ingest proxy rules. */
const PROXY_PATHS = ['/ingest', '/ingest/e/', '/ingest/array', `/ingest/array/${PH_TOKEN}/config.js`, '/ingest/static', '/ingest/static/web-vitals.js'];
const APP_COOKIE = { name: 'keating_e2e_app_cookie', value: 'unrelated-app-cookie-value' };

for (const spelling of ['lower-case', 'mixed-case'] as const) {
	test(`KQ-018: the ${spelling} room invite and its cookies never leave through the server's /ingest proxy`, async ({ page, learner, invitee }, testInfo) => {
		needsPostHogBuild();
		test.skip(!CAPTURE, 'needs KEATING_E2E_SERVER_CAPTURE=<file>');
		void learner;
		// The host is set-up only: answering its /ingest here keeps the capture to the invitee.
		await recordIngest(page, [], []);
		const { link, secret } = await createInvite(page);
		const landing = spelling === 'mixed-case' ? mixedCase(link.pathname) : link.pathname;
		const before = captured().length;

		const guest = await invitee();
		await prepare(guest.context, { recordBeacons: false });
		guest.guard.allow(/Failed to load resource: .*502 .*\/ingest(\/|\?|\])/, 'the offline guard refuses the proxy\'s upstream, so /ingest answers 502');
		// Cookies this origin already holds: posthog-js's own from before the fix, one from a retired
		// project that nothing rewrites, and an unrelated app cookie.
		const stale = encodeURIComponent(JSON.stringify({ distinct_id: 'stale-device', $initial_person_info: { r: '$direct', u: link.href } }));
		const staleNames = [`ph_${PH_TOKEN}_posthog`, 'ph_phc_keating_e2e_retired_posthog'];
		await guest.context.addCookies([...staleNames.map(name => ({ name, value: stale, url: APP_URL })), { ...APP_COOKIE, url: APP_URL }]);
		const guestPage = await guest.context.newPage();
		const sent: Array<Promise<{ path: string; headers: Record<string, string> }>> = [];
		const posts: Ingest[] = [];
		guest.context.on('request', request => {
			const url = new URL(request.url());
			const body = request.method() === 'POST' && url.pathname.startsWith('/ingest/') ? request.postDataBuffer() : null;
			if (body?.length) posts.push(entryFor('POST', request.url(), {}, body));
			if (url.pathname === '/ingest' || url.pathname.startsWith('/ingest/')) sent.push(request.allHeaders().then(headers => ({ path: url.pathname, headers }), () => ({ path: url.pathname, headers: {} })));
		});

		await guestPage.goto(`${landing}?from=email#top`);
		await expect(guestPage.getByRole('button', { name: 'Check account' })).toBeVisible();
		expect(new URL(guestPage.url()).pathname).toBe(landing);
		await guestPage.mouse.move(40, 40);
		await guestPage.mouse.move(200, 160, { steps: 5 });
		// From the invitation page itself, one request through every proxy rule, with the browser's defaults.
		await guestPage.evaluate(async paths => { await Promise.all(paths.map(item => fetch(item).catch(() => undefined))); }, PROXY_PATHS);
		await guestPage.waitForTimeout(8_000);
		if (spelling === 'lower-case') {
			await guestPage.getByRole('button', { name: 'Check account' }).click();
			await guestPage.getByRole('button', { name: 'Sign up / Sign in' }).click();
			await expect(guestPage.getByRole('button', { name: 'Join as learner' })).toBeVisible({ timeout: 60_000 });
			expect(new URL(guestPage.url()).pathname).toBe(link.pathname);
			await guestPage.mouse.move(60, 80, { steps: 5 });
			await guestPage.waitForTimeout(5_000);
		}
		// Leaving the invitation flushes what is queued, by beacon, which reaches the proxy too.
		await guestPage.reload();
		await guestPage.mouse.move(90, 90, { steps: 5 });
		await guestPage.waitForTimeout(5_000);
		if (spelling === 'lower-case') {
			await guestPage.getByRole('button', { name: 'Join as learner' }).click();
			await expect(guestPage).toHaveURL(/\/rooms\/(?!join\/)[^/]+$/);
			await guestPage.waitForTimeout(8_000);
		}

		const outbound = captured().slice(before).filter(request => /(^|\.)i\.posthog\.com$/.test(new URL(request.url).hostname));
		const browser = await Promise.all(sent);
		const text = (request: Outbound) => {
			const raw = [request.url, ...Object.entries(request.headers).flat()].join('\n');
			try { return `${raw}\n${decodeURIComponent(raw)}`; } catch { return raw; }
		};
		const label = (request: Outbound) => `${request.method} ${new URL(request.url).hostname}${new URL(request.url).pathname}`;
		const where = (predicate: (request: Outbound) => boolean) => [...new Set(outbound.filter(predicate).map(label))];
		const findings = {
			browserRequests: browser.length,
			browserSent: {
				withRefererToken: browser.filter(request => request.headers.referer?.includes(secret)).length,
				withAppCookie: browser.filter(request => request.headers.cookie?.includes(APP_COOKIE.value)).length,
				withTokenCookie: browser.filter(request => request.headers.cookie && decodeURIComponent(request.headers.cookie).includes(secret)).length,
			},
			// PostHog identifies a request from its body, so dropping Cookie loses it nothing.
			postBodies: posts.length,
			postBodiesNamingProjectAndDevice: posts.filter(entry => entry.decoded.includes(PH_TOKEN) && entry.decoded.includes('"distinct_id"')).length,
			outboundRequests: outbound.length,
			outbound: [...new Set(outbound.map(label))],
			outboundHeaderNames: [...new Set(outbound.flatMap(request => Object.keys(request.headers)))].sort(),
			withToken: where(request => text(request).includes(secret)),
			withTokenIn: [...new Set(outbound.flatMap(request => Object.entries(request.headers).filter(([, value]) => value.includes(secret) || value.includes(encodeURIComponent(secret))).map(([name]) => name)))],
			withCookieHeader: where(request => 'cookie' in request.headers),
			withRefererHeader: where(request => 'referer' in request.headers),
			withSeededCookie: where(request => [APP_COOKIE.name, APP_COOKIE.value, ...staleNames].some(part => text(request).includes(part))),
		};
		const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<ROOM-TOKEN>');
		fs.writeFileSync(testInfo.outputPath('analytics-proxy-findings.json'), redacted);
		const sample = outbound.map(request => JSON.stringify(request)).join('\n').replaceAll(secret, '<ROOM-TOKEN>').replaceAll(APP_COOKIE.value, '<APP-COOKIE>');
		fs.writeFileSync(testInfo.outputPath('analytics-proxy-outbound.jsonl'), sample + '\n');

		// The browser really did send what must be dropped, so an absence upstream is the proxy's doing.
		expect(findings.browserSent.withAppCookie, 'the browser sent the app cookie to /ingest').toBeGreaterThan(0);
		expect(findings.browserSent.withTokenCookie, 'the browser sent a token-bearing cookie to /ingest').toBeGreaterThan(0);
		expect(findings.browserSent.withRefererToken, 'the browser sent the invite URL as Referer').toBeGreaterThan(0);
		expect(outbound.length, 'PostHog-bound requests were captured').toBeGreaterThan(0);
		expect(findings.postBodies).toBeGreaterThan(0);
		expect(findings.postBodiesNamingProjectAndDevice, 'every body names the project and the device').toBe(findings.postBodies);
		for (const item of PROXY_PATHS) {
			const upstream = item.replace(/^\/ingest/, '') || '/';
			expect(outbound.some(request => new URL(request.url).pathname === upstream), `forwarded ${item}`).toBe(true);
		}
		expect.soft(findings.withToken, 'outbound requests carrying the room token').toEqual([]);
		expect.soft(findings.withSeededCookie, 'outbound requests carrying a seeded cookie').toEqual([]);
		expect.soft(findings.withCookieHeader, 'outbound requests with a Cookie header').toEqual([]);
		expect.soft(findings.withRefererHeader, 'outbound requests with a Referer header').toEqual([]);
	});
}
