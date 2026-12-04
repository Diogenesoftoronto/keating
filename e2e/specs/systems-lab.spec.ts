import { test, expect } from '../fixtures/test';

test('Systems Lab runs the Linux starter lesson', async ({ page }) => {
  await page.goto('/labs/systems');
  await expect(page.getByRole('navigation', { name: 'Systems lessons' })).toBeVisible();
  const editor = page.getByLabel('Edit rotate.sh');
  await editor.fill((await editor.inputValue()).replace("printf '%s\\n' linked >>build.log", "printf '%s\\n' linked >&3"));
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByLabel('Run output')).toBeVisible({ timeout: 90000 });
  await expect(page.getByLabel('Run output')).toContainText('compiling\nlinked');
});
