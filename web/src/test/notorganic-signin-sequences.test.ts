// K1 lifecycle invariants. The oracle advances from browser actions and authority
// replies, independently of the client's saved invite, transaction, and session.
// 1. Entry sends only the intended invite and a validated local destination on the canonical Keating wire.
// 2. Every authorize navigation has fresh tab-local state and an S256 challenge.
// 3. Only the current tab's matching attempt exchanges; stale/foreign returns leave active state alone.
// 4. Invalid, expired, or already-redeemed invitations are never resent by recovery or Back.
// 5. A held or confirmed invite and its destination survive retryable failures, no return, and unrelated entry.
// 6. Confirmation-only and terminal mail returns carry display/continuation information and no OAuth authority.
// 7. Only a matched exchange with top-level boolean proof establishes a session. Callback replay is read-only.
// 8. Metered transport requires current verified authority. Refresh rotates it without changing the session or target.
// 9. Logout and storage clearing remove their local authority. Late exchange/refresh replies cannot restore it.
// 10. Later verification 403 and 503 retain distinct status/code/support and invalidate the denied authority.

import { it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import {
	confirmationInviteFailure, inviteEntry, inviteEntryHref, NotOrganicAuthorizationError,
	type NotOrganicAuthorizationContinuation,
} from "../notorganic-provider/authorization-contract";
import { readHostedFailure } from "../notorganic-provider/gateway-failure";
import { createNotOrganicInferenceFetch } from "../notorganic-provider/inference-fetch";
import { beginNotOrganicAuthorization, notOrganicModelScopes, notOrganicPublicClient, NOTORGANIC_DEFAULT_MODEL } from "../notorganic-provider";
import { safeAuthorizationReturnTo } from "../notorganic-provider/public-client";

const app = "http://127.0.0.1:5173";
const issuer = "http://127.0.0.1:4174";
const callback = `${app}/notorganic/callback`;
const inference = `${issuer}/v1/responses`;
const destination = "/chat?session=fixture";
const invite = "synthetic-k1-invite";
const lessonScopes = ["infer:text", "web:search", "judgement:evaluate"];
const env = {
	VITE_NOTORGANIC_PUBLIC_ISSUER: issuer,
	VITE_NOTORGANIC_AUTHORIZATION_URL: `${issuer}/authorize`,
	VITE_NOTORGANIC_PUBLIC_CLIENT_ID: app,
	VITE_NOTORGANIC_REDIRECT_URI: callback,
	VITE_NOTORGANIC_SCOPE: "wallet:read",
};

const terminalCodes = ["invite_invalid", "invite_expired", "invite_already_redeemed"] as const;
const verificationCodes = ["email_not_verified", "verification_unknown"] as const;
type Terminal = typeof terminalCodes[number];
type Verification = typeof verificationCodes[number];
const status = {
	invite_invalid: 400, invite_expired: 410, invite_already_redeemed: 409,
	email_not_verified: 403, verification_unknown: 503, invalid_authorization: 401, rate_limited: 429,
};
const unprovenRenewals = new Set(["missing-proof", "false-proof", "string-proof", "nested-proof", "malformed"]);
type TokenOutcome = "ok" | "missing-proof" | "false-proof" | "string-proof" | "nested-proof" | "network" | "malformed" | keyof typeof status;
type Outcome = TokenOutcome | "no-code" | `callback:${Terminal | Verification | "access_denied"}`;
type Entry = keyof typeof routes;
const routes = {
	chat: destination, root: "/?session=fixture", account: "/u/fixture", sync: "/chat?session=sync",
	pack: "/pricing?pack=keating_pack_10", plan: "/pricing?plan=keating_personal_v2",
	live: "/live", profile: "/review/learning-profile", settings: "/usage",
	consent: "/chat?session=model", reconnect: "/chat?session=reconnect",
};

type Event =
	| { kind: "entry"; entry: Entry }
	| { kind: "invite" | "confirmed" | "confirmed-stray" | "confirmed-unsafe" | "reopen" | "no-return" }
	| { kind: "return" | "stale" | "foreign"; outcome: Outcome }
	| { kind: "terminal"; code: Terminal }
	| { kind: "refresh"; outcome: TokenOutcome }
	| { kind: "meter"; code?: Verification; renewal?: TokenOutcome }
	| { kind: "race"; operation: "exchange" | "refresh"; stop: "logout" | "replace" | "clear" }
	| { kind: "retry" | "back" | "reload" | "new-tab" | "switch-tab" | "logout" | "clear-tab" | "clear-all" | "expire-attempt" | "expire-access" | "replay" };

class MemoryStorage implements Storage {
	private readonly values = new Map<string, string>();
	get length() { return this.values.size; }
	clear() { this.values.clear(); }
	getItem(key: string) { return this.values.get(key) ?? null; }
	key(index: number) { return [...this.values.keys()][index] ?? null; }
	removeItem(key: string) { this.values.delete(key); }
	setItem(key: string, value: string) { this.values.set(key, value); }
	snapshot() { return JSON.stringify([...this.values]); }
}

type Held = { invite: string; returnTo: string };
type Attempt = { wire: URL; code: string; held?: Held; returnTo: string; started: number; blocked: boolean; redeemed: boolean };
type Page = { kind: "entry"; url: URL; expected?: Held } |
	{ kind: "return"; url: URL; attempt: Attempt; outcome: Outcome } |
	{ kind: "terminal"; url: URL; code: Terminal };
type Tab = {
	storage: MemoryStorage; held?: Held; active?: Attempt; last?: Attempt; previous?: Attempt; completed?: Attempt;
	completedSessionId?: string;
	page?: Page; back?: Page; issue?: NotOrganicAuthorizationError; route: string;
};
type Session = { token: string; refresh: string; returnTo: string; expires: number; id?: string };
type Failure = { id: string; detail: string; step: number };
type Counts = Map<string, number>;

const bump = (counts: Counts, name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
const isTerminal = (value: string): value is Terminal => terminalCodes.some(code => code === value);
const isVerification = (value: string): value is Verification => verificationCodes.some(code => code === value);
const captured = <T>(task: Promise<T>) => task.then(value => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
const support = (id: number) => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const hash = async (verifier: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
const wireCode = (outcome: Outcome) => outcome.startsWith("callback:") ? outcome.slice("callback:".length) : outcome;
const freshTab = (): Tab => ({ storage: new MemoryStorage(), route: "/chat" });

function latch() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}

function install(name: string, value: unknown) {
	Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

class Browser {
	private readonly local = new MemoryStorage();
	private readonly tabs = [freshTab()];
	private readonly attempts = new Map<string, Attempt>();
	private readonly knownStates = new Set<string>();
	private readonly knownChallenges = new Set<string>();
	private readonly refused = new Set<string>();
	private readonly credited = new Set<string>();
	private readonly issued = new Set<string>();
	private readonly invalidated = new Map<string, Verification | "cancelled">();
	private activeTab = 0;
	private nextId = 0;
	private tokenCalls = 0;
	private refreshCalls = 0;
	private meteredCalls = 0;
	private now = 1_800_000_000_000;
	private session?: Session;
	private assigned?: URL;
	private outcome: TokenOutcome = "ok";
	private meterCode?: Verification;
	private expectedExchange?: Attempt;
	private expectedMeterPermit = false;
	private delay?: { arrived(): void; release: Promise<void> };
	private fixtureError?: unknown;
	step = 0;
	readonly failures = new Map<string, Failure>();

	constructor(private readonly counts: Counts, private readonly seed: number) {
		install("localStorage", this.local);
		install("fetch", Object.assign(this.fetch, { preconnect: globalThis.fetch.preconnect }));
		Date.now = () => this.now;
	}

	private get tab() { return this.tabs[this.activeTab]!; }
	private get client() {
		const client = notOrganicPublicClient();
		if (!client) throw new Error("Missing synthetic public-client config");
		return client;
	}

	private check(id: string, pass: unknown, detail: string) {
		bump(this.counts, `check/${id}`);
		if (!pass && !this.failures.has(id)) this.failures.set(id, { id, detail, step: this.step });
	}

	private mount() {
		const url = this.tab.page?.url ?? new URL(this.tab.route, app);
		const location = {
			origin: url.origin, pathname: url.pathname, search: url.search,
			assign: (target: string) => { this.assigned = new URL(target); },
		};
		install("sessionStorage", this.tab.storage);
		install("location", location);
		install("window", Object.assign(new EventTarget(), { location }));
	}

	private reply(code: keyof typeof status, id: number) {
		return Response.json({
			code, message: "Synthetic provider refusal",
			error: { code, supportId: support(id + 100_000), ...(isVerification(code) ? { invitePreserved: true } : {}) },
		}, { status: status[code], headers: { "x-notorganic-support-id": support(id) } });
	}

	private token(outcome: TokenOutcome, id: number, scope: string) {
		if (outcome === "network") throw new TypeError("Synthetic exchange unavailable");
		if (outcome === "malformed") return new Response("{", { status: 200 });
		if (outcome in status) return this.reply(outcome as keyof typeof status, id);
		const proof = { ok: true, "missing-proof": undefined, "false-proof": false, "string-proof": "true" } as const;
		const access = `fixture-${this.seed}-access-${id}`;
		if (outcome === "ok") this.issued.add(access);
		return Response.json({
			access_token: access, refresh_token: `fixture-${this.seed}-refresh-${id}`,
			token_type: "DPoP", expires_in: 300, refresh_expires_in: 86400, scope,
			email_verified: proof[outcome as keyof typeof proof],
			...(outcome === "nested-proof" ? { account: { email_verified: true } } : {}),
		});
	}

	private fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const id = ++this.nextId;
		const headers = new Headers(init?.headers);
		const outcome = this.outcome;
		try {
			if (url.origin !== issuer || (init?.method ?? (input instanceof Request ? input.method : "")) !== "POST") {
				throw new Error(`Unexpected fixture request ${url.href}`);
			}
			switch (url.pathname) {
				case "/v1/public/token": {
					this.tokenCalls++;
					bump(this.counts, `wire/exchange/${outcome}`);
					const body = JSON.parse(String(init?.body));
					const attempt = this.attempts.get(body.code);
					if (!attempt || body.client_id !== app || body.redirect_uri !== callback || body.device_session !== true
						|| body.dpop_jwk?.crv !== "P-256" || await hash(body.code_verifier) !== attempt.wire.searchParams.get("code_challenge")) {
						throw new Error("Unexpected token request body or code verifier");
					}
					this.check("03/exchange-authority", attempt === this.expectedExchange, "token endpoint received a stale, foreign, blocked, expired or replayed code");
					await this.waitForRelease();
					if (attempt.redeemed) return this.reply("invalid_authorization", id);
					if (outcome === "ok") attempt.redeemed = true;
					return this.token(outcome, id, attempt.wire.searchParams.get("scope") ?? "");
				}
				case "/v1/public/device/token": {
					this.refreshCalls++;
					bump(this.counts, `wire/refresh/${outcome}`);
					const body = JSON.parse(String(init?.body));
					if (body.grant_type !== "refresh_token" || !headers.has("dpop")) throw new Error("Missing refresh grant or DPoP");
					const expected = this.session;
					this.check("09/invalidated-refresh", !this.invalidated.has(body.refresh_token), "invalidated refresh credential was sent again");
					this.check("08/refresh-credential", expected?.refresh === body.refresh_token, "refresh sent a credential without current authority");
					await this.waitForRelease();
					return this.token(outcome, id, lessonScopes.join(" "));
				}
				case "/v1/public/device/revoke":
					bump(this.counts, "wire/revoke");
					if (!headers.has("dpop") || !JSON.parse(String(init?.body)).refresh_token) throw new Error("Missing revocation credential or DPoP");
					return new Response(null, { status: 204 });
				case "/v1/responses": {
					this.meteredCalls++;
					const token = headers.get("authorization")?.replace(/^DPoP /, "") ?? "";
					if (!headers.has("dpop") || !headers.get("idempotency-key")?.startsWith("keating_")
						|| headers.get("x-notorganic-max-cost-microusd") !== "100000") throw new Error("Missing real metered headers");
					this.check("08/metered-proof", this.issued.has(token), "metered dispatch used an access token without verified issuance");
					this.check("10/metered-after-denial", !this.invalidated.has(token), "metered dispatch reused an invalidated access token");
					this.check("08/metered-authority", this.expectedMeterPermit, "metered dispatch ran without current verified authority");
					return this.meterCode ? this.reply(this.meterCode, id) : Response.json({ id: `response_${id}` });
				}
				default: throw new Error(`Unexpected fixture endpoint ${url.pathname}`);
			}
		} catch (error) {
			if (!(error instanceof TypeError && error.message === "Synthetic exchange unavailable")) this.fixtureError = error;
			throw error;
		}
	};

	private async waitForRelease() {
		if (!this.delay) return;
		const { arrived, release } = this.delay;
		arrived();
		await release;
	}

	private async start(actual: NotOrganicAuthorizationContinuation, expected: NotOrganicAuthorizationContinuation, entry?: Entry) {
		const tab = this.tab;
		const savedTab = tab.storage.snapshot();
		const savedLocal = this.local.snapshot();
		const priorInvite = tab.held;
		const before = this.tokenCalls;
		this.assigned = undefined;
		this.mount();
		if (entry === "pack" || entry === "plan") {
			// Pricing uses the public client directly to retain checkout selection.
			this.assigned = new URL(await this.client.authorizationUrl(actual.returnTo));
		} else {
			try { await beginNotOrganicAuthorization(actual.returnTo, actual.requiredScopes, undefined, actual); }
			catch (error) {
				if (!(error instanceof NotOrganicAuthorizationError) || !isTerminal(error.code) || !actual.invite
					|| (!this.refused.has(actual.invite) && !this.credited.has(actual.invite))) throw error;
				this.check("04/blocked-retired", !this.assigned && before === this.tokenCalls
					&& savedTab === tab.storage.snapshot() && savedLocal === this.local.snapshot(),
				"an obsolete invite click navigated or changed the active attempt");
				return;
			}
		}
		const wire: URL | undefined = this.assigned;
		if (!wire) throw new Error("No authorize navigation in fixture");
		const params = wire.searchParams;
		const sentInvite = params.get("invite") ?? undefined;
		const sentReturn = params.get("return_to");
		const nested = sentInvite && sentReturn ? new URL(sentReturn) : undefined;
		const state = params.get("state") ?? "";
		const challenge = params.get("code_challenge") ?? "";
		const scopes = new Set(params.get("scope")?.split(" "));
		this.check("01/invite-selection", sentInvite === expected.invite, "authorize selected an unrelated invite or dropped the intended invite");
		this.check("04/refused-resend", !sentInvite || !this.refused.has(sentInvite), "authorize resent a definitively refused invite");
		this.check("04/redeemed-resend", !sentInvite || !this.credited.has(sentInvite), "recovery resent a redeemed invite");
		this.check("01/destination", (nested ? nested.searchParams.get("returnTo") : sentReturn) === expected.returnTo, "authorize chose the wrong destination");
		this.check("01/canonical", wire.origin === issuer && wire.pathname === "/authorize" && params.get("client_id") === app
			&& params.get("redirect_uri") === callback && params.get("response_type") === "code"
			&& !["inviteCode", "product", "code", "email", "access_token"].some(key => params.has(key))
			&& (sentInvite ? params.get("app") === "keating" && nested?.origin === app && nested.pathname === "/notorganic/callback"
				&& [...nested.searchParams.keys()].join() === "returnTo" : !params.has("app")), "noncanonical authorize or nested return wire");
		this.check("01/scopes", (!expected.invite || lessonScopes.every(scope => scopes.has(scope)))
			&& (!this.session && expected.returnTo.startsWith("/chat?") && entry !== "consent"
				? lessonScopes.every(scope => scopes.has(scope)) : true), "first lesson scopes were omitted");
		this.check("02/pkce", /^[\w-]{43}$/.test(state) && /^[\w-]{43}$/.test(challenge) && params.get("code_challenge_method") === "S256"
			&& !this.knownStates.has(state) && !this.knownChallenges.has(challenge), "PKCE state or challenge was absent, reused, or not S256");
		this.check("05/confirmed-prompt", !expected.afterConfirmation || !params.has("prompt"), "confirmed continuation requested a fresh account choice");
		this.check("06/no-entry-exchange", before === this.tokenCalls, "entry exchanged an OAuth code");
		this.knownStates.add(state);
		this.knownChallenges.add(challenge);
		const held = expected.invite ? { invite: expected.invite, returnTo: expected.returnTo } : undefined;
		const attempt: Attempt = {
			wire, code: `fixture-code-${++this.nextId}`, held, returnTo: expected.returnTo,
			started: this.now, blocked: false, redeemed: false,
		};
		this.attempts.set(attempt.code, attempt);
		tab.previous = tab.last;
		tab.active = tab.last = attempt;
		tab.held = held ?? priorInvite;
		tab.completed = undefined;
		tab.completedSessionId = undefined;
		tab.back = tab.page;
		tab.page = undefined;
		tab.issue = undefined;
	}

	private returnPage(attempt: Attempt, outcome: Outcome): Page {
		if (isTerminal(wireCode(outcome)) && !attempt.wire.searchParams.has("invite")) {
			outcome = outcome.startsWith("callback:") ? "callback:access_denied" : "invalid_authorization";
		}
		const url = new URL(callback);
		url.searchParams.set("state", attempt.wire.searchParams.get("state")!);
		if (outcome.startsWith("callback:")) {
			url.searchParams.set("error", wireCode(outcome));
			url.searchParams.set("error_description", "Synthetic OAuth refusal");
			url.searchParams.set("support_id", support(++this.nextId));
		} else if (outcome !== "no-code") url.searchParams.set("code", attempt.code);
		return { kind: "return", url, attempt, outcome };
	}

	private async display(page: Page) {
		const tab = this.tab;
		tab.page = page;
		tab.issue = undefined;
		this.mount();
		const before = this.tokenCalls;
		const beforeRefresh = this.refreshCalls;
		const savedTab = tab.storage.snapshot();
		const savedLocal = this.local.snapshot();
		const savedSession = this.local.getItem("keating.notorganic.session");
		const terminal = confirmationInviteFailure(page.url.searchParams);
		const entry = inviteEntry(page.url.searchParams, this.client.pendingInvite());
		if (page.kind === "terminal") {
			bump(this.counts, `handled/mail/${page.code}`);
			// This wire omits the invite and cannot identify another attempt by
			// destination alone. Recovery from this page must start with a blank form.
			this.check("06/terminal-display", terminal?.code === page.code && terminal.continuation.returnTo === destination
				&& terminal.supportId === page.url.searchParams.get("support_id") && !terminal.continuation.invite
				&& !entry && this.tokenCalls === before && savedTab === tab.storage.snapshot() && savedLocal === this.local.snapshot(),
			"terminal mail return created authority or lost safe recovery data");
			tab.issue = terminal ?? undefined;
			return;
		}
		if (page.kind === "entry") {
			this.check("06/confirmation-entry", !!entry && !terminal && before === this.tokenCalls && savedLocal === this.local.snapshot(),
				"mail or invite entry was not display-only");
			return;
		}
		if (entry || terminal) throw new Error("OAuth callback fixture routed to an invite or mail page");
		const { attempt, outcome } = page;
		const matched = tab.active === attempt && this.now - attempt.started < 600_000;
		const mayExchange = matched && !attempt.blocked && !outcome.startsWith("callback:") && outcome !== "no-code";
		const replay = tab.completed === attempt && this.now - attempt.started < 600_000 && page.url.searchParams.has("code");
		bump(this.counts, `handled/${matched ? "matched" : replay ? "replay" : "unmatched"}/${outcome}`);
		this.expectedExchange = mayExchange ? attempt : undefined;
		this.outcome = !replay && page.url.searchParams.has("code") ? outcome as TokenOutcome : "ok";
		const exchange = await captured(this.client.completeAuthorization(page.url.searchParams));
		this.expectedExchange = undefined;
		const code = wireCode(outcome);
		if (exchange.error instanceof NotOrganicAuthorizationError) tab.issue = exchange.error;
		if (matched && outcome.startsWith("callback:")) attempt.blocked = true;
		if (matched && (mayExchange || outcome.startsWith("callback:")) && isTerminal(code)) {
			attempt.blocked = true;
			this.retire(tab, attempt.held);
		}
		if (matched && (isTerminal(code) || isVerification(code) || code === "rate_limited" || code === "invalid_authorization")
			&& (mayExchange || outcome.startsWith("callback:"))) {
			const expectedSupport = outcome.startsWith("callback:") ? page.url.searchParams.get("support_id") : support(this.nextId);
			this.check("06/typed-return", tab.issue?.code === code && tab.issue.supportId === expectedSupport, "matched return lost typed error or support ID");
		}
		if (!matched && !replay) {
			this.check("03/unmatched-return", !exchange.value && before === this.tokenCalls
				&& savedTab === tab.storage.snapshot() && savedLocal === this.local.snapshot(),
			"unmatched callback wrote state, exchanged, or returned a signed-in session");
		}
		if (replay) {
			const prior = this.session;
			const validRenewal = prior && prior.id === tab.completedSessionId && this.refreshCalls === beforeRefresh + 1
				&& this.now >= prior.expires - 15_000 && exchange.value?.id === prior.id;
			this.check("07/replay", before === this.tokenCalls && (savedLocal === this.local.snapshot() || validRenewal),
				"replayed callback exchanged or replaced the session");
			this.check("07/replay-session", !exchange.value || (exchange.value.id === tab.completedSessionId && !!prior),
				"replayed callback returned a different or invalidated session");
			// Every replay here follows the navigation, so a course or room invite path must not come back.
			this.check("07/replay-destination", !exchange.value || exchange.value.returnTo === undefined,
				"replayed callback returned the sign-in destination after the callback page had navigated");
			if (validRenewal) this.session = this.rotated(prior, this.nextId);
		}
		if (mayExchange && outcome === "ok" && !attempt.redeemed) {
			this.check("07/accept-verified", false, "matching verified callback never reached synthetic issuance");
		}
		if (mayExchange && outcome === "ok" && attempt.redeemed) {
			const id = this.nextId;
			this.session = this.rotated({ returnTo: attempt.returnTo, id: exchange.value?.id }, id);
			this.check("07/accept-verified", exchange.value?.returnTo === attempt.returnTo && exchange.value?.accessToken === this.session.token,
				"verified callback did not return the issued session and its destination");
			tab.active = undefined;
			tab.completed = attempt;
			tab.completedSessionId = exchange.value?.id;
			tab.route = attempt.returnTo;
			tab.page = undefined;
			// As NotOrganicCallback does just before it navigates: the destination is spent.
			this.client.forgetCompletedDestination();
			if (attempt.held) {
				this.credited.add(attempt.held.invite);
				if (tab.held?.invite === attempt.held.invite) tab.held = undefined;
			}
		} else if (!replay) {
			const unchanged = matched && isTerminal(code) ? this.local.getItem("keating.notorganic.session") === savedSession
				: this.local.snapshot() === savedLocal;
			this.check("07/reject-unproved", !exchange.value && unchanged, "callback without current matching proof changed the session");
		}
	}

	private retire(tab: Tab, held?: Held) {
		if (!held) return;
		this.refused.add(held.invite);
		if (tab.held?.invite === held.invite) tab.held = undefined;
	}

	private async continueEntry(page: Page & { kind: "entry" }) {
		await this.display(page);
		const entry = inviteEntry(page.url.searchParams, this.client.pendingInvite());
		// The actual form requires a nonempty prefilled value or explicit input.
		if (!entry?.invite) {
			this.check("05/held-entry", !page.expected, "invite form could not reopen the eligible held invite");
			return;
		}
		await this.start({
			invite: entry.invite, afterConfirmation: entry.afterConfirmation, signup: !entry.afterConfirmation,
			returnTo: safeAuthorizationReturnTo(entry.returnTo || "/chat"),
		}, { returnTo: page.expected?.returnTo ?? "/chat", invite: page.expected?.invite, afterConfirmation: page.url.searchParams.has("confirmed") });
	}

	private invalidate(reason: Verification | "cancelled" = "cancelled") {
		if (this.session) {
			this.invalidated.set(this.session.token, reason);
			this.invalidated.set(this.session.refresh, reason);
			this.session = undefined;
		}
	}

	private rotated(session: Pick<Session, "returnTo" | "id">, id: number): Session {
		return {
			...session, token: `fixture-${this.seed}-access-${id}`, refresh: `fixture-${this.seed}-refresh-${id}`,
			expires: this.now + 300_000,
		};
	}

	private async refresh(outcome: TokenOutcome) {
		const prior = this.session;
		const beforeSession = this.client.getSession();
		this.outcome = outcome;
		const before = this.refreshCalls;
		const result = await captured(this.client.activeSession({ refresh: true }));
		if (!prior) this.check("09/refresh-resurrection", !result.value, "refresh returned a live session after its authority was invalidated");
		if (this.refreshCalls === before) return;
		if (isVerification(outcome)) {
			this.verifyDenial("refresh", outcome, result.error);
			this.invalidate(outcome);
		} else if (outcome === "invalid_authorization" || unprovenRenewals.has(outcome)) {
			this.invalidate();
		} else if (outcome === "ok" && prior) {
			const id = this.nextId;
			const expectedToken = `fixture-${this.seed}-access-${id}`;
			// KQ-017: the sign-in destination was spent by the callback; a renewal never brings it back.
			this.check("08/rotate", result.value?.accessToken === expectedToken && result.value?.returnTo === undefined
				&& result.value?.id === beforeSession?.id && result.value?.refreshToken !== beforeSession?.refreshToken,
				"refresh did not rotate credentials or retain the session ID, or carried a sign-in destination");
			this.session = this.rotated(prior, id);
		} else if (outcome !== "ok") {
			this.check("08/refresh-proof", !result.value, "failed or unproved refresh returned a usable session");
		}
	}

	private verifyDenial(surface: string, code: Verification, error: unknown) {
		this.check(`10/${surface}-classification`, error instanceof NotOrganicAuthorizationError && error.code === code
			&& error.status === status[code] && error.supportId === support(this.nextId)
			&& (code === "email_not_verified" ? error.message === "Confirm your email to get started."
				: error.message !== "Confirm your email to get started."), "verification response lost its matching status, code, support or recovery message");
	}

	private async meter(code?: Verification, renewal: TokenOutcome = "ok") {
		this.meterCode = code;
		this.outcome = renewal;
		const before = this.meteredCalls;
		const beforeRefresh = this.refreshCalls;
		this.expectedMeterPermit = !!this.session && (this.now < this.session.expires - 15_000 || renewal === "ok");
		const transport = createNotOrganicInferenceFetch(this.client, inference, {
			fetch: globalThis.fetch, idempotencyKey: `keating_${this.seed}_${this.step}`, maxCostMicrousd: 100000,
		});
		const result = await captured(transport(inference, { method: "POST", body: "{}" }));
		const dispatched = this.meteredCalls - before;
		bump(this.counts, `meter/${dispatched ? code ?? "success" : "blocked"}`);
		this.check("08/meter-dispatch", dispatched === Number(this.expectedMeterPermit), "metered transport did not obey current verification authority");
		if (this.refreshCalls !== beforeRefresh && this.session) {
			if (renewal === "ok") this.session = this.rotated(this.session, this.nextId - dispatched);
			else if (isVerification(renewal)) this.invalidate(renewal);
			else if (renewal === "invalid_authorization" || unprovenRenewals.has(renewal)) this.invalidate();
		}
		if (dispatched && code) {
			const body = await result.value?.json();
			const failure = readHostedFailure(body?.error?.message);
			this.check("10/gateway-classification", result.value?.status === status[code] && body?.error?.code === code
				&& failure?.code === code && failure.supportId === support(this.nextId), "gateway response lost its matching status, code or support");
			this.invalidate(code);
		}
		this.meterCode = undefined;
	}

	private async logout() {
		this.invalidate();
		this.clearTab();
		await this.client.signOut();
		this.check("09/logout", !this.client.pendingInvite() && !this.client.getSession(), "logout left a local invite or live session");
	}

	private clearTab() {
		this.tab.active = this.tab.completed = undefined;
		this.tab.completedSessionId = undefined;
		this.tab.held = undefined;
	}

	private async race(operation: "exchange" | "refresh", stop: "logout" | "replace" | "clear") {
		const attempt = this.tab.active;
		if (operation === "exchange" && (!attempt || attempt.blocked || attempt.redeemed || this.now - attempt.started >= 600_000)) return;
		if (operation === "refresh" && !this.session) return;
		this.outcome = "ok";
		const arrived = latch();
		const release = latch();
		this.delay = { arrived: arrived.resolve, release: release.promise };
		this.expectedExchange = operation === "exchange" ? attempt : undefined;
		const pending = operation === "exchange"
			? captured(this.client.completeAuthorization(this.returnPage(attempt!, "ok").url.searchParams))
			: captured(this.client.activeSession({ refresh: true }));
		try {
			const intercepted = await Promise.race([arrived.promise.then(() => true), pending.then(() => false)]);
			if (!intercepted) {
				this.check("09/race-reached", false, "eligible request was not in flight at the cancellation boundary");
				return;
			}
			bump(this.counts, `race/${operation}/${stop}`);
			if (stop === "logout") await this.logout();
			if (stop === "replace") {
				await this.start({ returnTo: "/live" }, { returnTo: "/live" }, "live");
				if (operation === "refresh" && this.tab.active) {
					this.delay = undefined;
					await this.display(this.returnPage(this.tab.active, "ok"));
				}
			}
			if (stop === "clear") {
				this.invalidate();
				this.clearTab();
				this.tab.storage.clear();
				this.local.clear();
			}
			const savedLocal = this.local.snapshot();
			const savedTab = this.tab.storage.snapshot();
			release.resolve();
			await pending;
			this.check("09/late-response", savedLocal === this.local.snapshot() && savedTab === this.tab.storage.snapshot(),
				"an exchange or refresh changed authority after an intervening cancellation");
		} finally {
			this.delay = undefined;
			this.expectedExchange = undefined;
			release.resolve();
			await pending;
		}
	}

	async act(event: Event) {
		this.step++;
		this.mount();
		const tab = this.tab;
		bump(this.counts, `event/${event.kind}`);
		switch (event.kind) {
			case "entry": {
				bump(this.counts, `entry/${event.entry}`);
				const path = routes[event.entry];
				const requiredScopes = event.entry === "consent" ? notOrganicModelScopes(NOTORGANIC_DEFAULT_MODEL) : [];
				tab.page = undefined;
				await this.start({ returnTo: path, requiredScopes }, { returnTo: path }, event.entry);
				break;
			}
			case "invite":
			case "confirmed":
			case "confirmed-stray":
			case "confirmed-unsafe":
			case "reopen": {
				const confirmed = event.kind.startsWith("confirmed");
				const href = event.kind === "reopen" ? "/notorganic/callback?invite=" : inviteEntryHref(destination);
				const url = new URL(href, app);
				// New initial links can replace an older invitation. Reopening the
				// form has a blank field and is never a new invitation from a user.
				const known = confirmed ? tab.held ?? this.tabs.find(other => other !== tab && other.held)?.held : undefined;
				const explicit = event.kind === "reopen" ? undefined : known?.invite ?? `${invite}-${++this.nextId}`;
				if (explicit) url.searchParams.set("invite", explicit);
				if (confirmed) url.searchParams.set("confirmed", "1");
				if (event.kind === "confirmed-stray") {
					url.searchParams.set("state", tab.last?.wire.searchParams.get("state") ?? "foreign-state");
					url.searchParams.set("code", tab.last?.code ?? "foreign-code");
				}
				if (event.kind === "confirmed-unsafe") url.searchParams.set("returnTo", "//127.0.0.1:9999/chat");
				const expected = explicit ? { invite: explicit, returnTo: event.kind === "confirmed-unsafe" ? "/chat" : known?.returnTo ?? destination } : tab.held;
				if (known && event.kind !== "confirmed-unsafe") url.searchParams.set("returnTo", known.returnTo);
				await this.continueEntry({ kind: "entry", url, expected });
				break;
			}
			case "return":
			case "stale":
			case "foreign": {
				const attempt = event.kind === "return" ? tab.last : event.kind === "stale" ? tab.previous
					: this.tabs.find(other => other !== tab && other.last)?.last;
				if (attempt) await this.display(this.returnPage(attempt, event.outcome));
				break;
			}
			case "terminal": {
				const url = new URL(callback);
				url.search = new URLSearchParams({ returnTo: destination, confirmation_error: event.code, support_id: support(++this.nextId) }).toString();
				await this.display({ kind: "terminal", code: event.code, url });
				break;
			}
			case "retry": {
				const page = tab.page;
				if (!page) break;
				if (page.kind === "entry") {
					const eligible = tab.held;
					await this.continueEntry({ ...page, expected: eligible });
					break;
				}
				if (page.kind === "terminal" || (tab.issue && isTerminal(tab.issue.code))) {
					// "Enter another invite" is a new blank form, with the safe terminal target.
					const url = new URL(inviteEntryHref(tab.issue?.continuation.returnTo ?? "/chat", { fresh: true }), app);
					await this.continueEntry({ kind: "entry", url });
					break;
				}
				// Mirrors the callback button using the actual typed continuation.
				const matches = tab.active === page.attempt;
				const held = matches && tab.held?.invite === page.attempt.held?.invite ? tab.held : undefined;
				const current = matches && this.now - page.attempt.started < 600_000;
				const expected = { returnTo: current || held ? page.attempt.returnTo : "/chat", invite: held?.invite };
				const actual = this.client.retryAuthorizationContinuation(page.url.searchParams) ?? { returnTo: "/chat" };
				await this.start(actual, expected);
				break;
			}
			case "back": {
				const page = tab.back;
				if (page) await this.display(page);
				break;
			}
			case "reload":
				if (tab.page) await this.display(tab.page);
				break;
			case "new-tab":
				this.tabs.push(freshTab());
				this.activeTab = this.tabs.length - 1;
				break;
			case "switch-tab":
				this.activeTab = (this.activeTab + 1) % this.tabs.length;
				break;
			case "no-return":
				tab.page = undefined;
				break;
			case "expire-attempt":
				this.now += 600_001;
				break;
			case "expire-access":
				this.now += 300_001;
				break;
			case "refresh":
				await this.refresh(event.outcome);
				break;
			case "meter":
				await this.meter(event.code, event.renewal);
				break;
			case "logout":
				await this.logout();
				break;
			case "clear-all":
				this.invalidate();
				this.local.clear();
				// Clearing this tab's browser storage does not clear a second tab's sessionStorage.
				tab.storage.clear();
				this.clearTab();
				break;
			case "clear-tab":
				tab.storage.clear();
				this.clearTab();
				break;
			case "replay":
				if (tab.completed) await this.display(this.returnPage(tab.completed, "ok"));
				break;
			case "race":
				await this.race(event.operation, event.stop);
				break;
		}
		if (this.fixtureError) throw this.fixtureError;
		this.mount();
		const pending = this.client.pendingInvite();
		if (this.tab.held && (this.refused.has(this.tab.held.invite) || this.credited.has(this.tab.held.invite))) this.tab.held = undefined;
		const held = this.tab.held;
		this.check("05/held-invite", !held || (pending?.invite === held.invite && pending.returnTo === held.returnTo),
			"eligible invitation or its destination was lost");
		this.check("04/retirement", !pending || (!this.refused.has(pending.invite) && !this.credited.has(pending.invite)),
			"retired invite still supplies a pending destination");
		const session = this.client.getSession();
		this.check("07/session-proof", !session || this.issued.has(session.accessToken), "live session lacked top-level boolean proof");
		const denied = session && this.invalidated.get(session.accessToken);
		for (const code of verificationCodes) {
			this.check(`10/live-after-${status[code]}`, denied !== code, "verification-denied token remained live or was restored");
		}
		this.check("09/live-after-cancellation", denied !== "cancelled", "cancelled token remained live or was restored");
		// KQ-017: the long-lived session never stores the destination, which can hold an invite token.
		this.check("07/session-identity", !this.session || (session?.accessToken === this.session.token && session.returnTo === undefined),
			"current session was replaced or stored its sign-in destination");
	}
}

const event = <K extends Event["kind"]>(kind: K) => ({ kind } as const);
const oauth = (outcome: Outcome): Event => ({ kind: "return", outcome });
const entry = (name: Entry): Event => ({ kind: "entry", entry: name });
const refresh = (outcome: TokenOutcome): Event => ({ kind: "refresh", outcome });
const meter = (code?: Verification): Event => ({ kind: "meter", code });
const race = (operation: "exchange" | "refresh", stop: "logout" | "replace" | "clear"): Event => ({ kind: "race", operation, stop });
const tokenOutcomes: TokenOutcome[] = [
	"ok", "missing-proof", "false-proof", "string-proof", "nested-proof", "network", "malformed", "invalid_authorization",
	"rate_limited", ...terminalCodes, ...verificationCodes,
];
const callbackOutcomes: Outcome[] = [
	...tokenOutcomes, "callback:access_denied", "no-code",
	...terminalCodes.map((code): Outcome => `callback:${code}`),
	...verificationCodes.map((code): Outcome => `callback:${code}`),
];
const directed: Event[][] = [
	...Object.keys(routes).map(name => [entry(name as Entry), oauth("ok"), event("replay"), meter()]),
	...callbackOutcomes.map(outcome => [
		event("invite"), oauth(outcome), event("retry"), event("back"), event("reload"), event("retry"), event("reopen"),
	]),
	...terminalCodes.map(code => [event("invite"), { kind: "terminal" as const, code }, event("retry")]),
	...verificationCodes.flatMap(code => [
		[entry("chat"), oauth("ok"), meter(code), meter(), refresh("ok"), event("replay")],
		[entry("chat"), oauth("ok"), refresh(code), refresh("ok"), meter(), event("replay")],
	]),
	...(["ok", "missing-proof", "false-proof", "string-proof", "nested-proof", "network", "malformed", "invalid_authorization", "rate_limited"] as const)
		.map(outcome => [entry("chat"), oauth("ok"), event("expire-access"), refresh(outcome)]),
	...(["missing-proof", "false-proof", "nested-proof"] as const).map(renewal =>
		[entry("chat"), oauth("ok"), event("expire-access"), { kind: "meter" as const, renewal }]),
	[event("invite"), event("no-return"), event("back"), event("reload"), event("reopen")],
	[event("invite"), event("new-tab"), event("confirmed"), oauth("ok"), event("switch-tab"), meter()],
	[event("invite"), event("confirmed-stray"), oauth("network"), event("back"), event("reload"), event("reopen")],
	[event("confirmed"), entry("settings"), event("reopen")],
	[event("confirmed-unsafe"), oauth("ok")],
	[event("invite"), event("new-tab"), entry("chat"), { kind: "foreign", outcome: "ok" }, oauth("ok")],
	[entry("chat"), oauth("ok"), event("new-tab"), entry("live"), oauth("ok"), event("switch-tab"), event("replay")],
	[event("invite"), entry("live"), { kind: "stale", outcome: "callback:invite_expired" }, oauth("ok")],
	[event("invite"), event("expire-attempt"), oauth("ok"), event("reopen")],
	[event("invite"), event("logout"), oauth("ok"), event("reopen"), entry("chat")],
	[event("invite"), event("clear-tab"), oauth("ok"), event("reopen")],
	[entry("chat"), oauth("ok"), event("new-tab"), event("clear-all"), meter(), event("switch-tab"), meter()],
	...(["logout", "replace", "clear"] as const).map(stop => [event("invite"), race("exchange", stop), meter()]),
	...(["logout", "clear"] as const).map(stop => [entry("chat"), oauth("ok"), race("refresh", stop), meter()]),
];

const menu: Event[] = [
	...Object.keys(routes).map(name => entry(name as Entry)),
	...callbackOutcomes.map(oauth),
	...terminalCodes.map((code): Event => ({ kind: "terminal", code })),
	...tokenOutcomes.filter(outcome => !isTerminal(outcome)).map(refresh),
	{ kind: "stale", outcome: "ok" }, { kind: "stale", outcome: "callback:invite_expired" }, { kind: "foreign", outcome: "ok" },
	event("invite"), event("confirmed"), event("confirmed-stray"), event("no-return"), event("reopen"),
	event("retry"), event("back"), event("reload"), event("replay"), event("new-tab"), event("switch-tab"),
	event("logout"), event("clear-tab"), event("clear-all"), event("expire-attempt"),
	race("exchange", "replace"), race("exchange", "logout"), race("refresh", "logout"),
	meter(), meter("email_not_verified"), meter("verification_unknown"),
];

function random(seed: number) {
	let bits = seed >>> 0;
	return (length: number) => {
		bits ^= bits << 13;
		bits ^= bits >>> 17;
		bits ^= bits << 5;
		return (bits >>> 0) % length;
	};
}

const startingSeeds = [0x4b310001, 0x67350001, 0xcafe0001, 0xf17e0001];
function sequences() {
	const result = directed.map((events, index) => ({ seed: index + 1, events }));
	for (const start of startingSeeds) {
		for (let index = 0; index < 768; index++) {
			const seed = start + index;
			const pick = random(seed);
			// Mix raw random orders with useful prefixes so low-probability
			// boundaries are reached before the random interleaving.
			const prefix = index % 3 === 0 ? [] : directed[index % directed.length]!.slice(0, pick(5));
			const length = Math.max(prefix.length, pick(12) + 1);
			const events = [...prefix];
			while (events.length < length) events.push(menu[pick(menu.length)]!);
			result.push({ seed, events });
		}
	}
	return result;
}

async function run(seed: number, events: readonly Event[], counts = new Map<string, number>()) {
	const browser = new Browser(counts, seed);
	for (const action of events) await browser.act(action);
	return browser.failures;
}

async function minimize(seed: number, events: Event[], id: string) {
	let smaller = events;
	// Replaying with the same seed and deleting one action at a time reaches
	// a fixed point. Keep the shortest witness across sampled failing prefixes.
	for (let index = 0; index < smaller.length;) {
		const candidate = smaller.filter((_, position) => position !== index);
		if ((await run(seed, candidate)).has(id)) {
			smaller = candidate;
			index = 0;
		} else {
			index++;
		}
	}
	return smaller;
}

it("checks the Not Organic sign-in invariants after every seeded browser action", async () => {
	const globals = ["window", "location", "localStorage", "sessionStorage", "indexedDB", "fetch"] as const;
	const descriptors = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	const oldEnv = Object.entries(env).map(([key, value]) => {
		const previous = process.env[key];
		process.env[key] = value;
		return [key, previous] as const;
	});
	const oldNow = Date.now;
	const cases = sequences();
	const replaySeed = process.env.K1_SEQUENCE_SEED;
	const replayEvents = process.env.K1_SEQUENCE_EVENTS;
	const selected = replayEvents
		? [{ seed: Number(replaySeed ?? 1), events: JSON.parse(replayEvents) as Event[] }]
		: replaySeed ? cases.filter(testCase => testCase.seed === Number(replaySeed)) : cases;
	if (!selected.length) throw new Error(`No K1 sequence with seed ${replaySeed}`);
	const counts: Counts = new Map();
	const witnesses = new Map<string, { seed: number; events: Event[]; detail: string; hits: number }>();
	const candidates = new Set<string>();
	let passing = 0;
	let actions = 0;
	try {
		install("indexedDB", new IDBFactory());
		for (const { seed, events } of selected) {
			const failures = await run(seed, events, counts);
			actions += events.length;
			if (!failures.size) passing++;
			for (const [id, failure] of failures) {
				const prior = witnesses.get(id);
				const hits = (prior?.hits ?? 0) + 1;
				const prefix = events.slice(0, failure.step);
				const key = JSON.stringify([id, prefix]);
				// Bound replay cost by checking each distinct failing prefix once
				// and retain its shortest witnessed version.
				if (!candidates.has(key) && (!prior || prefix.length <= prior.events.length + 2)) {
					candidates.add(key);
					const short = await minimize(seed, prefix, id);
					if (!prior || short.length < prior.events.length) {
						witnesses.set(id, { seed, events: short, detail: failure.detail, hits });
						continue;
					}
				}
				if (prior) prior.hits = hits;
			}
		}
	} finally {
		Date.now = oldNow;
		for (const [key, descriptor] of descriptors) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
		for (const [key, value] of oldEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
	console.info(`K1 sequences: ${passing}/${selected.length} passed; ${actions} actions\n${JSON.stringify(Object.fromEntries([...counts].sort()), null, 2)}`);
	if (witnesses.size) {
		const lines = [...witnesses].sort().map(([id, witness]) => JSON.stringify({ id, ...witness }));
		throw new Error(`${witnesses.size} failing invariant checks (one minimized witness each)\n${lines.join("\n")}`);
	}
}, 180_000);
