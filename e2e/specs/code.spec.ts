import { test, expect } from '../fixtures/test';
import { signIn, reachComposer, send } from '../fixtures/app';

for (const [language, source, output] of [
  ['js', 'console.log("first-js-output")', 'first-js-output'],
  ['ts', 'const value: string = "first-ts-output"; console.log(value)', 'first-ts-output'],
] as const) {
  test(`first use runs ${language} in a model reply`, async ({ page, authority }) => {
    authority.onModel(call => call.lastUserText.includes('show runnable example'), { text: `Here is an example:\n\n\`\`\`${language}\n${source}\n\`\`\`` });
    await signIn(page);
    await reachComposer(page);
    await send(page, 'show runnable example');
    await page.getByRole('button', { name: 'Run', exact: true }).click({ timeout: 90000 });
    await expect(page.getByText(output, { exact: true }).last()).toBeVisible({ timeout: 90000 });
  });
}

test('Linux snippet runs in the guest on first use', async ({ page, authority }) => {
  authority.onModel(c => c.lastUserText.includes('show shell example'), { text: 'Try this:\n\n```sh\nprintf "guest-marker\\n"\n```' });
  await signIn(page);
  await reachComposer(page);
  await send(page, 'show shell example');
  await page.getByRole('button', { name: 'Run', exact: true }).click({ timeout: 90000 });
  await expect(page.getByText('guest-marker', { exact: true }).last()).toBeVisible({ timeout: 90000 });
});

test('sandbox files, shell and snapshots work on first use', async ({ page }) => {
  await signIn(page);
  await reachComposer(page);
  // The runtime is exposed through the chat actions menu.
  await page.getByRole('button', { name: /more|actions|menu/i }).first().click();
  await page.getByRole('button', { name: 'NodePod runtime' }).click();
  const dialog = page.getByRole('dialog', { name: 'Runtime' });
  await expect(dialog).toBeVisible();
  const start = dialog.getByRole('button', { name: 'Start NodePod' });
  if (await start.isVisible()) await start.click();
  await dialog.getByRole('button', { name: 'Files', exact: true }).click();
  await dialog.getByLabel('New file or folder name').fill('qa-first-use.txt');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog.getByText('qa-first-use.txt')).toBeVisible();
  await dialog.getByRole('button', { name: 'Shell', exact: true }).click();
  await expect(dialog.locator('.xterm')).toBeVisible();
  await dialog.getByLabel('More runtime views').selectOption('snapshots');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog.getByText(/Session \([1-9]/)).toBeVisible();
});

test('model receives the result of a cold workspace tool call', async ({ page, authority }) => {
  authority.onModel(c => c.lastUserText.includes('run workspace probe'), { toolCalls: [{ name: 'run_script', arguments: { code: 'console.log("workspace-probe-result")' }, callId: 'qa_probe' }] }, 1);
  authority.onModel(c => c.raw.includes('workspace-probe-result') && c.raw.includes('qa_probe'), { text: 'Workspace probe complete.' }, 1);
  await signIn(page);
  await reachComposer(page);
  await send(page, 'run workspace probe');
  await expect.poll(() => authority.modelCalls.some(c => c.raw.includes('qa_probe') && c.raw.includes('workspace-probe-result')), { timeout: 90000 }).toBe(true);
  await expect(page.getByText('Workspace probe complete.')).toBeVisible();
});
