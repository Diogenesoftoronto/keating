import { test, expect } from '../fixtures/test';
import { signIn } from '../fixtures/app';
import { secondLearner } from '../fixtures/code-helpers';

test('create a room and join its invite in another browser context', async ({ page, browser }) => {
  await signIn(page);
  await page.goto('/rooms');
  await expect(page.getByRole('button', { name: 'New room' })).toBeVisible();
  await page.getByRole('button', { name: 'New room' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Proof workshop');
  await page.getByRole('button', { name: 'Create room', exact: true }).click();
  await expect(page).toHaveURL(/\/rooms\/[^/]+$/);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const url = await page.getByLabel('Invitation link').inputValue();
  const guest = await secondLearner(browser);
  try {
    const guestPage = await guest.context.newPage();
    await signIn(guestPage);
    await guestPage.goto(new URL(url).pathname);
    await guestPage.getByRole('button', { name: /Join as/ }).click();
    await expect(guestPage).toHaveURL(/\/rooms\/[^/]+$/);
    await expect(guestPage.getByText('Proof workshop').first()).toBeVisible();
    expect(guest.authority.failures).toEqual([]);
    expect(guest.guard.unexpected()).toEqual([]);
    expect(guest.forbidden).toEqual([]);
  } finally { await guest.close(); }
});

test('create a course and join its invite in another browser context', async ({ page, browser }) => {
  await signIn(page);
  await page.goto('/courses');
  await expect(page.getByRole('button', { name: /assemble manually/i }).first()).toBeVisible();
  await page.getByRole('button', { name: /assemble manually/i }).first().click();
  await page.getByRole('button', { name: 'Create blank course' }).click();
  await expect(page).toHaveURL(/\/courses\/[^/]+$/);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await page.getByRole('button', { name: 'Create link and QR code' }).click();
  const link = await page.getByText(/\/courses\/join\//).first().textContent();
  expect(link).toBeTruthy();
  const guest = await secondLearner(browser);
  try {
    const guestPage = await guest.context.newPage();
    await signIn(guestPage);
    await guestPage.goto(new URL(link!.trim()).pathname);
    await expect(guestPage).toHaveURL(/\/courses\/(?!join\/)[^/]+$/);
    await expect(guestPage.locator('main:visible, h1:visible').first()).toBeVisible();
    expect(guest.authority.failures).toEqual([]);
    expect(guest.guard.unexpected()).toEqual([]);
    expect(guest.forbidden).toEqual([]);
  } finally { await guest.close(); }
});

test('self-paced learning opens', async ({ page }) => {
  await page.goto('/learn');
  await expect(page.locator('main:visible')).toBeVisible();
  await expect(page.getByRole('heading').first()).toBeVisible();
});
