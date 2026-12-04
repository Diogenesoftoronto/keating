/**
 * Synthetic NotOrganic authority and gateway for the Keating browser suite.
 *
 * Ported from K's fixture (handoff/keating-launch: web/scripts/invite-lesson-browser.ts): the same
 * /authorize, /confirm, /recovery, /v1/public/token, /v1/account, /v1/wallet, /v1/models,
 * /v1/responses and /v1/judgement behaviour, run as a real loopback HTTP server so replies can stream
 * slowly, stop part-way, end in an error or hang (route.fulfill cannot stream).
 *
 * Every request is recorded. Nothing here talks to any network host; no email, key or prompt text is
 * written anywhere but the in-memory request log of the running test.
 */
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

export const DEFAULT_LESSON =
	"Half is four eighths, so it is greater than three eighths. To compare, rewrite both fractions with the same denominator. Practice: which is greater, one half or five eighths?";
export const DEFAULT_MODEL_ID = "gpt-6-luna";

export interface ToolCallScript { name: string; arguments: Record<string, unknown> | string; callId?: string }

/** One scripted model response. */
export interface ModelReply {
	text?: string;
	toolCalls?: ToolCallScript[];
	/** Split text into this many deltas (default 1). */
	chunks?: number;
	/** Delay before the first byte and between deltas. */
	firstByteDelayMs?: number;
	chunkDelayMs?: number;
	/**
	 * complete: normal end. drop: close the socket after `cutAt` characters with no completion event.
	 * error-event: send a response.failed / error event after `cutAt` characters. hang: send `cutAt`
	 * characters then never finish (until the client aborts).
	 */
	end?: "complete" | "drop" | "error-event" | "hang";
	cutAt?: number;
	/** Reply with this HTTP status and JSON body instead of a stream. */
	status?: number;
	errorBody?: unknown;
	/** Reasoning summary text streamed before the answer (Responses API reasoning item). */
	reasoning?: string;
	/** End as `response.incomplete` with reason max_output_tokens after the text (length limit). */
	incomplete?: boolean;
	/** Send these SSE events verbatim (each needs a `type`) instead of anything generated. */
	rawEvents?: Array<Record<string, unknown>>;
}

export interface ModelCall {
	path: string;
	model: string;
	/** Text of the last learner (user) message in the request. */
	lastUserText: string;
	/** Instructions / system text. */
	instructions: string;
	/** Whole request body as JSON text, for matching. */
	raw: string;
	tools: string[];
	at: number;
	aborted?: boolean;
}

export type ModelMatcher = RegExp | ((call: ModelCall) => boolean);
interface ModelRule { match: ModelMatcher; reply: ModelReply | ((call: ModelCall) => ModelReply); times: number }

/**
 * One /v1/judgement request: its question keys, the whole request body as sent, and `state` decoded
 * (the public-account route serialises nested state as a JSON string).
 */
export interface JudgementCall { questions: string[]; body: Record<string, unknown>; state: Record<string, unknown> | undefined; at: number }
/** A per-question answer override; return undefined to fall back to the default answer. */
export type JudgementOverride = (key: string, question: { type: string; criteria?: Record<string, string> | string[] }, state: Record<string, unknown> | undefined) => unknown;

function decodeState(state: unknown): Record<string, unknown> | undefined {
	if (typeof state === "string") { try { const parsed = JSON.parse(state); return parsed && typeof parsed === "object" ? parsed : undefined; } catch { return undefined; } }
	return state && typeof state === "object" ? state as Record<string, unknown> : undefined;
}
export interface SearchCall { query: string; at: number }

