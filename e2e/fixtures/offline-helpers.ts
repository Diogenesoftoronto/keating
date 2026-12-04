import type { Page } from "@playwright/test";
import { expect } from "./test";

// Headless install boundary: manifest, activated worker controlling this page, cached app shell.
export async function installed(page: Page) {
	const href = await page.locator('link[rel="manifest"]').getAttribute("href");
	expect(href).toBeTruthy();
	expect(await page.evaluate(async url => (await (await fetch(url!)).json()).start_url, href)).toBeTruthy();
	await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
	await expect.poll(() => page.evaluate(async () => {
		if (!navigator.serviceWorker.controller) return false;
		for (const key of await caches.keys()) {
			const entries = await (await caches.open(key)).keys();
			if (entries.some(entry => ["/", "/index.html"].includes(new URL(entry.url).pathname))) return true;
		}
		return false;
	})).toBe(true);
}

export async function offlineReload(page: Page, verify: () => Promise<void>) {
	await installed(page);
	await page.context().setOffline(true);
	try {
		await page.reload({ waitUntil: "domcontentloaded" });
		expect(await page.evaluate(() => navigator.onLine)).toBe(false);
		await verify();
	} finally {
		await page.context().setOffline(false);
	}
}
