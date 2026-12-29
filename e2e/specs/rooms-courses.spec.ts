/**
 * Rooms and courses (matrix RC1–RC4). RC1–RC3 and the course workspace need the HTTPS gateway:
 *   KEATING_E2E_HTTPS_GATEWAY=1 playwright test specs/rooms-courses.spec.ts
 * Without it those tests are skipped; /learn runs either way.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, HTTPS_GATEWAY, HOST, INVITEE } from '../fixtures/accounts';
import { signIn } from '../fixtures/app';

// Sign-in through the callback page lands on /chat, so go to the page under test afterwards.
async function signInThenOpen(page: Page, path: string) {
  await signIn(page);
  await page.goto(path);
}

// The server keeps rooms and courses for the whole run, so every test names its own.
const named = (title: string) => `${title} ${randomUUID().slice(0, 6)}`;

const needsGateway = () => test.skip(!HTTPS_GATEWAY, 'needs KEATING_E2E_HTTPS_GATEWAY=1: the server only verifies accounts against an HTTPS gateway');

async function createRoom(page: Page, title: string) {
  await signInThenOpen(page, '/rooms');
  await page.getByRole('button', { name: 'New room' }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  // Keating only speaks when asked, so the conversation below is the two learners'.
  await page.getByText('When asked', { exact: true }).click();
  await page.getByRole('button', { name: 'Create room', exact: true }).click();
  await expect(page).toHaveURL(/\/rooms\/[^/]+$/);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}

async function createCourse(page: Page, title: string) {
  await signInThenOpen(page, '/courses');
  await expect(page.getByText('Account workspace')).toBeVisible();
  await page.getByRole('button', { name: /assemble manually/i }).first().click();
  await page.getByLabel('Course title').fill(title);
  await page.getByRole('button', { name: 'Create blank course' }).click();
  await expect(page).toHaveURL(/\/courses\/(?!join\/)[^/]+$/);
  await expect(page.getByRole('tablist', { name: 'Course views' })).toBeVisible();
}

const say = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: /^Message as / }).fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
};

test('RC1: a signed-in learner creates a room and finds it again', async ({ page, learner, gateway }) => {
  needsGateway();
  const room = named('Proof workshop');
  await createRoom(page, room);
  await expect(page.getByText('You: Host')).toBeVisible();
  // The server verified this account itself, over HTTPS, with the browser's proof.
  expect(gateway.requests.filter(r => r.status === 200 && r.did === learner.did).length).toBeGreaterThan(0);
  expect(learner).toBe(HOST);
  await page.goto('/rooms');
  await expect(page.getByRole('region', { name: 'Your rooms' }).getByText(room)).toBeVisible();
});

test('RC2: an invitee joins the room by invite link and both talk live', async ({ page, learner, invitee, gateway }) => {
  needsGateway();
  const room = named('Proof workshop');
  void learner;
  await createRoom(page, room);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = new URL(await page.getByLabel('Invitation link').inputValue());
  expect(link.pathname).toMatch(/^\/rooms\/join\/.+/);

  const guest = await invitee();
  const guestPage = await guest.context.newPage();
  await signInThenOpen(guestPage, '/rooms');
  await expect(guestPage.getByRole('heading', { name: 'No rooms yet' })).toBeVisible();
  await guestPage.goto(link.pathname);
  await expect(guestPage.getByRole('heading', { name: room })).toBeVisible();
  await guestPage.getByRole('button', { name: 'Join as learner' }).click();
  await expect(guestPage).toHaveURL(/\/rooms\/(?!join\/)[^/]+$/);
  await expect(guestPage.getByText('You: Learner')).toBeVisible();
  expect(gateway.requests.some(r => r.status === 200 && r.did === INVITEE.did)).toBe(true);

  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(guestPage.getByText('Live', { exact: true })).toBeVisible();
  await say(guestPage, 'Invitee here: is zero even?');
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('Invitee here: is zero even?')).toBeVisible();
  await say(page, 'Host answer: yes, zero is twice zero.');
  await expect(guestPage.getByRole('region', { name: 'Conversation' }).getByText('Host answer: yes, zero is twice zero.')).toBeVisible();

  await guestPage.reload();
  await expect(guestPage.getByRole('region', { name: 'Conversation' }).getByText('Host answer: yes, zero is twice zero.')).toBeVisible();
});

test('RC3: an invitee joins a new course by invite link', async ({ page, learner, invitee, gateway }) => {
  needsGateway();
  const title = named('Fractions together');
  void learner;
  await createCourse(page, title);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite to this course' });
  await dialog.getByRole('button', { name: 'Create link and QR code' }).click();
  const link = new URL((await dialog.getByText(/\/courses\/join\//).textContent())!.trim());

  const guest = await invitee();
  const guestPage = await guest.context.newPage();
  await signInThenOpen(guestPage, '/courses');
  await expect(guestPage.getByRole('heading', { name: 'Bring your first big question.' })).toBeVisible();
  await guestPage.goto(link.pathname);
  await expect(guestPage).toHaveURL(/\/courses\/(?!join\/)[^/]+$/);
  await expect(guestPage.getByRole('tablist', { name: 'Course views' })).toBeVisible();
  await expect(guestPage.getByText(title).first()).toBeVisible();
  // A student reads, discusses and (peer deck edits being on) builds cards; reviewing and inviting stay with the owner.
  await expect(guestPage.getByRole('tab', { name: 'Discuss' })).toBeVisible();
  await expect(guestPage.getByRole('tab', { name: 'Review' })).toHaveCount(0);
  await expect(guestPage.getByRole('button', { name: 'Invite', exact: true })).toHaveCount(0);
  expect(gateway.requests.some(r => r.status === 200 && r.did === INVITEE.did)).toBe(true);

  await guestPage.goto('/courses');
  await expect(guestPage.getByRole('region', { name: 'Your courses' }).getByRole('heading', { name: title })).toBeVisible();
  await page.goto('/courses');
  await expect(page.getByRole('region', { name: 'Your courses' }).getByRole('link', { name: title }).getByText('2 people')).toBeVisible();
});

test('RC4: the course workspace reopens from the library after a reload', async ({ page, learner }) => {
  needsGateway();
  const title = named('Fractions together');
  void learner;
  await createCourse(page, title);
  const workspace = new URL(page.url()).pathname;
  await page.goto('/courses');
  await page.getByRole('region', { name: 'Your courses' }).getByRole('heading', { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`${workspace}(\\?.*)?$`));
  for (const view of ['Read', 'Discuss', 'Build']) {
    await page.getByRole('tab', { name: view }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
  }
  await page.reload();
  await expect(page.getByRole('tablist', { name: 'Course views' })).toBeVisible();
  await expect(page.getByText(title).first()).toBeVisible();
});

/** A signed-out person follows an invite link and signs in from the page they landed on. */
async function signInFromGate(page: Page) {
  await page.getByRole('button', { name: 'Check account' }).click();
  await page.getByRole('button', { name: 'Sign up / Sign in' }).click();
}

