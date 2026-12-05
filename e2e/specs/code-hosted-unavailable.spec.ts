/**
 * KQ-025: the built server does not serve the hosted notebook route, so a code block must not offer a
 * hosted run. Python says it is unavailable; TypeScript too large for the old local rule runs on the device.
 */
import { test, expect } from '../fixtures/test';
import { signIn, reachComposer, send } from '../fixtures/app';
import type { Page } from '@playwright/test';

const notebookRequests = (requests: Array<{ method: string; path: string }>) =>
	requests.filter(request => request.path.startsWith('/api/notorganic/notebook'));

async function replyWith(page: Page, ask: string, marker: string) {
	await signIn(page);
	await reachComposer(page);
	await send(page, ask);
	const block = page.locator('.ch-code').filter({ hasText: marker });
	await expect(block.getByRole('button', { name: 'Run', exact: true })).toBeVisible({ timeout: 90_000 });
	return block;
}

test('a Python block says hosted runs are unavailable and sends nothing', async ({ page, authority, network }) => {
	authority.onModel(call => call.lastUserText.includes('show python example'), { text: 'Here is an example:\n\n```python\nprint("python-marker")\n```' });
	const block = await replyWith(page, 'show python example', 'python-marker');
	await expect(block.getByRole('status')).toHaveText('Hosted runs unavailable');
	await expect(block.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
	expect(notebookRequests(network.appApi)).toEqual([]);
});

test('large TypeScript runs on the device', async ({ page, authority, network }) => {
	const source = `const marker: string = "large-ts-output"; console.log(marker)\n// ${'x'.repeat(9_000)}`;
	authority.onModel(call => call.lastUserText.includes('show large example'), { text: `Here is an example:\n\n\`\`\`ts\n${source}\n\`\`\`` });
	const block = await replyWith(page, 'show large example', 'large-ts-output');
	await expect(block.getByRole('status')).toHaveText('Runs on this device');
	await block.getByRole('button', { name: 'Run', exact: true }).click();
	await expect(page.getByRole('region', { name: 'Snippet output' })).toContainText('large-ts-output', { timeout: 90_000 });
	expect(notebookRequests(network.appApi)).toEqual([]);
});