export interface AuthorityOptions {
	/** Email already confirmed (default true). When false, /authorize returns email_not_verified until /confirm. */
	emailConfirmed?: boolean;
	invite?: string;
	/** Answer for every judgement question (default: pass). */
	judgement?: "pass" | "fail" | "error" | "hang";
	search?: "ok" | "unsupported" | "insufficient_funds" | "error";
	walletMicros?: number;
	models?: string[];
	/** Answer /authorize with this OAuth error code (contract v2 §2.3: 303 to the callback with state, error, error_description, support_id). */
	authorizeError?: string;
	/** Answer /authorize with a JSON error body instead of a redirect (contract v2 §2.5: invitation_unavailable is 503 JSON at consent). */
	authorizeJsonError?: { status: number; code: string };
	/** Answer the token exchange with this structured error (contract v2 §2.3 token hop). */
	tokenError?: { status: number; code: string; category?: string };
	/**
	 * Issue a short-lived access token plus a refresh token, and answer refresh grants
	 * (POST /v1/public/device/token {grant_type: "refresh_token"}). `omitVerified` answers a successful
	 * refresh without the top-level email_verified proof (contract v2 §2.2.4 / §2.8 negative case).
	 */
	refresh?: { accessTtlSeconds: number; omitVerified?: boolean };
	/** Also answer Jev "score" questions (highest level on pass, lowest on fail). Off by default so existing specs keep their behaviour. */
	judgementScores?: boolean;
	/** Answer chosen judgement questions differently (e.g. Recess soundness); others keep the default answer. */
	judgementOverride?: JudgementOverride;
	/**
	 * Grant what /authorize asks for minus these scopes (the learner refused them at consent).
	 * Judgement and search calls then answer 403 insufficient_scope when their scope was refused.
	 */
	refuseScopes?: string[];
}

export interface RecordedRequest { method: string; path: string; status: number; at: number }

function sse(events: unknown[]): string {
	return events.map(event => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function textOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(textOf).join("\n");
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (typeof record.text === "string") return record.text;
		if ("content" in record) return textOf(record.content);
	}
	return "";
}

