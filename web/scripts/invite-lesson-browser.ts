/** Runs against the built app with all provider traffic intercepted locally. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, type Route } from "../../spikes/flue-host/node_modules/playwright-core/index.js";
import { NOTORGANIC_DEFAULT_MODEL } from "../src/notorganic-provider";

const app = "http://127.0.0.1:45861";
const authority = "http://127.0.0.1:45862";
const invite = "fixture-fractions";
const returnTo = "/chat?fixture=invite";
const account = { id: "fixture-learner", did: "did:plc:fixture", emailVerificationStatus: "confirmed", emailConfirmed: true };
const lesson = "Half is four eighths, so it is greater than three eighths. To compare, rewrite both fractions with the same denominator. Practice: which is greater, one half or five eighths?";
const coder = (value: string) => createHash("sha256").update(value).digest("base64url");

interface Authorization {
	callback: URL;
	challenge: string;
	scope: string;
}
const codes = new Map<string, Authorization>();
const tutorModels: string[] = [];
const reviewQuestions: string[][] = [];
let confirmed = false;
let redemptions = 0;
let exchanges = 0;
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

async function provider(route: Route, url: URL) {
	const request = route.request();
	if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
		"access-control-allow-origin": app,
		"access-control-allow-methods": "GET, POST, OPTIONS",
		"access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "",
	} });
	if (url.pathname === "/authorize") {
		const params = url.searchParams;
		assert.equal(params.get("invite"), invite);
		assert.equal(params.get("app"), "keating");
		assert.equal(params.get("code_challenge_method"), "S256");
		assert.equal(params.get("client_id"), app);
		const callback = new URL(params.get("redirect_uri")!);
		assert.equal(callback.origin, app);
		const state = params.get("state")!;
		assert.ok(state);
		callback.searchParams.set("state", state);
		if (!confirmed) {
			emailReturn = new URL(params.get("return_to")!);
			assert.equal(emailReturn.origin, app);
			assert.equal(emailReturn.pathname, "/notorganic/callback");
			assert.equal(emailReturn.searchParams.get("returnTo"), returnTo);
			callback.searchParams.set("error", "email_not_verified");
			callback.searchParams.set("error_description", "Confirm your email to get started.");
			callback.searchParams.set("recovery_url", `${authority}/recovery`);
		} else {
			const code = `fixture-code-${state}`;
			codes.set(code, { callback, challenge: params.get("code_challenge")!, scope: params.get("scope")! });
			callback.searchParams.set("code", code);
		}
		return redirect(route, callback);
	}
	if (url.pathname === "/recovery") return route.fulfill({ body: "Resend or update the address for this invite.", contentType: "text/plain" });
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
		return json(route, { access_token: "fixture-access", token_type: "DPoP", expires_in: 300, scope: grant.scope,
			emailVerificationStatus: "confirmed", emailConfirmed: true });
	}
	assert.equal(request.headers().authorization, "DPoP fixture-access");
	assert.ok(request.headers().dpop?.split(".").length === 3);
	if (url.pathname === "/v1/account") return json(route, { account });
	if (url.pathname === "/v1/wallet") return json(route, { balance_microusd: 500_000 });
	if (url.pathname === "/v1/models") return json(route, { data: [{ id: NOTORGANIC_DEFAULT_MODEL.id }] });
	if (url.pathname === "/v1/responses") {
		const { model, input } = request.postDataJSON();
		assert.equal(model, NOTORGANIC_DEFAULT_MODEL.id);
		const isLesson = JSON.stringify(input).includes("compare one half and three eighths");
		if (isLesson) tutorModels.push(model);
		return route.fulfill({ body: replyEvents(isLesson ? lesson : "Comparing fractions"),
			headers: { "content-type": "text/event-stream", "access-control-allow-origin": app } });
	}
	if (url.pathname === "/v1/judgement") {
		const { questions } = request.postDataJSON() as { questions: Record<string, { type: string; criteria?: Record<string, string> }> };
		reviewQuestions.push(Object.keys(questions));
		const answers: Record<string, { type: "noul"; noul: number } |
			{ type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }> = {};
		for (const [key, question] of Object.entries(questions)) {
			if (question.type === "noul") answers[key] = { type: "noul", noul: 0.001 };
			if (question.type === "choice" && question.criteria) {
				const choice = Object.keys(question.criteria)[0];
				if (choice) answers[key] = { type: "choice", choice, probabilities: { [choice]: 0.99 }, confidence: 0.99 };
			}
		}
		return json(route, { model: "fixture-jev-v1", answers });
	}
	return json(route, { error: { code: "provider_unavailable", category: "provider_billing" } }, 503);
}

const browser = await chromium.launch({ executablePath: process.env.KEATING_FIXTURE_CHROME });
try {
	const context = await browser.newContext({ serviceWorkers: "block" });
	const failures: unknown[] = [];
	await context.route("**/*", async route => {
		try {
			const url = new URL(route.request().url());
			if (url.origin === authority) return await provider(route, url);
			if (url.origin === app && route.request().method() === "GET"
				&& !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/ingest")) return await route.continue();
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
	await originalTab.goto(start.href);
	await originalTab.getByRole("button", { name: "Continue with Not Organic" }).click();
	await originalTab.getByRole("heading", { name: "Confirm your email to get started." }).waitFor();
	assert.equal(await originalTab.getByRole("link", { name: "Open email recovery" }).getAttribute("href"), authority + "/recovery");
	const confirmedTab = await context.newPage();
	await confirmedTab.goto(authority + "/confirm");
	await confirmedTab.getByRole("button", { name: "Continue to Keating" }).click();
	await confirmedTab.waitForURL(app + returnTo);
	const skip = confirmedTab.getByRole("button", { name: "Go straight to chat" });
	const composer = confirmedTab.getByPlaceholder("Message Keating");
	await skip.or(composer).first().waitFor();
	if (await skip.isVisible()) await skip.click();
	await composer.waitFor();
	assert.equal(await confirmedTab.getByRole("button", { name: /Change model/ }).count(), 0);
	assert.equal(await confirmedTab.evaluate(() => localStorage.getItem("keating_ui_settings")), null);
	const bubbles = confirmedTab.locator('.keating-bubble[data-quote-source-label="Keating\'s reply"]');
	const initialReplies = await bubbles.count();
	const judgement = confirmedTab.waitForResponse(response => response.url() === authority + "/v1/judgement" && response.ok(), { timeout: 60_000 });
	await composer.fill("Teach me to compare one half and three eighths, then give me a practice question.");
	await confirmedTab.getByRole("button", { name: "Send message", exact: true }).click();
	const reply = confirmedTab.getByText(lesson, { exact: true });
	await Promise.all([judgement, reply.waitFor({ timeout: 60_000 })]);
	await confirmedTab.getByRole("button", { name: "Stop generating" }).waitFor({ state: "hidden" });
	assert.equal(await reply.count(), 1);
	assert.equal(await bubbles.count(), initialReplies + 1);
	assert.equal(tutorModels.length > 0, true);
	assert.equal(reviewQuestions.length > 0, true);
	assert.equal(exchanges, 1);
	const firstLessonMs = Math.round(performance.now() - started);
	const duplicateLinkTab = await context.newPage();
	await duplicateLinkTab.goto(authority + "/confirm");
	assert.equal(redemptions, 1);
	assert.deepEqual(failures, []);
	console.log(JSON.stringify({ model: tutorModels[0], tutorRequests: tutorModels.length, judgementRequests: reviewQuestions.length,
		exchanges, fixtureRedemptions: redemptions, visibleLessonReplies: await reply.count(), firstLessonMs }));
} finally {
	await browser.close();
}
