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
