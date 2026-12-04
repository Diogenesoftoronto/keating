/**
 * KQ-024: only allow-listed request headers leave through the server's /ingest proxy.
 * Needs KEATING_E2E_POSTHOG=1 build, KEATING_E2E_HTTPS_GATEWAY=1 and KEATING_E2E_SERVER_CAPTURE.
 * The offline guard refuses every upstream and records what the proxy was about to send.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/accounts';
import { signIn } from '../fixtures/app';
import { APP_URL } from '../fixtures/test';

const PH_TOKEN = 'phc_keating_e2e_fixture';
const CAPTURE = process.env.KEATING_E2E_SERVER_CAPTURE!;
const PATHS = ['/ingest', '/ingest/e/', '/ingest/array', `/ingest/array/${PH_TOKEN}/config.js`, '/ingest/static', '/ingest/static/web-vitals.js'];
const ALLOWED = ['accept', 'accept-encoding', 'content-encoding', 'content-length', 'content-type', 'user-agent', 'origin', 'referer',
	'cf-connecting-ip', 'forwarded', 'true-client-ip', 'x-client-ip', 'x-forwarded-for', 'x-real-ip'];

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
			const headers = { authorization: 'DPoP fixture-access-token', dpop: 'fixture-proof', 'x-keating-course-account': 'fixture-account', 'x-api-key': 'fixture-key' };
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
			},
			outboundRequests: outbound.length,
			outboundHeaderNames: names,
			notAllowed: names.filter(name => !ALLOWED.includes(name)),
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
		for (const path of PATHS) {
			const upstream = path.replace(/^\/ingest/, '') || '/';
			for (const method of ['GET', 'POST']) expect(outbound.some(r => r.method === method && new URL(r.url).pathname === upstream), `${method} ${path} forwarded`).toBe(true);
		}
		expect.soft(findings.notAllowed, 'outbound header names outside the allow-list').toEqual([]);
		expect.soft(findings.headersWithToken, 'outbound headers carrying the room token').toEqual([]);
		expect.soft(findings.urlsWithToken).toBe(0);
		for (const value of findings.originValues) expect.soft(['(none)', new URL(APP_URL).origin]).toContain(value);
		for (const value of findings.refererValues) expect.soft(['(none)', `${new URL(APP_URL).origin}/`]).toContain(value);
	});
}
