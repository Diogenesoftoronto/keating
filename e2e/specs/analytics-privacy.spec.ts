/**
 * KQ-014 / KQ-018: a room or course invite token must not reach PostHog.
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
import type { BrowserContext, Page, Route, TestInfo } from '@playwright/test';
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

function needsGateway() {
	test.skip(!HTTPS_GATEWAY, 'needs KEATING_E2E_HTTPS_GATEWAY=1');
}

function needsPostHogBuild() {
	needsGateway();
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
			withUnexpectedReferer: where(request => 'referer' in request.headers && request.headers.referer !== `${new URL(APP_URL).origin}/`),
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
		expect.soft(findings.withUnexpectedReferer, 'outbound requests whose Referer is not the app origin').toEqual([]);
	});
}

/**
 * K1 sign-in return. NotOrganic sends the learner back to /notorganic/callback with one-time values
 * in the query (contract 2.2): the invite, `confirmed`, the OAuth `code` and `state`, a refusal's
 * `support_id`, and the destination in `returnTo`. None of them may reach PostHog: not in an event
 * (top level, `$set`, `$set_once`, session entry and referrer fields), not in the SDK's own storage
 * or cookie (which also feed `/flags`), not in a heatmap key, and the page is not recorded at all.
 */
/** Paths of the string fields inside `value` that `holds` accepts. */
function fieldsHolding(value: unknown, holds: (text: string) => boolean, path = ''): string[] {
	if (typeof value === 'string') return holds(value) ? [path] : [];
	if (!value || typeof value !== 'object') return [];
	return Object.entries(value).flatMap(([key, item]) => [
		...(holds(key) ? [`${path}${path ? '.' : ''}(key)`] : []),
		...fieldsHolding(item, holds, Array.isArray(value) ? `${path}[]` : `${path}${path ? '.' : ''}${key}`),
	]);
}

const mark = (name: string) => `${name}${randomUUID().replaceAll('-', '').slice(0, 20)}`;

const SIGN_IN_RETURNS: Array<{
	name: string;
	query: (m: Record<'invite' | 'destination' | 'code' | 'state' | 'support', string>) => string;
	secrets: Array<'invite' | 'destination' | 'code' | 'state' | 'support'>;
	heading: string;
	shows?: (page: Page, m: Record<string, string>) => Promise<void>;
}> = [
	{
		name: 'a confirmed invite',
		query: m => `invite=${m.invite}&confirmed=1&returnTo=${encodeURIComponent(`/chat?lesson=${m.destination}`)}`,
		secrets: ['invite', 'destination'],
		heading: 'Return to Keating',
	},
	{
		name: 'a first invite entry',
		query: m => `invite=${m.invite}&returnTo=${encodeURIComponent(`/chat?lesson=${m.destination}`)}`,
		secrets: ['invite', 'destination'],
		heading: 'Use your Keating invite',
		shows: async (page, m) => { await expect(page.getByLabel('Invite code')).toHaveValue(m.invite); },
	},
	{
		name: 'an authorization answer',
		query: m => `code=${m.code}&state=${m.state}`,
		secrets: ['code', 'state'],
		heading: 'Let’s reconnect',
	},
	{
		name: 'a refused confirmation',
		query: m => `confirmation_error=invite_expired&support_id=${m.support}&returnTo=${encodeURIComponent(`/chat?lesson=${m.destination}`)}`,
		secrets: ['support', 'destination'],
		heading: 'Check your invite',
		shows: async (page, m) => {
			await expect(page.getByText(`Support reference ${m.support}`)).toBeVisible();
			// The destination is still carried, in the link to a fresh invite form.
			expect(await page.getByRole('link', { name: 'Enter another invite' }).getAttribute('href')).toContain(encodeURIComponent(`/chat?lesson=${m.destination}`));
		},
	},
];

