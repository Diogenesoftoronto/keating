import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { prepareHttpsGateway } from "./support/https-gateway";

/**
 * Keating browser suite. Runs against a production build (web/.output from e2e/scripts/build.sh),
 * served by the real Nitro server with outbound traffic refused (support/offline-guard.mjs).
 *
 *   KEATING_E2E_OUTPUT   path to a built web/.output (default ../web/.output)
 *   KEATING_E2E_APP_PORT app port (default 45961; K reserves 45861). Use a different port per concurrent run.
 *   KEATING_E2E_WORKERS  parallel workers (default 1, at most 3 on fedora)
 *   KEATING_E2E_CHROME   Chromium executable (default: Playwright's chromium-1255 in ~/.cache/ms-playwright)
 *   KEATING_E2E_APP_URL  set to an already-running app to skip the local server (connected run)
 *   KEATING_E2E_HTTPS_GATEWAY=1  trust a loopback HTTPS gateway for the server's own account checks
 *                        (rooms and courses; run those specs alone, with one worker)
 */
const port = Number(process.env.KEATING_E2E_APP_PORT ?? 45961);
const external = Boolean(process.env.KEATING_E2E_APP_URL);
if (!external) process.env.KEATING_E2E_APP_URL = `http://127.0.0.1:${port}`;
const output = path.resolve(process.env.KEATING_E2E_OUTPUT ?? path.join(import.meta.dirname, "../web/.output"));
const state = fs.mkdtempSync(path.join(os.tmpdir(), "keating-e2e-server-"));
process.env.KEATING_E2E_SERVER_BLOCKS ??= path.join(state, "server-blocks.jsonl");
const workers = Math.min(3, Number(process.env.KEATING_E2E_WORKERS ?? 1));
const tls = process.env.KEATING_E2E_HTTPS_GATEWAY === "1" && !external ? prepareHttpsGateway() : undefined;

export default defineConfig({
	testDir: "./specs",
	outputDir: process.env.KEATING_E2E_RESULTS ?? "./test-results",
	timeout: 120_000,
	expect: { timeout: 15_000 },
	fullyParallel: false,
	workers,
	retries: 0,
	forbidOnly: true,
	reporter: [["list"], ["json", { outputFile: path.join(process.env.KEATING_E2E_RESULTS ?? "./test-results", "results.json") }]],
	globalSetup: "./support/global-setup.ts",
	globalTeardown: "./support/global-teardown.ts",
	use: {
		baseURL: process.env.KEATING_E2E_APP_URL,
		serviceWorkers: "block",
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
		launchOptions: { executablePath: process.env.KEATING_E2E_CHROME || undefined },
	},
	projects: [
		{ name: "desktop", use: { ...devices["Desktop Chrome"], channel: undefined }, testIgnore: /\.mobile\.spec\.ts$/ },
		{ name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /\.mobile\.spec\.ts$/ },
	],
	webServer: external ? undefined : {
		command: `node --import ${path.join(import.meta.dirname, "support/offline-guard.mjs")} ${path.join(output, "server/index.mjs")}`,
		url: `http://127.0.0.1:${port}/`,
		reuseExistingServer: false,
		timeout: 120_000,
		stdout: "ignore",
		stderr: "pipe",
		env: {
			PORT: String(port),
			HOST: "127.0.0.1",
			NITRO_PORT: String(port),
			NITRO_HOST: "127.0.0.1",
			NODE_ENV: "production",
			NOTORGANIC_ENABLED: "true",
			NOTORGANIC_ISSUER: tls?.origin ?? process.env.KEATING_E2E_GATEWAY_URL ?? process.env.KEATING_E2E_AUTHORITY_URL ?? "http://127.0.0.1:45862",
			NOTORGANIC_CHECKOUT_RETURN_ORIGINS: "",
			KEATING_JUDGEMENT_ENDPOINT: "http://127.0.0.1:9/v1/systemone",
			KEATING_SHARE_STORAGE_DIR: path.join(state, "share"),
			KEATING_COURSES_STORAGE_DIR: path.join(state, "courses"),
			KEATING_COURSE_MATERIALS_STORAGE_DIR: path.join(state, "materials"),
			KEATING_SUBMISSION_STORAGE_DIR: path.join(state, "submissions"),
			KEATING_TRAINING_DATASETS_STORAGE_DIR: path.join(state, "datasets"),
			KEATING_PROFILE_MODERATION_STORAGE_DIR: path.join(state, "moderation"),
			KEATING_SERVER_STATE_DIR: state,
			KEATING_E2E_SERVER_BLOCKS: process.env.KEATING_E2E_SERVER_BLOCKS!,
			// Optional: headers of every refused outbound fetch (see support/offline-guard.mjs), for proxy checks.
			...(process.env.KEATING_E2E_SERVER_CAPTURE ? { KEATING_E2E_SERVER_CAPTURE: process.env.KEATING_E2E_SERVER_CAPTURE } : {}),
			TMPDIR: state,
			...(tls ? { NODE_EXTRA_CA_CERTS: tls.caFile } : {}),
		},
	},
});
