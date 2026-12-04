/**
 * Shared Playwright fixtures for the Keating browser suite.
 *
 * - `guard` (auto): fails the test on any console error, uncaught exception or unhandled rejection
 *   that the test did not explicitly allow with `guard.allow(pattern, reason)`. Every line an allowance
 *   let through is attached to the result as allowed-console-lines.json, with the pattern and reason.
 * - `network` (auto): every request leaves the browser only to the app under test or to the fixture
 *   authority. Anything else is aborted and recorded; any attempt to reach a notorganic.info host, a
 *   model provider or a payment provider fails the test.
 * - `authority`: the synthetic NotOrganic authority/gateway (fixtures/authority.ts), reset per test.
 *
 * Environment:
 *   KEATING_E2E_APP_URL        app origin (default http://127.0.0.1:45961)
 *   KEATING_E2E_AUTHORITY_URL  authority origin baked into the build (default http://127.0.0.1:45862)
 *   KEATING_E2E_GATEWAY_URL    gateway (API) origin baked into the build (default = authority)
 *   KEATING_E2E_CONNECTED=1    connected run: do not script the authority; allow the authority, gateway
 *                              and KEATING_E2E_MAILSINK_URL origins through (isolated stack only).
 */
import { test as base, expect, type BrowserContext, type ConsoleMessage, type Page } from "@playwright/test";
import { FixtureAuthority } from "./authority";

export const APP_URL = (process.env.KEATING_E2E_APP_URL ?? "http://127.0.0.1:45961").replace(/\/+$/, "");
export const AUTHORITY_URL = (process.env.KEATING_E2E_AUTHORITY_URL ?? "http://127.0.0.1:45862").replace(/\/+$/, "");
export const GATEWAY_URL = (process.env.KEATING_E2E_GATEWAY_URL ?? AUTHORITY_URL).replace(/\/+$/, "");
export const MAILSINK_URL = process.env.KEATING_E2E_MAILSINK_URL?.replace(/\/+$/, "");
export const CONNECTED = process.env.KEATING_E2E_CONNECTED === "1";

export const FORBIDDEN_HOSTS = [/notorganic\.info$/i, /openai\.com$/i, /anthropic\.com$/i, /generativelanguage\.googleapis\.com$/i, /aiplatform\.googleapis\.com$/i, /typesafe\.ai$/i,
	/stripe\.com$/i, /polar\.sh$/i, /tavus\.io$/i, /daily\.co$/i, /keating\.help$/i, /twyne\.love$/i, /railway\.app$/i, /posthog\.com$/i];

export interface GuardIssue { kind: "console" | "pageerror" | "rejection" | "fixture-network"; text: string; url?: string; page: string }

/** A console line, page error or rejection that an allowance let through, and which allowance. */
export interface AllowedLine { kind: GuardIssue["kind"]; page: string; line: string; pattern: string; reason: string }

/** Guards made during the running test: the suite's own and any second browser's. A worker runs one test at a time. */
let guardsOfTest: Guard[] = [];