for (const entry of SIGN_IN_RETURNS) {
	test(`K1: ${entry.name} on the sign-in return sends PostHog none of its values`, async ({ page, context, guard }, testInfo) => {
		needsPostHogBuild();
		const origin = new URL(APP_URL).origin;
		const marks = { invite: mark('KINV'), destination: mark('KDEST'), code: mark('KCODE'), state: mark('KSTATE'), support: mark('KSUP') };
		const secrets = entry.secrets.map(key => marks[key]);
		const log: Ingest[] = [];
		const unserved: string[] = [];
		const everyIngest: string[] = [];
		context.on('request', request => {
			if (new URL(request.url()).pathname.startsWith('/ingest/')) everyIngest.push(request.url());
		});
		await prepare(context);
		await recordIngest(page, log, unserved);

		// The first thing this browser ever loads is the return address.
		await page.goto(`/notorganic/callback?${entry.query(marks)}`);
		await expect(page.getByRole('heading', { name: entry.heading })).toBeVisible();
		await entry.shows?.(page, marks);
		const addressAfterLoad = page.url();
		await page.mouse.move(40, 40);
		await page.mouse.move(200, 160, { steps: 5 });
		await page.getByRole('heading', { name: entry.heading }).click();
		await expect.poll(() => pageviews(log).length, { message: 'first $pageview', timeout: 30_000 }).toBeGreaterThan(0);
		await expect.poll(() => flagCalls(log).length, { message: 'first flags request', timeout: 30_000 }).toBeGreaterThan(0);
		// Heatmap batches and replay snapshots go out every few seconds.
		await page.waitForTimeout(9_000);
		const stored = async () => {
			const state = await Promise.all(secrets.map(secret => persisted(context, page, secret)));
			return Object.fromEntries(['cookie', 'localStorage', 'sessionStorage'].map(place => [place, {
				keys: state[0][place as 'cookie'].keys,
				holdsAValue: state.some(item => item[place as 'cookie'].containsToken),
			}]));
		};
		const onReturn = await stored();
		const sentOnReturn = log.length;

		// Sign-in ends by leaving for an ordinary page, which may name the return as its referrer.
		await page.evaluate(() => window.location.assign('/chat'));
		await expect(page).toHaveURL(/\/chat$/);
		await page.mouse.move(60, 80, { steps: 5 });
		await page.mouse.move(220, 180, { steps: 5 });
		await expect.poll(() => pageviews(log.slice(sentOnReturn)).length, { message: '$pageview after leaving', timeout: 30_000 }).toBeGreaterThan(0);
		await expect.poll(() => metaHrefs(log.slice(sentOnReturn)).length, { message: 'replay snapshot of the ordinary page', timeout: 30_000 }).toBeGreaterThan(0);
		await page.waitForTimeout(8_000);
		const afterLeaving = await stored();
		await page.reload();
		await page.waitForTimeout(3_000);
		await drainBeacons(page, log);

		const all = objects(log);
		const holds = (text: string) => secrets.some(secret => text.includes(secret));
		const findings = {
			addressAfterLoad,
			requests: log.filter(item => !item.beaconPage).length,
			beacons: log.filter(item => item.beaconPage).length,
			beaconsFromReturn: log.filter(item => item.beaconPage?.startsWith('/notorganic/callback')).length,
			events: [...new Set(all.flatMap(o => typeof o.event === 'string' ? [o.event] : []))],
			pageviewUrls: [...new Set(pageviews(log).map(o => o.properties?.$current_url))],
			initialUrls: [...new Set(all.flatMap(o => [o.$initial_current_url, o.$session_entry_url]).filter(Boolean))],
			referrers: [...new Set(all.flatMap(o => [o.$referrer, o.$initial_referrer, o.$session_entry_referrer]).filter(Boolean))],
			heatmapUrls: [...new Set(all.filter(o => o.event === '$$heatmap').flatMap(o => Object.keys(o.properties?.$heatmap_data ?? {})))],
			replayMetaHrefs: [...new Set(metaHrefs(log))],
			flagsRequests: flagCalls(log).length,
			flagsInitialUrls: [...new Set(flagCalls(log).map(item => (item.value as any).body?.person_properties?.$initial_current_url ?? null))],
			unservedScripts: [...new Set(unserved)],
			postWithoutBody: log.filter(item => item.method === 'POST' && !item.hasBody).map(item => item.url.split('?')[0]),
			notIntercepted: everyIngest.length - log.filter(item => !item.beaconPage).length,
			payloadsWithAValue: log.filter(item => holds(item.decoded)).map(item => ({
				request: `${item.method} ${item.url.split('?')[0]}${item.beaconPage ? ' (beacon)' : ''}`,
				where: [...new Set(secrets.flatMap(secret => [...item.decoded.matchAll(new RegExp(`"([^"\\\\]{1,60})":"[^"]{0,400}?${secret}`, 'g'))].map(match => match[1])))],
			})),
			payloadsWithAReturnQuery: log.filter(item => /notorganic\/callback\/?(\?|%3F)/i.test(item.decoded)).map(item => `${item.method} ${item.url.split('?')[0]}`),
			// Which event and which field, for each value found: `event: path.to.field`.
			fieldsWithAValue: [...new Set(all.filter(o => typeof o.event === 'string').flatMap(o => fieldsHolding(o, holds).map(field => `${o.event}: ${field}`)))],
			refererHeadersWithAValue: [...new Set(log.filter(item => holds(item.headers.referer ?? '')).map(item => `${item.method} ${item.url.split('?')[0]}`))],
			persistence: { onReturn, afterLeaving },
		};
		let redacted = JSON.stringify(findings, null, 2);
		for (const [name, value] of Object.entries(marks)) redacted = redacted.replaceAll(value, `<${name.toUpperCase()}>`);
		fs.writeFileSync(testInfo.outputPath('signin-return-findings.json'), redacted);
		await testInfo.attach('signin-return-findings.json', { body: redacted, contentType: 'application/json' });

		// The checks below only mean something if each kind of payload really arrived and was read.
		expect(findings.postWithoutBody, 'every POST body was readable').toEqual([]);
		expect(findings.notIntercepted, 'every /ingest request was answered here').toBe(0);
		expect(findings.unservedScripts, 'every SDK script came from node_modules').toEqual([]);
		expect(findings.pageviewUrls, 'the return page sent its own $pageview').toContain(`${origin}/notorganic/callback`);
		expect(findings.heatmapUrls.some(url => url.includes('/notorganic/callback')), 'the return page sent a heatmap batch').toBe(true);
		expect(findings.initialUrls.length, 'first-visit and session-entry addresses were sent').toBeGreaterThan(0);
		expect(findings.flagsInitialUrls.filter(Boolean).length, '/flags carried the first-visit address').toBeGreaterThan(0);
		expect(findings.replayMetaHrefs, 'the ordinary page was recorded').toContain(`${origin}/chat`);
		expect(findings.beaconsFromReturn, 'the return page flushed on leaving').toBeGreaterThan(0);

		expect.soft(findings.addressAfterLoad, 'the address bar after load').toBe(`${origin}/notorganic/callback`);
		expect.soft(findings.payloadsWithAValue, '/ingest payloads containing a one-time value').toEqual([]);
		expect.soft(findings.fieldsWithAValue, 'event fields containing a one-time value').toEqual([]);
		expect.soft(findings.referrers.filter(url => /[?#]/.test(String(url))), 'referrer fields with a query').toEqual([]);
		expect.soft(findings.payloadsWithAReturnQuery, '/ingest payloads containing any query on the return address').toEqual([]);
		expect.soft(findings.refererHeadersWithAValue, '/ingest requests whose Referer carries a value').toEqual([]);
		expect.soft(findings.heatmapUrls.filter(url => url.includes('?')), 'heatmap keys with a query').toEqual([]);
		expect.soft(findings.replayMetaHrefs.filter(url => url.includes('/notorganic/callback')), 'recordings of the return page').toEqual([]);
		for (const [moment, state] of Object.entries(findings.persistence)) {
			for (const [place, held] of Object.entries(state)) expect.soft(held.holdsAValue, `${moment}: PostHog ${place}`).toBe(false);
		}
	});
}

/**
 * KQ-018, course invitations. `/courses/join/<token>` is a bearer link (25 uses, 7 days). The token must not
 * reach PostHog, and nothing the browser keeps may hold it: not posthog-js's `$initial_person_info` or
 * `$client_session_props`, not its cookie, and not any other localStorage, sessionStorage or cookie entry.
 * One record is the app's own and has a case of its own (the last one): after signing in from the
 * invitation, the account session keeps the address it returned to.
 */

/** A signed-in teacher makes a course and an invitation link for it. */
async function createCourseInvite(page: Page) {
	await signIn(page);
	await page.goto('/courses');
	await expect(page.getByText('Account workspace')).toBeVisible();
	await page.getByRole('button', { name: /assemble manually/i }).first().click();
	await page.getByLabel('Course title').fill(`Privacy course ${randomUUID().slice(0, 6)}`);
	await page.getByRole('button', { name: 'Create blank course' }).click();
	await expect(page).toHaveURL(/\/courses\/(?!join\/)[^/]+$/);
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Invite to this course' });
	await dialog.getByRole('button', { name: 'Create link and QR code' }).click();
	const link = new URL((await dialog.getByText(/\/courses\/join\//).textContent())!.trim());
	const secret = link.pathname.split('/').pop()!;
	expect(link.pathname).toMatch(/^\/courses\/join\/[A-Za-z0-9_-]{20,}$/);
	return { link, secret };
}

/** posthog-js writes the first two keys of the list the coordinator named; the others hold URLs too. */
const POSTHOG_URL_PROPS = ['$initial_person_info', '$client_session_props', '$initial_campaign_params', '$initial_referrer_info', '$stored_person_properties', '$referrer', '$session_entry_url'];

/**
 * Every localStorage, sessionStorage and cookie entry whose name or value holds the token, whoever wrote it,
 * and posthog-js's URL-valued properties as stored, which show that it did store something.
 */
async function everyStored(context: BrowserContext, page: Page, secret: string) {
	const storage = await page.evaluate(() => {
		// `__e2e_beacons` is this spec's own record of unload flushes, not something the app keeps.
		const read = (store: Storage) => Object.keys(store).filter(key => key !== '__e2e_beacons').map(key => [key, store.getItem(key) ?? ''] as [string, string]);
		return { localStorage: read(localStorage), sessionStorage: read(sessionStorage) };
	});
	const cookies = (await context.cookies()).map(cookie => {
		let value = cookie.value;
		try { value = decodeURIComponent(value); } catch { /* Kept as written. */ }
		return [cookie.name, value] as [string, string];
	});
	const places = { localStorage: storage.localStorage, sessionStorage: storage.sessionStorage, cookie: cookies };
	const holding: Array<{ place: string; key: string; posthog: boolean; fields: string[] }> = [];
	const posthogProps: Array<{ place: string; key: string; prop: string; value: unknown }> = [];
	let entries = 0;
	let posthogEntries = 0;
	for (const [place, list] of Object.entries(places)) {
		for (const [key, value] of list) {
			entries += 1;
			const posthog = /^(ph_|__ph)/.test(key);
			if (posthog) posthogEntries += 1;
			const parsed = parse(value);
			if (key.includes(secret) || value.includes(secret)) {
				const fields = fieldsHolding(parsed, text => text.includes(secret));
				holding.push({ place, key, posthog, fields: fields.length ? fields : ['(value)'] });
			}
			if (!posthog || !parsed || typeof parsed !== 'object') continue;
			for (const prop of POSTHOG_URL_PROPS) {
				if (prop in parsed) posthogProps.push({ place, key, prop, value: (parsed as Record<string, unknown>)[prop] });
			}
		}
	}
	return { entries, posthogEntries, holding, posthogProps };
}

type Stored = Awaited<ReturnType<typeof everyStored>>;

/** Where the token, or the route words, appear in what was sent: `event: field` or `METHOD path: field`. */
function sentFields(log: Ingest[], holds: (text: string) => boolean) {
	const found = new Set<string>();
	for (const entry of log) {
		const request = `${entry.method} ${entry.url.split('?')[0]}${entry.beaconPage ? ' (beacon)' : ''}`;
		const walk = (value: unknown, where: string, event: string) => {
			if (typeof value === 'string') {
				if (holds(value)) found.add(`${event || request}: ${where}`);
				return;
			}
			if (!value || typeof value !== 'object') return;
			const named = !Array.isArray(value) && typeof (value as Record<string, unknown>).event === 'string' ? (value as { event: string }).event : '';
			for (const [key, item] of Object.entries(value)) {
				const next = Array.isArray(value) ? `${where}[]` : named ? key : `${where}${where ? '.' : ''}${key}`;
				if (holds(key)) found.add(`${named || event || request}: ${next} (key)`);
				walk(item, next, named || event);
			}
		};
		walk(entry.value, '', '');
		if (holds(entry.url)) found.add(`${request}: (request address)`);
	}
	return [...found].sort();
}

/** Let the page send a pageview, a heatmap batch, a replay snapshot and a flags request. */
async function interact(page: Page, log: Ingest[], from: number, what: string) {
	await page.mouse.move(40, 40);
	await page.mouse.move(200, 160, { steps: 5 });
	await page.mouse.click(8, 300);
	await expect.poll(() => pageviews(log.slice(from)).length, { message: `${what}: $pageview`, timeout: 30_000 }).toBeGreaterThan(0);
	await expect.poll(() => flagCalls(log.slice(from)).length, { message: `${what}: flags request`, timeout: 30_000 }).toBeGreaterThan(0);
	await page.waitForTimeout(8_000);
}

/** The record both course cases keep and the checks they share. `moments` are the stored states, in order. */
async function reportCourseInvite(testInfo: TestInfo, name: string, secret: string, log: Ingest[], unserved: string[], everyIngest: string[], moments: Record<string, Stored>, checkedElsewhere: string[] = []) {
	const holds = (text: string) => text.includes(secret);
	const findings = {
		requests: log.filter(entry => !entry.beaconPage).length,
		beacons: log.filter(entry => entry.beaconPage).length,
		events: [...new Set(objects(log).flatMap(o => typeof o.event === 'string' ? [o.event] : []))],
		flagsRequests: flagCalls(log).length,
		pageviewUrls: [...new Set(pageviews(log).map(o => o.properties?.$current_url))],
		replayMetaHrefs: [...new Set(metaHrefs(log))],
		// Positive control: which sent fields name the course invitation route at all, token or mask.
		fieldsNamingTheRoute: sentFields(log, text => /\/courses\/join(\/|$)/.test(text)),
		fieldsWithTheToken: sentFields(log, holds),
		requestsWithTheToken: [...new Set(log.filter(entry => holds(entry.decoded) || holds(entry.url)).map(entry => `${entry.method} ${entry.url.split('?')[0]}${entry.beaconPage ? ' (beacon)' : ''}`))],
		// Headers as the browser would send them to the app's own /ingest proxy. The proxy case asserts what leaves.
		requestHeadersWithTheToken: Object.fromEntries(['referer', 'cookie'].map(header => [header, [...new Set(log.filter(entry => holds(safeDecode(entry.headers[header] ?? ''))).map(entry => `${entry.method} ${entry.url.split('?')[0]}`))]])),
		unservedScripts: [...new Set(unserved)],
		postWithoutBody: log.filter(entry => entry.method === 'POST' && !entry.hasBody).map(entry => entry.url.split('?')[0]),
		notIntercepted: everyIngest.length - log.filter(entry => !entry.beaconPage).length,
		stored: moments,
	};
	const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<COURSE-TOKEN>');
	fs.writeFileSync(testInfo.outputPath(name), redacted);
	await testInfo.attach(name, { body: redacted, contentType: 'application/json' });

	// The checks below only mean something if each kind of payload really arrived and was read.
	const masked = `${new URL(APP_URL).origin}/courses/join/:token`;
	expect(findings.postWithoutBody, 'every POST body was readable').toEqual([]);
	expect(findings.notIntercepted, 'every /ingest request was answered here').toBe(0);
	expect(findings.unservedScripts, 'every SDK script came from node_modules').toEqual([]);
	expect(findings.beacons, 'the page flushed on unload').toBeGreaterThan(0);
	expect(findings.pageviewUrls, 'the invitation page sent its $pageview').toContain(masked);
	expect(findings.fieldsNamingTheRoute.length, 'sent fields name the invitation route').toBeGreaterThan(0);
	expect(findings.flagsRequests).toBeGreaterThan(0);
	for (const [moment, state] of Object.entries(moments)) {
		expect(state.posthogEntries, `${moment}: PostHog stored something`).toBeGreaterThan(0);
		const initial = state.posthogProps.filter(item => item.prop === '$initial_person_info');
		expect(JSON.stringify(initial), `${moment}: PostHog stored the invitation as the first page`).toContain('/courses/join/');
	}

	expect.soft(findings.fieldsWithTheToken, 'sent fields containing the course token').toEqual([]);
	expect.soft(findings.requestsWithTheToken, '/ingest requests containing the course token').toEqual([]);
	expect.soft(findings.requestHeadersWithTheToken.cookie, '/ingest requests whose Cookie holds the course token').toEqual([]);
	for (const [moment, state] of Object.entries(moments)) {
		expect.soft(holdingEntries(state, secret).filter(entry => !checkedElsewhere.includes(entry)), `${moment}: stored entries holding the course token`).toEqual([]);
	}
}

const holdingEntries = (state: Stored, secret: string) => state.holding.map(item => `${item.place} ${item.key}: ${item.fields.join(', ')}`.replaceAll(secret, '<COURSE-TOKEN>'));

/** The account session's own record of where sign-in returned. Not PostHog's: the last course case checks it. */
const APP_SESSION_RETURN = 'localStorage keating.notorganic.session: returnTo';

const safeDecode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };

/** A browser that has never loaded the app, with analytics on, and everything it sends to /ingest. */
async function analyticsGuest(invitee: () => Promise<{ context: BrowserContext }>) {
	const guest = await invitee();
	await prepare(guest.context);
	const page = await guest.context.newPage();
	const log: Ingest[] = [];
	const unserved: string[] = [];
	const everyIngest: string[] = [];
	await recordIngest(page, log, unserved);
	guest.context.on('request', request => {
		if (new URL(request.url()).pathname.startsWith('/ingest/')) everyIngest.push(request.url());
	});
	return { context: guest.context, page, log, unserved, everyIngest };
}

test('KQ-018: a signed-out first landing on a course invite keeps the token out of storage and PostHog', async ({ page, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	void learner;
	await recordIngest(page, [], []);
	const { link, secret } = await createCourseInvite(page);
	const guest = await analyticsGuest(invitee);

	await guest.page.goto(`${link.pathname}?from=email#top`);
	await expect(guest.page.getByRole('button', { name: 'Check account' })).toBeVisible();
	expect(new URL(guest.page.url()).pathname).toBe(link.pathname);
	await interact(guest.page, guest.log, 0, 'landing');
	await expect.poll(() => metaHrefs(guest.log).length, { message: 'first replay snapshot', timeout: 30_000 }).toBeGreaterThan(0);
	const atLanding = await everyStored(guest.context, guest.page, secret);

	// A later page load, of a page that is not the invitation: what was kept from the first one is still used.
	const later = guest.log.length;
	await guest.page.goto('/chat');
	await interact(guest.page, guest.log, later, 'later page');
	const afterLaterPage = await everyStored(guest.context, guest.page, secret);
	await guest.page.reload();
	await guest.page.waitForTimeout(5_000);
	const afterReload = await everyStored(guest.context, guest.page, secret);
	await drainBeacons(guest.page, guest.log);

	await reportCourseInvite(testInfo, 'course-invite-signed-out.json', secret, guest.log, guest.unserved, guest.everyIngest, { atLanding, afterLaterPage, afterReload });
});

test('KQ-018: signing in from a course invite and joining keeps the token out of storage and PostHog', async ({ page, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	void learner;
	await recordIngest(page, [], []);
	const { link, secret } = await createCourseInvite(page);
	const guest = await analyticsGuest(invitee);

	await guest.page.goto(link.pathname);
	await expect(guest.page.getByRole('button', { name: 'Check account' })).toBeVisible();
	await interact(guest.page, guest.log, 0, 'landing');
	// Counted from before sign-in: after the return, joining opens the course without another page load.
	const signingIn = guest.log.length;
	await guest.page.getByRole('button', { name: 'Check account' }).click();
	await guest.page.getByRole('button', { name: 'Sign up / Sign in' }).click();
	// Sign-in returns to the invitation, which joins at once and opens the course.
	await expect(guest.page).toHaveURL(/\/courses\/(?!join\/)[^/]+$/, { timeout: 60_000 });
	await interact(guest.page, guest.log, signingIn, 'course after joining');
	const afterJoin = await everyStored(guest.context, guest.page, secret);
	const later = guest.log.length;
	await guest.page.goto('/chat');
	await interact(guest.page, guest.log, later, 'later page');
	const afterLaterPage = await everyStored(guest.context, guest.page, secret);
	await drainBeacons(guest.page, guest.log);

	await reportCourseInvite(testInfo, 'course-invite-sign-in.json', secret, guest.log, guest.unserved, guest.everyIngest, { afterJoin, afterLaterPage }, [APP_SESSION_RETURN]);
});

test('KQ-018: a signed-in learner opening a course invite first keeps the token out of storage and PostHog', async ({ page, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	void learner;
	await recordIngest(page, [], []);
	const { link, secret } = await createCourseInvite(page);
	const guest = await analyticsGuest(invitee);

	await signIn(guest.page);
	// Forget what analytics kept from signing in, from a document that runs no app code, so the invitation is
	// the first page it knows: the state of a signed-in learner whose analytics storage is new.
	await guest.page.goto('/favicon.svg');
	await guest.page.evaluate(() => {
		for (const store of [localStorage, sessionStorage]) {
			for (const key of Object.keys(store)) if (/^(ph_|__ph)/.test(key) || key === '__e2e_beacons') store.removeItem(key);
		}
	});
	await guest.context.clearCookies({ name: /^(ph_|__ph)/ });
	expect((await everyStored(guest.context, guest.page, secret)).posthogEntries, 'analytics storage is new').toBe(0);
	guest.log.length = 0;
	guest.everyIngest.length = 0;

	await guest.page.goto(link.pathname);
	await expect(guest.page).toHaveURL(/\/courses\/(?!join\/)[^/]+$/, { timeout: 60_000 });
	await interact(guest.page, guest.log, 0, 'course after joining');
	const afterJoin = await everyStored(guest.context, guest.page, secret);
	const later = guest.log.length;
	await guest.page.goto('/chat');
	await interact(guest.page, guest.log, later, 'later page');
	const afterLaterPage = await everyStored(guest.context, guest.page, secret);
	await drainBeacons(guest.page, guest.log);

	await reportCourseInvite(testInfo, 'course-invite-signed-in.json', secret, guest.log, guest.unserved, guest.everyIngest, { afterJoin, afterLaterPage });
});

test('KQ-018: a course invite and its cookies never leave through the server\'s /ingest proxy', async ({ page, learner, invitee }, testInfo) => {
	needsPostHogBuild();
	test.skip(!CAPTURE, 'needs KEATING_E2E_SERVER_CAPTURE=<file>');
	void learner;
	await recordIngest(page, [], []);
	const { link, secret } = await createCourseInvite(page);
	const before = captured().length;

	const guest = await invitee();
	await prepare(guest.context, { recordBeacons: false });
	guest.guard.allow(/Failed to load resource: .*502 .*\/ingest(\/|\?|\])/, 'the offline guard refuses the proxy\'s upstream, so /ingest answers 502');
	const guestPage = await guest.context.newPage();
	const sent: Array<Promise<Record<string, string>>> = [];
	guest.context.on('request', request => {
		const url = new URL(request.url());
		if (url.pathname === '/ingest' || url.pathname.startsWith('/ingest/')) sent.push(request.allHeaders().catch(() => ({})));
	});
	await guestPage.goto(link.pathname);
	await expect(guestPage.getByRole('button', { name: 'Check account' })).toBeVisible();
	await guestPage.mouse.move(40, 40);
	await guestPage.mouse.move(200, 160, { steps: 5 });
	await guestPage.evaluate(async paths => { await Promise.all(paths.map(item => fetch(item).catch(() => undefined))); }, PROXY_PATHS);
	await guestPage.waitForTimeout(8_000);
	await guestPage.reload();
	await guestPage.mouse.move(90, 90, { steps: 5 });
	await guestPage.waitForTimeout(5_000);

	const outbound = captured().slice(before).filter(request => /(^|\.)i\.posthog\.com$/.test(new URL(request.url).hostname));
	const browser = await Promise.all(sent);
	const label = (request: Outbound) => `${request.method} ${new URL(request.url).hostname}${new URL(request.url).pathname}`;
	const findings = {
		browserRequests: browser.length,
		browserSentRefererWithToken: browser.filter(headers => headers.referer?.includes(secret)).length,
		browserSentCookieWithToken: browser.filter(headers => safeDecode(headers.cookie ?? '').includes(secret)).length,
		outboundRequests: outbound.length,
		outbound: [...new Set(outbound.map(label))],
		withToken: [...new Set(outbound.filter(request => safeDecode([request.url, ...Object.values(request.headers)].join('\n')).includes(secret)).map(label))],
		withTokenIn: [...new Set(outbound.flatMap(request => Object.entries(request.headers).filter(([, value]) => safeDecode(value).includes(secret)).map(([name]) => name)))],
	};
	const redacted = JSON.stringify(findings, null, 2).replaceAll(secret, '<COURSE-TOKEN>');
	fs.writeFileSync(testInfo.outputPath('course-invite-proxy.json'), redacted);
	await testInfo.attach('course-invite-proxy.json', { body: redacted, contentType: 'application/json' });

	expect(findings.browserSentRefererWithToken, 'the browser sent the invite URL to /ingest as Referer').toBeGreaterThan(0);
	expect(findings.outboundRequests, 'PostHog-bound requests were captured').toBeGreaterThan(0);
	expect.soft(findings.withToken, 'outbound requests carrying the course token').toEqual([]);
});

test('KQ-018: the account session does not keep the course invite it returned to after sign-in', async ({ page, learner, invitee }, testInfo) => {
	needsGateway();
	void learner;
	await recordIngest(page, [], []);
	const { link, secret } = await createCourseInvite(page);
	const guest = await invitee();
	const guestPage = await guest.context.newPage();
	await recordIngest(guestPage, [], []);

	await guestPage.goto(link.pathname);
	await guestPage.getByRole('button', { name: 'Check account' }).click();
	await guestPage.getByRole('button', { name: 'Sign up / Sign in' }).click();
	await expect(guestPage).toHaveURL(/\/courses\/(?!join\/)[^/]+$/, { timeout: 60_000 });
	const state = await everyStored(guest.context, guestPage, secret);
	const session = await guestPage.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('keating.notorganic.session') ?? '{}')));
	expect(session, 'signed in: the session is stored').toContain('accessToken');
	const holding = holdingEntries(state, secret);
	await testInfo.attach('course-invite-app-session.json', { body: JSON.stringify({ sessionKeys: session, holding }, null, 2), contentType: 'application/json' });
	fs.writeFileSync(testInfo.outputPath('course-invite-app-session.json'), JSON.stringify({ sessionKeys: session, holding }, null, 2));
	expect(holding, 'stored entries holding the course token').toEqual([]);
});
