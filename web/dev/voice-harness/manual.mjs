// A person's way into the harness: a visible Chromium with a throwaway profile,
// inside run.sh's loopback-only namespace.
//
//   dev/voice-harness/run.sh --manual
//
// VOICE_HEADLESS=1 only proves the page loads there, with a fake microphone.
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { couldLeaveThisMachine } from "./isolation.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.VOICE_BASE ?? "http://127.0.0.1:5199";
const target = new URL(BASE);
if (target.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) || target.username || target.password || couldLeaveThisMachine()) {
	console.error("refusing to run: use dev/voice-harness/run.sh --manual");
	process.exit(2);
}
const { chromium } = createRequire(path.join(process.env.VOICE_PLAYWRIGHT ?? path.resolve(here, "../../../spikes/flue-host"), "package.json"))("playwright");

const headless = process.env.VOICE_HEADLESS === "1";
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "keating-voice-profile-"));
try {
	const context = await chromium.launchPersistentContext(profile, {
		executablePath: process.env.VOICE_CHROME || undefined,
		headless,
		viewport: null,
		permissions: ["microphone"],
		args: ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
			...(headless ? ["--use-fake-device-for-media-stream"] : [])],
	});
	const page = context.pages()[0] ?? await context.newPage();
	await page.goto(`${BASE}/dev/voice-harness/index.html`, { timeout: 120_000 });
	await page.getByRole("button", { name: "Start a live conversation" }).waitFor({ timeout: 120_000 });
	console.log(`navigator.onLine ${await page.evaluate(() => navigator.onLine)}`);
	console.log("The harness is open. Close the browser window to stop.");
	if (!headless) await new Promise((resolve) => context.on("close", resolve));
	await context.close();
} finally {
	fs.rmSync(profile, { recursive: true, force: true });
}
