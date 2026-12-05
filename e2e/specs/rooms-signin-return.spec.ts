/**
 * Sign-in started from a room page must come back to that page: the invitation, the room library and a room
 * workspace. A signed-out visitor is offered sign-in on all three (the course access gate).
 *   KEATING_E2E_HTTPS_GATEWAY=1 playwright test specs/rooms-signin-return.spec.ts --workers 1
 *
 * Any build works: PostHog is not involved. On the app build, `/pricing` (the fallback destination) hands the
 * browser on to keating.help, which is answered here with a stub so the run can say where the learner ends.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { test, expect, HTTPS_GATEWAY } from '../fixtures/accounts';
import { signIn } from '../fixtures/app';
import type { secondLearner } from '../fixtures/code-helpers';

type Guest = Awaited<ReturnType<typeof secondLearner>>;

const needsGateway = () => test.skip(!HTTPS_GATEWAY, 'needs KEATING_E2E_HTTPS_GATEWAY=1: the server only verifies accounts against an HTTPS gateway');

/** The signed-in host makes a room and an invitation link for it. */
async function createRoomWithInvite(page: Page) {
	await signIn(page);
	await page.goto('/rooms');
	await page.getByRole('button', { name: 'New room' }).click();
	await page.getByLabel('Title', { exact: true }).fill(`Return ${randomUUID().slice(0, 6)}`);
	await page.getByText('When asked', { exact: true }).click();
	await page.getByRole('button', { name: 'Create room', exact: true }).click();
	await expect(page).toHaveURL(/\/rooms\/room_[0-9a-f-]+$/);
	const room = new URL(page.url()).pathname;
	await page.getByRole('button', { name: 'Invite', exact: true }).click();
	await page.getByRole('button', { name: 'Create invite link' }).click();
	const invite = new URL(await page.getByLabel('Invitation link').inputValue()).pathname;
	expect(invite).toMatch(/^\/rooms\/join\/[A-Za-z0-9_-]{20,}$/);
	return { room, invite };
}

/** A browser with no session opens `start`, signs in from that page, and is sent somewhere. */
async function signInFrom(guest: Guest, start: string, testInfo: TestInfo, name: string) {
	await guest.context.route('https://keating.help/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title><h1>keating.help stub</h1>' }));
	const page = await guest.context.newPage();
	await page.goto(start);
	// Reachable signed out: the page itself offers the way in.
	await expect(page.getByRole('button', { name: 'Check account' })).toBeVisible();
	expect(new URL(page.url()).pathname, 'the signed-out page stays at its address').toBe(start);
	expect(guest.authority.exchanges, 'signed out so far').toBe(0);

	const visited: string[] = [];
	page.on('request', request => {
		if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
		const url = new URL(request.url());
		visited.push(url.origin === new URL(page.url()).origin || url.hostname === '127.0.0.1' ? url.pathname : `${url.origin}${url.pathname}`);
	});
	await page.getByRole('button', { name: 'Check account' }).click();
	await page.getByRole('button', { name: 'Sign up / Sign in' }).click();
	const afterCallback = () => {
		const callback = visited.indexOf('/notorganic/callback');
		return callback < 0 ? undefined : visited[callback + 1];
	};
	// The callback page replaces itself with the return address; wait for that next document.
	await expect.poll(() => afterCallback() ?? '', { message: 'a page opened after the callback', timeout: 60_000 }).not.toBe('');
	// Let a destination that moves on by itself (the app build's /pricing) finish doing so.
	await page.waitForTimeout(3_000);

	const settled = new URL(page.url());
	const findings = {
		start,
		signInOfferedSignedOut: true,
		returnToSentToAuthority: guest.authority.authorizations.at(-1)?.get('return_to') ?? null,
		tokenExchanges: guest.authority.exchanges,
		openedAfterSignIn: afterCallback()!,
		settledAt: settled.hostname === '127.0.0.1' ? settled.pathname : `${settled.origin}${settled.pathname}`,
		navigations: visited,
	};
	// The invitation token is a fixture's, and still does not belong in a report.
	const redacted = JSON.stringify(findings, null, 2).replace(/(rooms(?:\/|%2F)join(?:\/|%2F))[A-Za-z0-9_-]{20,}/g, '$1<ROOM-TOKEN>');
	await testInfo.attach(name, { body: redacted, contentType: 'application/json' });
	fs.writeFileSync(testInfo.outputPath(name), redacted);

	expect(findings.tokenExchanges, 'sign-in completed').toBe(1);
	expect(findings.openedAfterSignIn, 'page opened after sign-in').toBe(start);
	expect(findings.settledAt, 'page the learner is left on').toBe(start);
	return page;
}

test('sign-in from a room invitation returns to the invitation', async ({ page, learner, invitee }, testInfo) => {
	needsGateway();
	void learner;
	const { invite } = await createRoomWithInvite(page);
	const returned = await signInFrom(await invitee(), invite, testInfo, 'rooms-signin-return-invite.json');
	await expect(returned.getByRole('button', { name: 'Join as learner' })).toBeVisible();
});

test('sign-in from the room library returns to the room library', async ({ learner, invitee }, testInfo) => {
	needsGateway();
	void learner;
	const returned = await signInFrom(await invitee(), '/rooms', testInfo, 'rooms-signin-return-library.json');
	await expect(returned.getByRole('button', { name: 'New room' })).toBeVisible();
});

test('sign-in from a room workspace returns to that room', async ({ page, learner, invitee }, testInfo) => {
	needsGateway();
	void learner;
	const { room, invite } = await createRoomWithInvite(page);
	// The same account joins in one browser, then opens the room in another that has no session.
	const first = await invitee();
	const joining = await first.context.newPage();
	await signIn(joining);
	await joining.goto(invite);
	await joining.getByRole('button', { name: 'Join as learner' }).click();
	await expect(joining).toHaveURL(new RegExp(`${room}$`));
	await joining.close();

	const returned = await signInFrom(await invitee(), room, testInfo, 'rooms-signin-return-room.json');
	await expect(returned.getByText('You: Learner')).toBeVisible();
});
