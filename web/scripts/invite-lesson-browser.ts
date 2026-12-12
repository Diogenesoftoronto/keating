/** Runs the built app against browser fixtures or an isolated NotOrganic stack. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chromium, type Page, type Route } from "../../spikes/flue-host/node_modules/playwright-core/index.js";
import { NOTORGANIC_DEFAULT_MODEL } from "../src/notorganic-provider";
import { INVITE_LESSON_SCOPES } from "../src/notorganic-provider/authorization-contract";

const { values } = parseArgs({ options: {
	app: { type: "string", default: "http://127.0.0.1:45861" },
	authority: { type: "string", default: "http://127.0.0.1:45862" },
	gateway: { type: "string" },
	"mail-sink": { type: "string" },
	invite: { type: "string" },
	"return-to": { type: "string" },
	"build-sha": { type: "string" },
	"fixture-tutor-error": { type: "string" },
	"fixture-delegation": { type: "boolean" },
} });

function loopback(value: string): URL {
	const url = new URL(value);
	assert.ok((url.protocol === "http:" || url.protocol === "https:")
		&& ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password,
	"The invite exercise requires isolated loopback endpoints");
	return url;
}

const app = loopback(values.app).origin;
const authority = loopback(values.authority).origin;
const gateway = loopback(values.gateway ?? authority).origin;
const mailSink = values["mail-sink"] ? loopback(values["mail-sink"]) : undefined;
const isConfirmedCallback = (url: URL) => url.origin === app && url.pathname === "/notorganic/callback" && url.searchParams.get("confirmed") === "1";
const tutorErrors = {
	email_not_verified: { status: 403, copy: "Confirm your email to get started." },
	verification_unknown: { status: 503, copy: "We couldn’t check your email confirmation status." },
	insufficient_funds: { status: 402, copy: "Your Not Organic wallet doesn’t have enough credit to continue." },
	provider_billing_error: { status: 502, copy: "Keating’s model provider has a billing issue." },
} as const;
const tutorErrorCode = values["fixture-tutor-error"];
assert.ok(!tutorErrorCode || (!mailSink && Object.hasOwn(tutorErrors, tutorErrorCode)),
	"Tutor error injection requires a known code and the synthetic authority.");
const tutorError = tutorErrorCode ? tutorErrors[tutorErrorCode as keyof typeof tutorErrors] : undefined;
const fixtureDelegation = values["fixture-delegation"];
assert.ok(!fixtureDelegation || (!mailSink && !tutorError), "Delegation injection requires the synthetic authority's successful lesson.");
const invite = values.invite ?? (mailSink ? "synthetic-keating-invite" : "fixture-fractions");
const buildSha = values["build-sha"];
assert.match(buildSha ?? "", /^[0-9a-f]{40}$/, "Pass the full SHA for the running built app with --build-sha");
assert.equal(execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), buildSha);
const builtPublic = new URL("../.output/public/", import.meta.url);
const entryPath = (await readFile(new URL("index.html", builtPublic), "utf8"))
	.match(/<script\b[^>]*type="module"[^>]*src="(\/assets\/[\w.-]+\.js)"/)?.[1];
assert.ok(entryPath, "The local production artifact has no browser entry module.");
const entryHash = createHash("sha256").update(await readFile(new URL(`.${entryPath}`, builtPublic))).digest("hex");
// A fresh verification link carries a provider-validated plain path. Use a distinct
// destination to catch a silent fallback to /chat. Keep the query case for the
// synthetic authority and for explicit provider interoperability checks.
const returnTo = values["return-to"] ?? (mailSink ? "/labs/systems" : "/chat?fixture=invite");
assert.ok(["/labs/systems", "/chat", "/chat?fixture=invite"].includes(returnTo), "Choose a fixture return destination.");
const account = { id: "fixture-learner", did: "did:plc:fixture", emailVerificationStatus: "confirmed", emailConfirmed: true };
const fixtureGrants = ["wallet:read", ...INVITE_LESSON_SCOPES];
const sandboxSqliteWasm = "https://cdn.jsdelivr.net/npm/wa-sqlite@1.0.0/dist/wa-sqlite.wasm";
const lesson = "Half is four eighths, so it is greater than three eighths. To compare, rewrite both fractions with the same denominator. Practice: which is greater, one half or five eighths?";
const delegateTask = "Check that converting one half to eighths preserves its value.";
const delegateResult = "The equivalent fraction is four eighths. Multiplying numerator and denominator by four preserves the value.";
const delegateName = "keating_task";
const delegateCallId = "call_fraction_check";
const starterCreditMicros = 500_000;
const coder = (value: string) => createHash("sha256").update(value).digest("base64url");

async function assertIsolatedStarterGrant(sink: URL) {
	const response = await fetch(new URL("/_fixture/state", sink), { redirect: "error", signal: AbortSignal.timeout(10_000) });
	assert.ok(response.ok, `Isolated grant state returned HTTP ${response.status}`);
	const state = await response.json() as {
		invites: { inviteId: string; product: string; uses: number }[];
		redemptions: { inviteId: string; did: string }[];
		grants: { program: string; productScope: string; amountMicros: number; did: string }[];
		heldGrants: unknown[];
		starterCreditBudget: number;
	};
	const invites = state.invites.filter(item => item.product === "keating");
	assert.equal(invites.length, 1, "Expected one isolated Keating invite.");
	assert.equal(invites[0]?.uses, 1, "Keating invite must be used once.");
	const redemptions = state.redemptions.filter(item => item.inviteId === invites[0]?.inviteId);
	assert.equal(redemptions.length, 1);
	const grants = state.grants.filter(item => item.program === "keating_welcome" && item.productScope === "keating");
	assert.equal(grants.length, 1, "Expected one issued Keating starter grant. Check starter-budget initialization on the isolated stack.");
	assert.equal(grants[0]?.amountMicros, starterCreditMicros);
	assert.ok(grants[0]?.did && grants[0].did === redemptions[0]?.did, "Credit must belong to the invitee who redeemed the code.");
	assert.equal(state.heldGrants.length, 0);
	assert.equal(state.starterCreditBudget, starterCreditMicros);
	return { invite: { id: invites[0]?.inviteId, uses: invites[0]?.uses }, redemptions,
		grants: grants.map(({ program, productScope, amountMicros, did }) => ({ program, productScope, amountMicros, did })),
		heldGrants: state.heldGrants, starterCreditBudget: state.starterCreditBudget };
}

interface Authorization {
	callback: URL;
	challenge: string;
	scope: string;
}
function checkAuthorization(url: URL): Authorization {
	const params = url.searchParams;
	assert.equal(params.get("invite"), invite);
	assert.equal(params.get("app"), "keating");
	assert.equal(params.get("code_challenge_method"), "S256");
	assert.equal(params.get("client_id"), app);
	const callback = new URL(params.get("redirect_uri")!);
	assert.equal(callback.origin, app);
	const state = params.get("state");
	const challenge = params.get("code_challenge");
	assert.ok(state && challenge);
	callback.searchParams.set("state", state);
	const scope = params.get("scope") ?? "";
	for (const grant of INVITE_LESSON_SCOPES) assert.ok(scope.split(" ").includes(grant), `Missing ${grant} from authorization`);
	const resume = new URL(params.get("return_to")!);
	assert.equal(resume.origin, app);
	assert.equal(resume.pathname, "/notorganic/callback");
	assert.equal(resume.searchParams.get("returnTo"), returnTo);
	return { callback, challenge, scope };
}

const codes = new Map<string, Authorization>();
const tutorModels: string[] = [];
const reviewQuestions: string[][] = [];
let confirmed = false;
let redemptions = 0;
let exchanges = 0;
let delegateRequests = 0;
let tutorReceivedDelegation = false;
let tokenScope: unknown;
let emailReturn: URL | undefined;

function json(route: Route, payload: unknown, status = 200) {
	return route.fulfill({ json: payload, status, headers: { "access-control-allow-origin": app } });
}

function redirect(route: Route, location: URL) {
	return route.fulfill({ status: 302, headers: { location: location.href } });
}

function replyEvents(text: string) {
	const item = { id: "fixture-reply", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
	const events = [
		{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "fixture-response", status: "completed", output: [item], usage: { input_tokens: 10, output_tokens: 25, total_tokens: 35 } } },
	];
	return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function delegateEvents() {
	const args = JSON.stringify({ subagent: "lesson-critic", task: delegateTask });
	const item = { id: "fc_fraction_check", type: "function_call", status: "completed", call_id: delegateCallId, name: delegateName, arguments: args };
	const events = [
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", arguments: "" } },
		{ type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: args },
		{ type: "response.function_call_arguments.done", item_id: item.id, output_index: 0, arguments: args },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "fixture-delegation", status: "completed", output: [item], usage: { input_tokens: 10, output_tokens: 25, total_tokens: 35 } } },
	];
	return events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

async function provider(route: Route, url: URL) {
	const request = route.request();
	if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
		"access-control-allow-origin": app,
		"access-control-allow-methods": "GET, POST, OPTIONS",
		"access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "",
	} });
	if (url.pathname === "/authorize") {
		const grant = checkAuthorization(url);
		const { callback } = grant;
		if (!confirmed) {
			assert.equal(url.searchParams.get("prompt"), "create");
			emailReturn = new URL(url.searchParams.get("return_to")!);
			callback.searchParams.set("error", "email_not_verified");
			callback.searchParams.set("support_id", "sup_fixture");
		} else {
			assert.equal(url.searchParams.has("prompt"), false);
			const code = `fixture-code-${callback.searchParams.get("state")}`;
			codes.set(code, grant);
			callback.searchParams.set("code", code);
		}
		return redirect(route, callback);
	}
	if (url.pathname === "/confirm") {
		if (!confirmed) redemptions++;
		confirmed = true;
		assert.ok(emailReturn);
		const resume = new URL(emailReturn);
		resume.searchParams.set("invite", invite);
		resume.searchParams.set("confirmed", "1");
		return redirect(route, resume);
	}
	if (url.pathname === "/v1/public/token") {
		const body = request.postDataJSON();
		const grant = codes.get(body.code);
		assert.ok(grant && confirmed);
		assert.equal(body.redirect_uri, app + grant.callback.pathname);
		assert.equal(coder(body.code_verifier), grant.challenge);
		assert.equal(body.dpop_jwk.kty, "EC");
		assert.equal(body.dpop_jwk.crv, "P-256");
		codes.delete(body.code);
		exchanges++;
		tokenScope = fixtureGrants.filter(scope => grant.scope.split(" ").includes(scope)).join(" ");
		return json(route, { access_token: "fixture-access", token_type: "DPoP", expires_in: 300,
			scope: tokenScope, email_verified: true });
	}
	assert.equal(request.headers().authorization, "DPoP fixture-access");
	assert.ok(request.headers().dpop?.split(".").length === 3);
	if (url.pathname === "/v1/account") return json(route, { account });
	if (url.pathname === "/v1/wallet") return json(route, {
		balance_microusd: tutorErrorCode === "insufficient_funds" ? 0 : 500_000,
	});
	if (url.pathname === "/v1/models") return json(route, { data: [{ id: NOTORGANIC_DEFAULT_MODEL.id }] });
	if (url.pathname === "/v1/responses") {
		const { model, input, tools } = request.postDataJSON() as {
			model: string;
			input: { type?: string; call_id?: string; output?: unknown }[];
			tools?: { name?: string }[];
		};
		assert.equal(model, NOTORGANIC_DEFAULT_MODEL.id);
		const serialized = JSON.stringify(input);
		const isLesson = serialized.includes("compare one half and three eighths");
		if (isLesson && tutorError) return json(route, { error: {
			code: tutorErrorCode, message: "Private fixture provider detail", supportId: "fixture_support",
		} }, tutorError.status);
		let body = replyEvents(isLesson ? lesson : "Comparing fractions");
		if (fixtureDelegation) {
			const result = input.find(item => item.type === "function_call_output" && item.call_id === delegateCallId);
			if (isLesson && result) {
				assert.ok(JSON.stringify(result.output).includes(delegateResult));
				tutorReceivedDelegation = true;
			} else if (!isLesson && serialized.includes(delegateTask)) {
				assert.ok(!tools?.length, "The lesson critic does not get the parent tool list.");
				delegateRequests++;
				body = replyEvents(delegateResult);
			} else if (isLesson) {
				body = tools?.some(tool => tool.name === delegateName) ? delegateEvents() : replyEvents("");
			}
		}
		return route.fulfill({ body,
			headers: { "content-type": "text/event-stream", "access-control-allow-origin": app } });
	}
	if (url.pathname === "/v1/judgement") {
		const { questions } = request.postDataJSON() as { questions: Record<string, { type: string; criteria?: Record<string, string> }> };
		reviewQuestions.push(Object.keys(questions));
		const answers: Record<string, { type: "noul"; noul: number } |
			{ type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }> = {};
		for (const [key, question] of Object.entries(questions)) {
			if (question.type === "noul") answers[key] = { type: "noul", noul: fixtureDelegation && key === "draft_needed" ? 0.99 : 0.001 };
			if (question.type === "choice" && question.criteria) {
				const choice = Object.keys(question.criteria)[0];
				if (choice) answers[key] = { type: "choice", choice, probabilities: { [choice]: 0.99 }, confidence: 0.99 };
			}
		}
		return json(route, { model: "fixture-jev-v1", answers });
	}
	return json(route, { error: { code: "provider_unavailable", category: "provider_billing" } }, 503);
}

async function startPortalSignup(page: Page, sink: URL): Promise<URL> {
	await page.waitForURL(url => url.origin === authority && url.searchParams.has("request"));
	const continuation = new URL(page.url()).searchParams.get("request")!;
	const signup = await page.evaluate(async request => {
		const response = await fetch("/api/auth/signup", {
			method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ continuation: request }),
		});
		if (!response.ok) throw new Error(`Isolated portal signup returned HTTP ${response.status}`);
		return await response.json() as { redirectUrl: string };
	}, continuation);
	const callback = new URL(signup.redirectUrl, authority);
	assert.equal(callback.origin, authority);
	await page.goto(callback.href);
	await page.waitForURL(url => url.origin === authority && url.pathname === "/account/verify-email" && url.searchParams.has("flow"));
	for (let attempt = 0; attempt < 100; attempt++) {
		const response = await fetch(sink, { redirect: "error" });
		assert.ok(response.ok, `Mail sink returned HTTP ${response.status}`);
		const { url } = await response.json() as { url: string | null };
		if (url) {
			const confirmation = new URL(url);
			assert.equal(confirmation.origin, authority);
			assert.equal(confirmation.pathname, "/account/verify-email");
			assert.ok(confirmation.hash);
			return confirmation;
		}
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	throw new Error("The isolated mail sink did not receive a confirmation link");
}

const browser = await chromium.launch({ executablePath: process.env.KEATING_FIXTURE_CHROME });
try {
	const context = await browser.newContext({ serviceWorkers: "block" });
	const failures: unknown[] = [];
	const browserErrors: string[] = [];
	const blockedRequests = new Set<string>();
	let skippedSandboxSqlite = false;
	let portalSignupComplete = false;
	await context.addInitScript(() => {
		window.addEventListener("unhandledrejection", () => console.error("Unhandled page promise rejection"));
	});
	context.on("page", page => {
		page.on("pageerror", error => browserErrors.push(error.message));
		page.on("console", message => {
			if (message.type() !== "error") return;
			// The portal checks for an existing session during a new signup.
			const expectedSignedOutProbe = mailSink && !portalSignupComplete
				&& message.location().url === `${authority}/api/session`
				&& /^Failed to load resource: the server responded with a status of 401(?: \([^)]*\))?$/.test(message.text());
			const expectedTutorRejection = tutorError && message.location().url === `${gateway}/v1/responses`
				&& message.text().startsWith(`Failed to load resource: the server responded with a status of ${tutorError.status}`);
			if (!expectedSignedOutProbe && !expectedTutorRejection) {
				const location = URL.canParse(message.location().url) ? new URL(message.location().url) : undefined;
				browserErrors.push(location ? `${message.text()} (${location.origin}${location.pathname})` : message.text());
			}
		});
	});
	const authorizationRequests: Authorization[] = [];
	const gatewayRequests = { token: 0, judgement: 0 };
	await context.route("**/*", async route => {
		try {
			const url = new URL(route.request().url());
			const method = route.request().method();
			// The production shell references a public stylesheet. Keep the
			// browser offline without losing visibility into unexpected hosts.
			if (url.origin === "https://fonts.googleapis.com" && url.pathname === "/css2"
				&& method === "GET") return await route.fulfill({ body: "", contentType: "text/css" });
			// The first text lesson does not use the optional source sandbox's external database.
			if (url.href === sandboxSqliteWasm && method === "GET") {
				skippedSandboxSqlite = true;
				return await route.abort();
			}
			if (url.origin === authority && url.pathname === "/authorize" && method === "GET") {
				assert.equal(url.searchParams.get("prompt"), authorizationRequests.length === 0 ? "create" : null);
				authorizationRequests.push(checkAuthorization(url));
			}
			if (url.origin === authority || url.origin === gateway) {
				if (url.origin === gateway && method === "POST") {
					if (url.pathname === "/v1/public/token") {
						gatewayRequests.token++;
						if (mailSink) {
							// Read the actual exchange before the browser navigates away.
							const response = await route.fetch({ maxRedirects: 0 });
							if (response.ok()) {
								const token = await response.json();
								assert.equal(token.email_verified, true);
								tokenScope = token.scope;
							}
							return await route.fulfill({ response });
						}
					}
					if (url.pathname === "/v1/judgement") gatewayRequests.judgement++;
					if (url.pathname === "/v1/responses") {
						const { model, input } = route.request().postDataJSON();
						assert.equal(model, NOTORGANIC_DEFAULT_MODEL.id);
						if (JSON.stringify(input).includes("compare one half and three eighths")) tutorModels.push(model);
					}
				}
				return mailSink ? await route.continue() : await provider(route, url);
			}
			if (url.origin === app) {
				// Course workspace cookie traffic is outside the tutor exercise.
				if (url.pathname === "/api/courses/account-session") {
					if (method === "DELETE") return await route.fulfill({ status: 204 });
					if (method === "POST") return await json(route, { account, expiresAt: Date.now() + 300_000 });
				}
				if (method === "GET" && url.pathname === "/api/courses/session") return await json(route, { account });
				if (method === "GET" && ["/api/agent-runtime/config", "/api/observability/v1/arize/config"].includes(url.pathname)) return await route.continue();
				if ((method === "GET" || method === "HEAD") && !url.pathname.startsWith("/api/")
					&& !url.pathname.startsWith("/ingest")) return await route.continue();
			}
			blockedRequests.add(`${method} ${url.origin}${url.pathname}`);
			await route.abort();
		} catch (error) {
			failures.push(error);
			await route.abort();
		}
	});
	const start = new URL("/notorganic/callback", app);
	start.searchParams.set("invite", invite);
	start.searchParams.set("returnTo", returnTo);
	const originalTab = await context.newPage();
	const started = performance.now();
	const entry = originalTab.waitForResponse(response => response.url() === app + entryPath && response.ok());
	await originalTab.goto(start.href);
	const servedEntrySha256 = createHash("sha256").update(await (await entry).body()).digest("hex");
	assert.equal(servedEntrySha256, entryHash, "Chromium did not receive the local production entry module.");
	// A namespace with only loopback makes Chromium report offline, which sends the app down its offline paths.
	const browserOnline = await originalTab.evaluate(() => navigator.onLine);
	console.log(JSON.stringify({ browserOnline }));
	assert.equal(browserOnline, true, "Chromium started offline; give the network namespace a dummy interface.");
	await originalTab.getByRole("button", { name: "Continue with Not Organic" }).click();
	let confirmation = new URL("/confirm", authority);
	if (mailSink) {
		confirmation = await startPortalSignup(originalTab, mailSink);
		portalSignupComplete = true;
	}
	else {
		await originalTab.getByRole("heading", { name: "Confirm your email to get started." }).waitFor();
		await originalTab.getByRole("button", { name: "Open Not Organic email recovery" }).waitFor();
	}
	const confirmedTab = await context.newPage();
	// The entry takes the callback's one-time values off the address before analytics and the
	// router start, so wait for the navigation request rather than for the address to show them.
	const confirmedLanding = confirmedTab.waitForRequest(request => request.isNavigationRequest()
		&& request.frame() === confirmedTab.mainFrame() && isConfirmedCallback(new URL(request.url())));
	await confirmedTab.goto(confirmation.href);
	if (mailSink) await confirmedTab.getByRole("button", { name: "Confirm email and continue", exact: true }).click();
	await confirmedLanding;
	const continueToKeating = confirmedTab.getByRole("button", { name: "Continue to Keating", exact: true });
	await continueToKeating.waitFor();
	const landedAddress = new URL(confirmedTab.url());
	assert.equal(landedAddress.pathname, "/notorganic/callback");
	assert.equal(landedAddress.search + landedAddress.hash, "", "The callback kept its one-time values in the address.");
	await continueToKeating.click();
	if (mailSink) {
		const consent = confirmedTab.locator('form[action="/authorize"] button[name="decision"][value="approve"]');
		const chat = confirmedTab.waitForURL(app + returnTo);
		await Promise.race([chat, consent.waitFor()]);
		if (await consent.isVisible()) await consent.click();
	}
	await confirmedTab.waitForURL(app + returnTo);
	// KQ-017, the page's wiring: the callback page spent the destination and the one-time values
	// before it left, so the tab's receipt no longer holds the destination once the learner has arrived.
	const arrived = await confirmedTab.evaluate(() => ({
		receipt: sessionStorage.getItem("keating.notorganic.authorization-completed"),
		signInReturn: sessionStorage.getItem("keating.notorganic.sign-in-return.v1"),
	}));
	assert.ok(arrived.receipt, "The tab kept no sign-in receipt after the callback.");
	const arrivedReceipt = JSON.parse(arrived.receipt) as Record<string, unknown>;
	console.log(JSON.stringify({ receiptKeysAfterArrival: Object.keys(arrivedReceipt).sort() }));
	assert.equal(arrivedReceipt.returnTo, undefined, "The tab's sign-in receipt still holds the destination after the callback page left.");
	assert.equal(arrived.signInReturn, null, "The callback's one-time values outlived the callback page.");
	if (returnTo === "/labs/systems") {
		await confirmedTab.getByRole("heading", { name: "Systems lab" }).waitFor();
		await confirmedTab.getByRole("link", { name: "Back to chat" }).click();
	}
	assert.ok(typeof tokenScope === "string", "The token exchange returned no scope.");
	const grantedScopes = new Set(tokenScope.split(/\s+/));
	for (const scope of INVITE_LESSON_SCOPES) assert.ok(grantedScopes.has(scope), `Missing first-lesson grant: ${scope}`);
	assert.equal(authorizationRequests.length, 2);
	assert.notEqual(authorizationRequests[0]?.challenge, authorizationRequests[1]?.challenge);
	assert.notEqual(authorizationRequests[0]?.callback.search, authorizationRequests[1]?.callback.search);
	const skip = confirmedTab.getByRole("button", { name: "Go straight to chat" });
	const composer = confirmedTab.getByPlaceholder("Message Keating");
	await skip.or(composer).first().waitFor();
	if (await skip.isVisible()) await skip.click();
	await composer.waitFor();
	assert.equal(await confirmedTab.getByRole("button", { name: /Change model/ }).count(), 0);
	assert.equal(await confirmedTab.evaluate(() => localStorage.getItem("keating_ui_settings")), null);
	const prompt = "Teach me to compare one half and three eighths, then give me a practice question.";
	if (tutorError) {
		await composer.fill(prompt);
		await confirmedTab.getByRole("button", { name: "Send message", exact: true }).click();
		const recovery = confirmedTab.locator("[data-chat-recovery]");
		await recovery.getByText(tutorError.copy, { exact: false }).waitFor({ timeout: 60_000 });
		await confirmedTab.getByRole("button", { name: "Stop generating" }).waitFor({ state: "hidden" });
		assert.equal(await confirmedTab.getByText(prompt, { exact: true }).count(), 1);
		assert.equal(await recovery.getByText(/Private fixture provider detail/).count(), 0);
		assert.equal(await recovery.getByRole("button", { name: /Choose .*model/ }).count(), 0);
		if (tutorErrorCode === "insufficient_funds") {
			assert.equal(await recovery.getByRole("button", { name: "Retry response" }).count(), 1);
		}
		assert.ok(tutorModels.length > 0);
		assert.deepEqual(failures, []);
		assert.deepEqual([...blockedRequests], []);
		assert.deepEqual(browserErrors, []);
		console.log(JSON.stringify({ buildSha, servedEntrySha256, tutorErrorCode, tutorRequests: tutorModels.length, verifiedLessonScopes: INVITE_LESSON_SCOPES }));
	} else {
		const bubbles = confirmedTab.locator('.keating-bubble[data-quote-source-label="Keating\'s reply"]');
		const initialReplies = await bubbles.count();
		const judgement = confirmedTab.waitForResponse(response => response.url() === gateway + "/v1/judgement" && response.ok(), { timeout: 60_000 });
		await composer.fill(prompt);
		await confirmedTab.getByRole("button", { name: "Send message", exact: true }).click();
		const reply = confirmedTab.getByText(lesson, { exact: true });
		await Promise.all([judgement, reply.waitFor({ timeout: 60_000 })]);
		await confirmedTab.getByRole("button", { name: "Stop generating" }).waitFor({ state: "hidden" });
		assert.equal(await reply.count(), 1);
		assert.equal(await bubbles.count(), initialReplies + 1);
		assert.equal(tutorModels.length > 0, true);
		assert.equal(gatewayRequests.judgement > 0, true);
		assert.equal(gatewayRequests.token, 1);
		if (fixtureDelegation) {
			assert.equal(delegateRequests, 1, "One fresh-context delegate must run with the same default tutor.");
			assert.equal(tutorReceivedDelegation, true, "The tutor must consume the actual returned tool result.");
		}
		const firstLessonMs = Math.round(performance.now() - started);
		let isolatedStarterGrantMicros: number | undefined;
		const beforeReplay = mailSink && await assertIsolatedStarterGrant(mailSink);
		const duplicateLinkTab = await context.newPage();
		if (mailSink) {
			const replayed = duplicateLinkTab.waitForResponse(response => response.url() === `${authority}/api/account/verification/confirm`
				&& response.request().method() === "POST" && response.ok());
			const returned = duplicateLinkTab.waitForURL(isConfirmedCallback);
			await duplicateLinkTab.goto(confirmation.href);
			const confirm = duplicateLinkTab.getByRole("button", { name: "Confirm email and continue", exact: true });
			await Promise.race([returned, confirm.waitFor()]);
			if (await confirm.isVisible()) await confirm.click();
			await Promise.all([replayed, returned]);
			const afterReplay = await assertIsolatedStarterGrant(mailSink);
			assert.deepEqual(afterReplay, beforeReplay, "Confirmation replay must preserve the issued starter grant and invite redemption.");
			isolatedStarterGrantMicros = afterReplay.grants[0]?.amountMicros;
		} else {
			await duplicateLinkTab.goto(confirmation.href);
			assert.equal(reviewQuestions.length > 0, true);
			assert.equal(exchanges, 1);
			assert.equal(redemptions, 1);
		}
		assert.deepEqual(failures, []);
		assert.deepEqual([...blockedRequests], []);
		assert.deepEqual(browserErrors, []);
		console.log(JSON.stringify({ buildSha, servedEntrySha256, returnTo, mode: mailSink ? "isolated-stack" : "browser-fixture", model: tutorModels[0],
			tutorRequests: tutorModels.length, judgementRequests: gatewayRequests.judgement, exchanges: gatewayRequests.token,
			verifiedLessonScopes: INVITE_LESSON_SCOPES, fixtureRedemptions: mailSink ? undefined : redemptions,
			isolatedStarterGrantMicros, delegateRequests: fixtureDelegation ? delegateRequests : undefined,
			skippedSandboxSqlite, visibleLessonReplies: await reply.count(), firstLessonMs }));
	}
} finally {
	await browser.close();
}