export class Guard {
	readonly issues: GuardIssue[] = [];
	/**
	 * Suite-wide allowances. Each names a bug id in reports/qa/keating-bugs.md or an environment cause.
	 * Keep this list short; prefer per-test guard.allow().
	 */
	private allowed: Array<{ pattern: RegExp; reason: string }> = [
		{ pattern: /\/api\/courses\/session .*503|503 \(Not Organic hosted access requires a deployment-owned/, reason: "KQ-001: /api/courses/session answers 503 by design on every page" },
		{ pattern: /503 \(Course account verification requires an HTTPS gateway origin/, reason: "environment: loopback fixture gateway is http" },
	];
	/** URLs the network fixture aborted on purpose; console noise about them is not a defect. */
	readonly blockedUrls = new Set<string>();

	constructor() {
		guardsOfTest.push(this);
	}

	/** Accept a console error or page error matching `pattern`. Give the reason; it ends up in the report. */
	allow(pattern: RegExp, reason: string) {
		this.allowed.push({ pattern, reason });
	}

	attach(page: Page) {
		const label = () => { try { return new URL(page.url()).pathname; } catch { return page.url(); } };
		page.on("console", (message: ConsoleMessage) => {
			if (message.type() !== "error") return;
			const url = message.location()?.url;
			const text = message.text();
			if (text.startsWith("[e2e-unhandledrejection]")) return this.issues.push({ kind: "rejection", text: text.slice(24), page: label() });
			if (url && /Failed to load resource/.test(text) && this.blockedUrls.has(url)) return;
			// A 4xx/5xx from the fixture authority is a gap in the fixture, not an app defect. Recorded, not failing.
			if (url && /Failed to load resource/.test(text) && url.startsWith(AUTHORITY_URL)) return this.issues.push({ kind: "fixture-network", text, url, page: label() });
			this.issues.push({ kind: "console", text: url ? `${text} [${url}]` : text, url, page: label() });
		});
		page.on("pageerror", error => this.issues.push({ kind: "pageerror", text: `${error.name}: ${error.message}`, page: label() }));
	}

	/** What `unexpected()` leaves out because an allowance matched it. Query and fragment values are not kept. */
	allowedLines(): AllowedLine[] {
		return this.issues.flatMap(issue => {
			if (issue.kind === "fixture-network") return [];
			const match = this.allowed.find(({ pattern }) => pattern.test(issue.text));
			if (!match) return [];
			const line = issue.text.replace(/([?&#][^=&#\s\]]+=)[^&#\s\]]+/g, "$1…");
			return [{ kind: issue.kind, page: issue.page, line, pattern: String(match.pattern), reason: match.reason }];
		});
	}

	unexpected() {
		return this.issues.filter(issue => issue.kind !== "fixture-network" && !this.allowed.some(({ pattern }) => pattern.test(issue.text)));
	}
}

export class NetworkLog {
	readonly blocked: Array<{ method: string; url: string }> = [];
	readonly forbidden: string[] = [];
	readonly appApi: Array<{ method: string; path: string }> = [];
}

/** Real origin of this worker's fixture authority server. */
let authorityServer: { origin: string; close: () => Promise<void> } | undefined;
const workerAuthority = new FixtureAuthority();

async function installNetwork(context: BrowserContext, guard: Guard, log: NetworkLog, authority: FixtureAuthority) {
	const app = new URL(APP_URL);
	const authorityOrigin = new URL(AUTHORITY_URL).origin;
	const gatewayOrigin = new URL(GATEWAY_URL).origin;
	const passThrough = new Set([app.origin]);
	if (CONNECTED) [authorityOrigin, gatewayOrigin, MAILSINK_URL && new URL(MAILSINK_URL).origin].forEach(o => o && passThrough.add(o));
	await context.route("**/*", async route => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();
		if (!CONNECTED && (url.origin === authorityOrigin || url.origin === gatewayOrigin) && authorityServer) {
			// Forward to this worker's authority server; responses (including streams) pass through unbuffered.
			return route.continue({ url: authorityServer.origin + url.pathname + url.search });
		}
		if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
			// Web fonts: answer locally with nothing so pages render with fallback fonts and no network.
			return route.fulfill({ status: 200, contentType: url.hostname.includes("gstatic") ? "font/woff2" : "text/css", body: "" });
		}
		if (passThrough.has(url.origin)) {
			if (url.origin === app.origin && url.pathname.startsWith("/api/")) log.appApi.push({ method: request.method(), path: url.pathname });
			return route.continue();
		}
		if (FORBIDDEN_HOSTS.some(pattern => pattern.test(url.hostname))) log.forbidden.push(`${request.method()} ${url.origin}${url.pathname}`);
		log.blocked.push({ method: request.method(), url: url.origin + url.pathname });
		guard.blockedUrls.add(request.url());
		return route.abort("blockedbyclient");
	});
	await context.addInitScript(() => {
		window.addEventListener("unhandledrejection", event => {
			const reason = event.reason instanceof Error ? `${event.reason.name}: ${event.reason.message}` : String(event.reason);
			console.error(`[e2e-unhandledrejection] ${reason}`);
		});
	});
	void authority;
}

interface Fixtures {
	guard: Guard;
	network: NetworkLog;
	authority: FixtureAuthority;
}

interface WorkerFixtures {
	authorityWorker: FixtureAuthority;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
	authorityWorker: [async ({}, use) => {
		if (!CONNECTED) authorityServer = await workerAuthority.listen();
		await use(workerAuthority);
		await authorityServer?.close();
		authorityServer = undefined;
	}, { scope: "worker" }],

	authority: async ({ authorityWorker }, use) => {
		authorityWorker.reset();
		authorityWorker.appOrigin = APP_URL;
		authorityWorker.publicOrigin = AUTHORITY_URL;
		await use(authorityWorker);
		expect(authorityWorker.failures, "fixture authority contract failures").toEqual([]);
	},

	guard: [async ({ context }, use, testInfo) => {
		guardsOfTest = [];
		const guard = new Guard();
		context.on("page", page => guard.attach(page));
		for (const page of context.pages()) guard.attach(page);
		await use(guard);
		const unexpected = guard.unexpected();
		const allowed = guardsOfTest.flatMap(made => made.allowedLines());
		if (allowed.length) await testInfo.attach("allowed-console-lines.json", { body: JSON.stringify(allowed, null, 2), contentType: "application/json" });
		const fixtureGaps = guard.issues.filter(issue => issue.kind === "fixture-network");
		if (fixtureGaps.length) await testInfo.attach("fixture-gaps.json", { body: JSON.stringify(fixtureGaps, null, 2), contentType: "application/json" });
		if (unexpected.length) await testInfo.attach("console-errors.json", { body: JSON.stringify(unexpected, null, 2), contentType: "application/json" });
		expect(unexpected, "unexpected console errors, uncaught exceptions or unhandled rejections").toEqual([]);
	}, { auto: true }],

	network: [async ({ context, guard, authority }, use, testInfo) => {
		const log = new NetworkLog();
		await installNetwork(context, guard, log, authority);
		await use(log);
		if (log.blocked.length) await testInfo.attach("blocked-requests.json", { body: JSON.stringify(log.blocked, null, 2), contentType: "application/json" });
		expect(log.forbidden, "requests aimed at live services (notorganic.info, model or payment providers)").toEqual([]);
	}, { auto: true }],
});

export { expect };

/** The chat composer. */
export function composer(page: Page) {
	return page.getByPlaceholder(/Message Keating/i);
}

/** Learner-visible Keating reply bubbles. */
export function replyBubbles(page: Page) {
	return page.locator('.keating-bubble[data-quote-source-label="Keating\'s reply"]');
}
