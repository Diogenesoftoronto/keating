import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

/**
 * Record, once per run, whether the browser starts online (coordinator rule, 14:52).
 *
 * In a network namespace with only `lo`, Chromium reports `navigator.onLine === false` and the apps take their
 * offline paths, so every "online" result of that run is invalid. scripts/netns.sh adds a dummy interface (`qa0`)
 * with no route out to keep the browser online. This check proves it did, in the browser that the tests use. A run
 * that starts offline fails here, before any test, unless KEATING_E2E_ALLOW_OFFLINE_START=1. Offline cases go
 * offline on purpose, later, with `context.setOffline(true)`, and assert it.
 */
export default async function globalSetup() {
	const browser = await chromium.launch({ executablePath: process.env.KEATING_E2E_CHROME || undefined });
	let online: boolean;
	try {
		const page = await browser.newPage();
		online = await page.evaluate(() => navigator.onLine);
	} finally {
		await browser.close();
	}
	const line = `browser-online: navigator.onLine=${online} (chromium ${browser.version()})`;
	console.log(line);
	const results = process.env.KEATING_E2E_RESULTS ?? path.join(import.meta.dirname, "../test-results");
	fs.mkdirSync(results, { recursive: true });
	fs.writeFileSync(path.join(results, "browser-online.txt"), `${line}\n`);
	if (!online && process.env.KEATING_E2E_ALLOW_OFFLINE_START !== "1") {
		throw new Error("browser-online: Chromium starts offline (only loopback?); online results would be invalid. Run under scripts/netns.sh, which adds a dummy interface.");
	}
}