test('RC2: a signed-out invitee returns to the room invitation after signing in', async ({ page, learner, invitee }) => {
  needsGateway();
  const room = named('Proof workshop');
  void learner;
  await createRoom(page, room);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const link = new URL(await page.getByLabel('Invitation link').inputValue());

  const guest = await invitee();
  const guestPage = await guest.context.newPage();
  await guestPage.goto(link.pathname);
  const visited: string[] = [];
  guestPage.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === guestPage.mainFrame()) visited.push(new URL(request.url()).pathname);
  });
  await signInFromGate(guestPage);
  // The callback page replaces itself with the return address; wait for that next document.
  await expect.poll(() => visited.length > visited.indexOf('/notorganic/callback') + 1 && visited.includes('/notorganic/callback')).toBe(true);
  expect(visited[visited.indexOf('/notorganic/callback') + 1], 'page opened after sign-in').toBe(link.pathname);
  await expect(guestPage.getByRole('button', { name: 'Join as learner' })).toBeVisible();
});

test('RC3: a signed-out invitee returns to the course invitation after signing in', async ({ page, learner, invitee }) => {
  needsGateway();
  const title = named('Fractions together');
  void learner;
  await createCourse(page, title);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite to this course' });
  await dialog.getByRole('button', { name: 'Create link and QR code' }).click();
  const link = new URL((await dialog.getByText(/\/courses\/join\//).textContent())!.trim());

  const guest = await invitee();
  const guestPage = await guest.context.newPage();
  await guestPage.goto(link.pathname);
  await signInFromGate(guestPage);
  await expect(guestPage).toHaveURL(/\/courses\/(?!join\/)[^/]+$/);
  await expect(guestPage.getByText(title).first()).toBeVisible();
});

const PLAN = {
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
const MATERIAL = {
  explanation: 'Multiply the top and bottom by the same number and the value stays the same.',
  questions: [
    { kind: 'multiple_choice', prompt: 'Which fraction equals 1/2?', choices: ['4/8', '2/8', '4/6'], answer: '4/8', explanation: 'Half of eight is four.', hint: 'Halve the bottom number.' },
    { kind: 'fill_in', prompt: '1/2 is ____ eighths.', answers: ['4'], explanation: 'Half of eight is four.', hint: 'What times 2 makes 8?' },
    { kind: 'open', prompt: 'How do you write 1/2 in eighths?', rubric: 'Answers 4/8.', hint: 'What times 2 makes 8?' },
  ],
};

test('RC4: /learn drafts, starts and keeps a self-paced course', async ({ page, authority, learner }) => {
  void learner;
  authority.onModel(/You design short self-paced courses/, { text: JSON.stringify(PLAN) });
  authority.onModel(/You prepare study material/, { text: JSON.stringify(MATERIAL) });
  await signInThenOpen(page, '/learn');
  await expect(page.getByRole('heading', { name: 'Study one thing at your own pace' })).toBeVisible();
  await page.getByLabel('Paper, topic or repository').fill('Equivalent fractions');
  await page.getByRole('button', { name: 'Draft a plan' }).click();
  await expect(page).toHaveURL(/\/learn\/[^/]+$/);
  await expect(page.getByRole('heading', { name: 'Review this plan' })).toBeVisible();
  await page.getByRole('button', { name: 'Approve and start preparing' }).click();
  await expect(page.getByText('All 4 activities are prepared.')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByText(MATERIAL.explanation)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Equivalent fractions', level: 1 })).toBeVisible();
  await page.goto('/learn');
  await expect(page.getByRole('link', { name: 'Continue: Equivalent fractions' })).toBeVisible();
});