function describeCall(path: string, body: Record<string, unknown>): ModelCall {
	const input = (body.input ?? body.messages ?? []) as Array<Record<string, unknown>>;
	const items = Array.isArray(input) ? input : [{ role: "user", content: input }];
	const users = items.filter(item => item.role === "user");
	const system = items.filter(item => item.role === "system" || item.role === "developer");
	const tools = Array.isArray(body.tools) ? (body.tools as Array<Record<string, unknown>>).map(tool =>
		String(tool.name ?? (tool.function as Record<string, unknown> | undefined)?.name ?? tool.type ?? "")) : [];
	return {
		path,
		model: String(body.model ?? ""),
		lastUserText: users.length ? textOf(users[users.length - 1]) : "",
		instructions: [textOf(body.instructions), ...system.map(textOf)].filter(Boolean).join("\n"),
		raw: JSON.stringify(body),
		tools,
		at: Date.now(),
	};
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class FixtureAuthority {
	readonly modelCalls: ModelCall[] = [];
	readonly judgementCalls: JudgementCall[] = [];
	readonly searchCalls: SearchCall[] = [];
	readonly requests: RecordedRequest[] = [];
	readonly failures: string[] = [];
	exchanges = 0;
	redemptions = 0;
	confirmed = true;
	options: Required<Omit<AuthorityOptions, "invite" | "authorizeError" | "authorizeJsonError" | "tokenError" | "refresh" | "judgementScores" | "refuseScopes" | "judgementOverride">> & Pick<AuthorityOptions, "invite" | "authorizeError" | "authorizeJsonError" | "tokenError" | "refresh" | "judgementScores" | "refuseScopes" | "judgementOverride">;
	/** Every refresh grant answered, in order: whether the response carried email_verified: true. */
	readonly refreshes: Array<{ path: string; verified: boolean; status: number; at: number }> = [];
	/** Query parameters of every /authorize request, in order. */
	readonly authorizations: URLSearchParams[] = [];
	/** The app origin the browser is using; set by the test fixture. */
	appOrigin = "http://127.0.0.1:45861";
	/** The authority origin baked into the bundle (what the browser thinks it is talking to). */
	publicOrigin = "http://127.0.0.1:45862";
	private rules: ModelRule[] = [];
	private codes = new Map<string, { callback: URL; challenge: string; scope: string }>();
	private refreshTokens = new Map<string, string>();
	private emailReturn?: URL;
	fallbackReply: (call: ModelCall) => ModelReply = call => ({ text: call.lastUserText ? DEFAULT_LESSON : "Comparing fractions" });

	constructor(options: AuthorityOptions = {}) {
		this.options = { emailConfirmed: true, judgement: "pass", search: "ok", walletMicros: 500_000, models: [DEFAULT_MODEL_ID], ...options };
		this.confirmed = this.options.emailConfirmed;
	}

	reset(options: AuthorityOptions = {}) {
		this.modelCalls.length = 0;
		this.judgementCalls.length = 0;
		this.searchCalls.length = 0;
		this.requests.length = 0;
		this.failures.length = 0;
		this.authorizations.length = 0;
		this.exchanges = 0;
		this.redemptions = 0;
		this.rules = [];
		this.codes.clear();
		this.refreshTokens.clear();
		this.refreshes.length = 0;
		this.emailReturn = undefined;
		this.fallbackReply = call => ({ text: call.lastUserText ? DEFAULT_LESSON : "Comparing fractions" });
		this.options = { emailConfirmed: true, judgement: "pass", search: "ok", walletMicros: 500_000, models: [DEFAULT_MODEL_ID], ...options };
		this.confirmed = this.options.emailConfirmed;
	}

	/** Script the model: the first matching rule with remaining uses answers the call. */
	onModel(match: ModelMatcher, reply: ModelReply | ((call: ModelCall) => ModelReply), times = Infinity) {
		this.rules.push({ match, reply, times });
		return this;
	}

	/** Model calls that carry the learner's message (tutor drafts, openings, follow-ups). */
	callsFor(text: string | RegExp) {
		return this.modelCalls.filter(call => typeof text === "string" ? call.raw.includes(text) : text.test(call.raw));
	}

	private pickReply(call: ModelCall): ModelReply {
		for (const rule of this.rules) {
			if (rule.times <= 0) continue;
			const hit = rule.match instanceof RegExp ? rule.match.test(call.raw) : rule.match(call);
			if (!hit) continue;
			rule.times--;
			return typeof rule.reply === "function" ? rule.reply(call) : rule.reply;
		}
		return this.fallbackReply(call);
	}

	cors(request: http.IncomingMessage): Record<string, string> {
		return {
			"access-control-allow-origin": String(request.headers.origin ?? this.appOrigin),
			"access-control-allow-credentials": "true",
			"access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
			"access-control-allow-headers": String(request.headers["access-control-request-headers"] ?? "authorization, content-type, dpop"),
			"access-control-expose-headers": "x-notorganic-support-id, dpop-nonce",
			vary: "origin",
		};
	}

	async handle(request: http.IncomingMessage, response: http.ServerResponse) {
		const url = new URL(request.url ?? "/", this.publicOrigin);
		const cors = this.cors(request);
		const json = (payload: unknown, status = 200) => {
			this.requests.push({ method: request.method ?? "GET", path: url.pathname, status, at: Date.now() });
			response.writeHead(status, { "content-type": "application/json", "x-notorganic-support-id": `sup_fixture_${randomUUID().slice(0, 8)}`, ...cors });
			response.end(JSON.stringify(payload));
		};
		const redirect = (location: URL) => {
			this.requests.push({ method: "GET", path: url.pathname, status: 302, at: Date.now() });
			response.writeHead(302, { location: location.href });
			response.end();
		};
		if (request.method === "OPTIONS") {
			response.writeHead(204, cors);
			return response.end();
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const bodyText = Buffer.concat(chunks).toString("utf8");
		let body: Record<string, unknown> = {};
		if (bodyText) try { body = JSON.parse(bodyText); } catch { body = Object.fromEntries(new URLSearchParams(bodyText)); }

		if (url.pathname === "/authorize") {
			const params = url.searchParams;
			this.authorizations.push(new URLSearchParams(params));
			const callback = new URL(params.get("redirect_uri") ?? `${this.appOrigin}/notorganic/callback`);
			const state = params.get("state") ?? "";
			callback.searchParams.set("state", state);
			if (this.options.invite && params.get("invite") !== this.options.invite) this.failures.push(`authorize: invite ${params.get("invite") ? "mismatch" : "missing"}`);
			if (params.get("code_challenge_method") !== "S256") this.failures.push("authorize: PKCE method is not S256");
			const supportId = `sup_fixture_${randomUUID().slice(0, 8)}`;
			if (this.options.authorizeJsonError) {
				const { status, code } = this.options.authorizeJsonError;
				return json({ error: { code, category: "invite", message: `fixture ${code}`, supportId, app: "keating" }, code, message: `fixture ${code}` }, status);
			}
			if (this.options.authorizeError) {
				callback.searchParams.set("error", this.options.authorizeError);
				callback.searchParams.set("error_description", `fixture ${this.options.authorizeError}`);
				callback.searchParams.set("support_id", supportId);
			} else if (!this.confirmed) {
				const returnTo = params.get("return_to") ?? params.get("returnTo");
				if (returnTo) this.emailReturn = new URL(returnTo);
				callback.searchParams.set("error", "email_not_verified");
				callback.searchParams.set("error_description", "Confirm your email to get started.");
				callback.searchParams.set("support_id", supportId);
			} else {
				const code = `fixture-code-${randomUUID()}`;
				const asked = (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
				const granted = asked.filter(scope => !this.refused(scope));
				this.codes.set(code, { callback, challenge: params.get("code_challenge") ?? "", scope: granted.join(" ") });
				callback.searchParams.set("code", code);
			}
			return redirect(callback);
		}
		if (url.pathname === "/recovery") {
			response.writeHead(200, { "content-type": "text/plain" });
			return response.end("Resend or update the address for this invite.");
		}
		if (url.pathname === "/confirm") {
			if (!this.confirmed) this.redemptions++;
			this.confirmed = true;
			const resume = new URL(this.emailReturn ?? `${this.appOrigin}/notorganic/callback`);
			if (this.options.invite) resume.searchParams.set("invite", this.options.invite);
			resume.searchParams.set("confirmed", "1");
			return redirect(resume);
		}
		if (url.pathname === "/v1/public/token" || url.pathname === "/v1/public/device/token") {
			if (body.grant_type === "refresh_token") {
				const scope = this.refreshTokens.get(String(body.refresh_token));
				if (!scope || !this.options.refresh) {
					this.refreshes.push({ path: url.pathname, verified: false, status: 400, at: Date.now() });
					return json({ error: { code: "invalid_grant", category: "auth", message: "invalid_grant" }, code: "invalid_grant", message: "invalid_grant" }, 400);
				}
				const verified = !this.options.refresh.omitVerified;
				this.refreshes.push({ path: url.pathname, verified, status: 200, at: Date.now() });
				return json({ access_token: `fixture-access-${randomUUID()}`, token_type: "DPoP", expires_in: this.options.refresh.accessTtlSeconds, scope,
					...(verified ? { email_verified: true } : {}) });
			}
			const grant = this.codes.get(String(body.code));
			if (this.options.tokenError) {
				const { status, code, category } = this.options.tokenError;
				return json({ error: { code, category: category ?? "auth", message: `fixture ${code}`, supportId: "sup_fixture_token", app: "keating",
					operation: "public.token", ...(code === "email_not_verified" ? { invitePreserved: true } : {}) }, code, message: `fixture ${code}` }, status);
			}
			if (!grant || !this.confirmed) return json({ error: { code: "invalid_grant", category: "auth" }, code: "invalid_grant" }, 400);
			const verifier = String(body.code_verifier ?? "");
			if (createHash("sha256").update(verifier).digest("base64url") !== grant.challenge) this.failures.push("token: PKCE verifier mismatch");
			this.codes.delete(String(body.code));
			this.exchanges++;
			// Contract v2 §2.2.4: token success carries email_verified: true.
			if (this.options.refresh) {
				const refreshToken = `fixture-refresh-${randomUUID()}`;
				this.refreshTokens.set(refreshToken, grant.scope);
				return json({ access_token: `fixture-access-${randomUUID()}`, token_type: "DPoP", expires_in: this.options.refresh.accessTtlSeconds, scope: grant.scope,
					refresh_token: refreshToken, refresh_expires_in: 3600, email_verified: true });
			}
			return json({ access_token: `fixture-access-${randomUUID()}`, token_type: "DPoP", expires_in: 3600, scope: grant.scope, email_verified: true });
		}
		if (url.pathname === "/v1/public/device/revoke" || url.pathname === "/v1/public/revoke") return json({ revoked: true });
		const auth = String(request.headers.authorization ?? "");
		if (!auth.startsWith("DPoP fixture-access")) return json({ error: { code: "invalid_authorization", category: "auth" }, code: "invalid_authorization" }, 401);
		if (String(request.headers.dpop ?? "").split(".").length !== 3) this.failures.push(`${url.pathname}: missing DPoP proof`);

		switch (url.pathname) {
			case "/v1/account": return json({ account: { id: "fixture-learner", did: "did:plc:fixture", emailVerificationStatus: "confirmed", emailConfirmed: true } });
			case "/v1/wallet": return json({ balance_microusd: this.options.walletMicros });
			case "/v1/models": return json({ data: this.options.models.map(id => ({ id })) });
			case "/v1/judgement":
				if (this.refused("judgement:evaluate")) { this.judgementCalls.push({ questions: Object.keys((body.questions ?? {}) as object), body, state: decodeState(body.state), at: Date.now() }); return json(this.scopeError("judgement:evaluate"), 403); }
				return this.judgement(body, json);
			case "/v1/web/search":
				if (this.refused("web:search")) { this.searchCalls.push({ query: String(body.query ?? body.q ?? ""), at: Date.now() }); return json(this.scopeError("web:search"), 403); }
				return this.search(body, json);
			case "/v1/responses":
			case "/v1/chat/completions": return this.model(url.pathname, body, request, response, cors);
		}
		if (url.pathname.startsWith("/v1/sync/")) return json({ error: { code: "not_found" } }, 404);
		return json({ error: { code: "not_found", category: "fixture", message: `fixture authority has no ${url.pathname}` } }, 404);
	}

	private async judgement(body: Record<string, unknown>, json: (payload: unknown, status?: number) => void) {
		const questions = (body.questions ?? {}) as Record<string, { type: string; criteria?: Record<string, string> | string[] }>;
		const state = decodeState(body.state);
		this.judgementCalls.push({ questions: Object.keys(questions), body, state, at: Date.now() });
		if (this.options.judgement === "error") return json({ error: { code: "provider_unavailable", category: "provider_billing" } }, 503);
		if (this.options.judgement === "hang") return new Promise<void>(() => {});
		const pass = this.options.judgement === "pass";
		const answers: Record<string, unknown> = {};
		for (const [key, question] of Object.entries(questions)) {
			if (question.type === "noul") answers[key] = { type: "noul", noul: pass ? 0.001 : 0.999 };
			if (this.options.judgementScores && question.type === "score" && Array.isArray(question.criteria) && question.criteria.length) {
				// Score questions (e.g. Recess depth): highest level on pass, lowest on fail; legend echoes the criteria.
				const level = pass ? question.criteria.length - 1 : 0;
				answers[key] = { type: "score", score: level, legend: Object.fromEntries(question.criteria.map((text, i) => [String(i), text])),
					probabilities: { [String(level)]: 0.99 }, confidence: 0.99 };
			}
			if (question.type === "choice" && question.criteria && !Array.isArray(question.criteria)) {
				const keys = Object.keys(question.criteria);
				const choice = pass ? keys[0] : keys[keys.length - 1];
				if (choice) answers[key] = { type: "choice", choice, probabilities: { [choice]: 0.99 }, confidence: 0.99 };
			}
			const override = this.options.judgementOverride?.(key, question, state);
			if (override !== undefined) answers[key] = override;
		}
		return json({ model: "fixture-jev-v1", answers });
	}

	private refused(scope: string): boolean {
		return this.options.refuseScopes?.includes(scope) ?? false;
	}

	private scopeError(scope: string) {
		const message = `${scope} scope missing`;
		return { error: { code: "insufficient_scope", category: "auth", message, supportId: "fixture-support-scope" }, code: "insufficient_scope", message };
	}

	private search(body: Record<string, unknown>, json: (payload: unknown, status?: number) => void) {
		this.searchCalls.push({ query: String(body.query ?? body.q ?? ""), at: Date.now() });
		if (this.options.search === "insufficient_funds") return json({ error: { code: "insufficient_funds", category: "wallet", operation: "web.search", app: "keating" }, code: "insufficient_funds" }, 402);
		if (this.options.search === "unsupported") return json({ error: { code: "invalid_authorization", category: "auth", message: "web:search scope missing" } }, 403);
		if (this.options.search === "error") return json({ error: { code: "provider_unavailable", category: "provider_billing" } }, 503);
		return json({ results: [{ title: "Comparing fractions", url: "https://example.org/fractions", snippet: "To compare fractions, use a common denominator." }] });
	}

	private async model(path: string, body: Record<string, unknown>, request: http.IncomingMessage, response: http.ServerResponse, cors: Record<string, string>) {
		const call = describeCall(path, body);
		this.modelCalls.push(call);
		const reply = this.pickReply(call);
		const status = reply.status ?? 200;
		this.requests.push({ method: "POST", path, status, at: Date.now() });
		request.on("close", () => { if (!response.writableEnded) call.aborted = true; });
		if (reply.firstByteDelayMs) await sleep(reply.firstByteDelayMs);
		if (status !== 200) {
			// Contract §3: every gateway error carries x-notorganic-support-id and the structured envelope.
			response.writeHead(status, { "content-type": "application/json", "x-notorganic-support-id": `sup_fixture_${randomUUID().slice(0, 8)}`, ...cors });
			return response.end(JSON.stringify(reply.errorBody ?? { error: { code: "provider_unavailable", category: "provider_billing", message: "provider_unavailable" }, code: "provider_unavailable", message: "provider_unavailable" }));
		}
		response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...cors });
		const text = reply.text ?? "";
		const end = reply.end ?? "complete";
		const cut = end === "complete" ? text.length : Math.min(reply.cutAt ?? Math.floor(text.length / 2), text.length);
		const pieces = Math.max(1, reply.chunks ?? 1);
		const size = Math.ceil(Math.max(cut, 1) / pieces);
		const deltas: string[] = [];
		for (let i = 0; i < cut; i += size) deltas.push(text.slice(i, Math.min(i + size, cut)));
		const write = async (payload: string) => {
			if (response.destroyed) return false;
			response.write(payload);
			if (reply.chunkDelayMs) await sleep(reply.chunkDelayMs);
			return !response.destroyed;
		};
		if (path === "/v1/chat/completions") return this.streamCompletions(call, reply, deltas, end, text, response, write);
		if (reply.rawEvents) {
			for (const event of reply.rawEvents) if (!await write(sse([event]))) return;
			return response.end();
		}
		const itemId = `msg_${randomUUID().slice(0, 8)}`;
		const message = (content: string) => ({ id: itemId, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content, annotations: [] }] });
		const output: unknown[] = [];
		let index = 0;
		await write(sse([{ type: "response.created", response: { id: "fixture-response", status: "in_progress", output: [] } }]));
		if (reply.reasoning) {
			const rid = `rs_${randomUUID().slice(0, 8)}`;
			const item = { id: rid, type: "reasoning", summary: [{ type: "summary_text", text: reply.reasoning }] };
			await write(sse([{ type: "response.output_item.added", output_index: index, item: { ...item, summary: [] } }]));
			await write(sse([{ type: "response.reasoning_summary_text.delta", item_id: rid, output_index: index, summary_index: 0, delta: reply.reasoning }]));
			await write(sse([{ type: "response.output_item.done", output_index: index, item }]));
			output.push(item);
			index++;
		}
		if (text) {
			await write(sse([{ type: "response.output_item.added", output_index: index, item: { ...message(""), status: "in_progress", content: [] } }]));
			for (const delta of deltas) if (!await write(sse([{ type: "response.output_text.delta", item_id: itemId, output_index: index, content_index: 0, delta }]))) return;
			if (end === "drop") return response.destroy();
			if (end === "hang") return;
			if (end === "error-event") {
				await write(sse([{ type: "error", code: "server_error", message: "fixture: upstream stream failed" }]));
				return response.end();
			}
			await write(sse([{ type: "response.output_item.done", output_index: index, item: message(text) }]));
			output.push(message(text));
			index++;
		}
		for (const tool of reply.toolCalls ?? []) {
			const callId = tool.callId ?? `call_${randomUUID().slice(0, 8)}`;
			const args = typeof tool.arguments === "string" ? tool.arguments : JSON.stringify(tool.arguments);
			const item = { id: `fc_${callId}`, type: "function_call", status: "completed", call_id: callId, name: tool.name, arguments: args };
			await write(sse([{ type: "response.output_item.added", output_index: index, item: { ...item, status: "in_progress", arguments: "" } }]));
			await write(sse([{ type: "response.function_call_arguments.delta", item_id: item.id, output_index: index, delta: args }]));
			await write(sse([{ type: "response.function_call_arguments.done", item_id: item.id, output_index: index, arguments: args }]));
			await write(sse([{ type: "response.output_item.done", output_index: index, item }]));
			output.push(item);
			index++;
		}
		if (reply.incomplete) {
			await write(sse([{ type: "response.incomplete", response: { id: "fixture-response", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output,
				usage: { input_tokens: 10, output_tokens: 25, total_tokens: 35 } } }]));
			return response.end();
		}
		await write(sse([{ type: "response.completed", response: { id: "fixture-response", status: "completed", output,
			usage: { input_tokens: 10, output_tokens: 25, total_tokens: 35 } } }]));
		response.end();
	}

	private async streamCompletions(call: ModelCall, reply: ModelReply, deltas: string[], end: string, text: string,
		response: http.ServerResponse, write: (payload: string) => Promise<boolean>) {
		const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
			`data: ${JSON.stringify({ id: "fixture-completion", object: "chat.completion.chunk", model: call.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		await write(chunk({ role: "assistant", content: "" }));
		for (const delta of deltas) if (!await write(chunk({ content: delta }))) return;
		if (end === "drop") return response.destroy();
		if (end === "hang") return;
		if (end === "error-event") {
			await write(`data: ${JSON.stringify({ error: { message: "fixture: upstream stream failed" } })}\n\n`);
			return response.end();
		}
		(reply.toolCalls ?? []).forEach(async (tool, i) => {
			const args = typeof tool.arguments === "string" ? tool.arguments : JSON.stringify(tool.arguments);
			await write(chunk({ tool_calls: [{ index: i, id: tool.callId ?? `call_${i}`, type: "function", function: { name: tool.name, arguments: args } }] }));
		});
		await write(chunk({}, reply.toolCalls?.length ? "tool_calls" : "stop"));
		await write(`data: ${JSON.stringify({ id: "fixture-completion", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: 10, completion_tokens: Math.ceil(text.length / 4), total_tokens: 10 + Math.ceil(text.length / 4) } })}\n\n`);
		await write("data: [DONE]\n\n");
		response.end();
	}

	/** Start on an ephemeral loopback port; returns the real origin. */
	async listen(): Promise<{ origin: string; close: () => Promise<void> }> {
		const server = http.createServer((request, response) => {
			this.handle(request, response).catch(error => {
				this.failures.push(`handler error on ${request.url}: ${error instanceof Error ? error.message : String(error)}`);
				if (!response.headersSent) response.writeHead(500);
				response.end();
			});
		});
		await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address() as AddressInfo;
		return {
			origin: `http://127.0.0.1:${port}`,
			close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
		};
	}
}
