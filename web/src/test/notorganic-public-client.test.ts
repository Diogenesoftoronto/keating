import { describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { withTeachingDraftGate } from "../keating/judgement/draft-gate";
import { createNotOrganicInferenceFetch } from "../notorganic-provider/inference-fetch";
import { KnowledgeClient, knowledgeTransport } from "../notorganic-provider/knowledge";
import { TutorConsultationClient } from "../notorganic-provider/tutor";
import { TUTOR_CONSULTATION_SCOPE } from "../../../shared/tutor-consultation";
import { readHostedFailure } from "../notorganic-provider/gateway-failure";
import { answerDraftGateReview } from "./helpers/teaching-draft-judge";
import { INVITE_LESSON_SCOPES, confirmationInviteFailure, firstChatSignInScopes, gatewayAuthorizationFailure, inviteEntry } from "../notorganic-provider/authorization-contract";
import { NotOrganicPublicClient, publicClientConfig, publicClientMaxCostMicrousd, safeAuthorizationReturnTo } from "../notorganic-provider/public-client";
import { NOTORGANIC_DEFAULT_MODEL, NOTORGANIC_SOL_MODEL, notOrganicModelNeedsConsent, notOrganicModelScopes } from "../notorganic-provider";
import { leaveCompletedCallback } from "../pages/NotOrganicCallback";

class MemoryStorage implements Storage {
	private readonly values = new Map<string, string>();
	get length() { return this.values.size; }
	clear() { this.values.clear(); }
	getItem(key: string) { return this.values.get(key) ?? null; }
	key(index: number) { return [...this.values.keys()][index] ?? null; }
	removeItem(key: string) { this.values.delete(key); }
	setItem(key: string, value: string) { this.values.set(key, value); }
}

function installBrowser(): void {
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, writable: true, value: new MemoryStorage() });
	Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: new MemoryStorage() });
	Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() });
}

const config = { issuer: "https://provider.test", authorizationUrl: "https://portal.test/authorize", clientId: "https://keating.test/client", redirectUri: "https://keating.test/notorganic/callback", scope: "wallet:read" };

it("requests lesson capabilities during the first chat sign-in and leaves other consent selective", () => {
	const lesson = { required: ["wallet:read", "infer:text"], requestedScopes: INVITE_LESSON_SCOPES, lessonSignIn: true as const };
	const wallet = { required: ["wallet:read"] };
	expect(firstChatSignInScopes("/chat?session=old", false, ["wallet:read"])).toEqual(lesson);
	expect(firstChatSignInScopes("/chat", true, ["wallet:read"])).toEqual(wallet);
	expect(firstChatSignInScopes("/pricing", false, ["wallet:read"])).toEqual(wallet);
	expect(firstChatSignInScopes("/?session=one", false, ["wallet:read"], true)).toEqual(lesson);
	expect(firstChatSignInScopes("/", false, ["wallet:read"])).toEqual(wallet);
});

it.each([
	["invite_invalid", "invalid"],
	["invite_expired", "expired"],
	["invite_already_redeemed", "already used"],
])("reads the terminal portal return for %s without OAuth state", (code, message) => {
	const search = new URLSearchParams({ returnTo: "/chat", confirmation_error: code, support_id: "fixture_reference" });
	expect(confirmationInviteFailure(search)).toMatchObject({
		code, message: expect.stringContaining(message), continuation: { returnTo: "/chat" }, supportId: "fixture_reference",
	});
	search.set("state", "original-transaction");
	expect(confirmationInviteFailure(search)).toBeNull();
});

it.each(["", "new_invite_issue", "email_not_verified"])("keeps unfamiliar confirmation_error %s display-only", value => {
	const search = new URLSearchParams({ confirmation_error: value, support_id: "fixture_reference" });
	expect(confirmationInviteFailure(search)).toMatchObject({
		code: "connection_failed", message: "This invite could not be used.", supportId: "fixture_reference",
	});
	search.set("error", "verification_unknown");
	expect(confirmationInviteFailure(search)).toBeNull();
});

it.each([
	{ targets: ["/chat?session=one"], expected: "/chat?session=one" },
	{ targets: ["https://other.example/chat"], expected: "/chat" },
	{ targets: ["/live", "https://other.example/chat"], expected: "/chat" },
	{ targets: ["/live", "/chat?session=two"], expected: "/chat" },
])("rejects unsafe or ambiguous terminal return targets: $targets", ({ targets, expected }) => {
	const search = new URLSearchParams({ confirmation_error: "invite_expired" });
	for (const target of targets) search.append("returnTo", target);
	expect(confirmationInviteFailure(search)?.continuation.returnTo).toBe(expected);
});

it.each([
	{ name: "header only", header: "header_reference", local: "/chat?session=one", expectedId: "header_reference", expectedRoute: "/chat?session=one" },
	{ name: "nested only", nested: "nested_reference", local: null, expectedId: "nested_reference", expectedRoute: "/chat" },
	{ name: "both, different", header: "header_reference", nested: "nested_reference", local: "https://other.example/chat", expectedId: "header_reference", expectedRoute: "/chat" },
	{ name: "invalid header and external slash form", header: "!header", nested: "nested_reference", local: "//other.example/chat", expectedId: "nested_reference", expectedRoute: "/chat" },
])("uses the support header and an app-local optional recovery route: $name", row => {
	const payload = { error: { code: "invite_expired", supportId: row.nested }, recovery: { returnTo: row.local } };
	const response = Response.json(payload, { status: 410, headers: row.header ? { "x-notorganic-support-id": row.header } : undefined });
	const failure = gatewayAuthorizationFailure(payload, response, "Invite failed.");
	expect(failure).toMatchObject({ code: "invite_expired", supportId: row.expectedId, continuation: { returnTo: row.expectedRoute } });
});

it.each(["portal sends no return", "fresh confirmation contains stray OAuth parameters"])("starts fresh PKCE when the %s", async scenario => {
	installBrowser();
	const client = new NotOrganicPublicClient(config);
	const initial = new URL(await client.authorizationUrl("/chat?session=one", [], { invite: "keating-fixture" }));
	const query = scenario === "portal sends no return" ? new URLSearchParams({ invite: "" })
		: new URLSearchParams({ confirmed: "1", invite: "keating-fixture", returnTo: "/chat?session=one",
			state: initial.searchParams.get("state")!, code: "unused-foreign-code" });
	const pending = client.pendingInvite();
	const entry = inviteEntry(query, pending);
	expect(entry).toMatchObject({ invite: "keating-fixture", returnTo: "/chat?session=one" });
	const restarted = new URL(await client.authorizationUrl(entry!.returnTo, [], { invite: entry!.invite, afterConfirmation: entry!.afterConfirmation }));
	expect(restarted.searchParams.get("invite")).toBe("keating-fixture");
	expect(restarted.searchParams.get("state")).not.toBe(initial.searchParams.get("state"));
	expect(restarted.searchParams.get("code_challenge")).not.toBe(initial.searchParams.get("code_challenge"));
	expect(restarted.searchParams.has("code")).toBe(false);
	expect(client.getSession()).toBeNull();
});
const stubFetch = (handler: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch => Object.assign(handler, { preconnect: fetch.preconnect });
const successToken = () => Response.json({ access_token: "short-lived", token_type: "DPoP", email_verified: true, expires_in: 300, scope: "wallet:read" });
const inviteScopes = ["wallet:read", ...INVITE_LESSON_SCOPES];
const inviteToken = (verification: Record<string, unknown> = {}) => Response.json({
	access_token: "short-lived", token_type: "DPoP", expires_in: 300, scope: inviteScopes.join(" "), ...verification,
});
const deviceToken = (access: string, refresh: string, expiresIn = 300) => Response.json({ access_token: access, token_type: "DPoP", email_verified: true, expires_in: expiresIn, scope: "wallet:read", refresh_token: refresh, refresh_expires_in: 30 * 86_400 });
const proofClaims = (proof: string | null) => JSON.parse(atob(proof!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
const sha256 = async (value: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const expireAccess = () => {
	const session = JSON.parse(localStorage.getItem("keating.notorganic.session")!);
	localStorage.setItem("keating.notorganic.session", JSON.stringify({ ...session, expiresAt: Date.now() - 1 }));
};
const callback = (authorize: string, code = "one-time-code") => new URLSearchParams({ code, state: new URL(authorize).searchParams.get("state")! });

describe("Not Organic public client", () => {
	it("returns to the originating setup page without accepting external redirects", () => {
		expect(safeAuthorizationReturnTo("/")).toBe("/");
		expect(safeAuthorizationReturnTo("/?session=learner-session")).toBe("/?session=learner-session");
		expect(safeAuthorizationReturnTo("/live")).toBe("/live");
		expect(safeAuthorizationReturnTo("/courses/my-course?lesson=intro")).toBe("/courses/my-course?lesson=intro");
		expect(safeAuthorizationReturnTo("/chat")).toBe("/chat");
		expect(safeAuthorizationReturnTo("/pricing?pack=keating_pack_10")).toBe("/pricing?pack=keating_pack_10");
		for (const path of ["https://example.com", "//example.com", "/\\example.com", "/notorganic/callback", undefined]) expect(safeAuthorizationReturnTo(path)).toBe("/pricing");
	});
	it("returns to a room invitation only when the value is app-local", () => {
		const invite = "/rooms/join/AbC_123-token";
		expect(safeAuthorizationReturnTo(invite)).toBe(invite);
		expect(safeAuthorizationReturnTo(`${invite}?from=email`)).toBe(`${invite}?from=email`);
		for (const value of [
			`https://other.test${invite}`, `https://chat.keating.help${invite}`, `//other.test${invite}`,
			`/\\other.test${invite}`, `\\\\other.test${invite}`, `/\t/other.test${invite}`, "javascript:alert(1)", `javascript:${invite}`,
			"/%2F%2Fother.test/rooms/join/token", "/rooms%2Fjoin%2Ftoken", "/rooms/join%2Ftoken", "/rooms/join/%2F%2Fother.test",
			"/rooms/join/token%2F..%2F..", "/rooms/join/token%5Cother", "/rooms/join/../token", "/rooms/join/%2e%2e",
			"/rooms/", "/rooms/room-id", "/rooms/join", "/rooms/join/", "/rooms/join/token/extra", invite.slice(1),
		]) expect([value, safeAuthorizationReturnTo(value)]).toEqual([value, "/pricing"]);
	});

	const roomPages = ["/rooms", "/rooms/room_0123456789abcdef0123456789abcdef"];

	it("returns to the room library and a room workspace only when the value is app-local", () => {
		for (const page of roomPages) {
			expect(safeAuthorizationReturnTo(page)).toBe(page);
			expect(safeAuthorizationReturnTo(`${page}?from=email`)).toBe(`${page}?from=email`);
			for (const value of [
				`https://other.test${page}`, `https://chat.keating.help${page}`, `//other.test${page}`, `/\\other.test${page}`,
				`/\t/other.test${page}`, `javascript:${page}`, `${page}/extra`, `${page}%2F..`, page.slice(1),
			]) expect([value, safeAuthorizationReturnTo(value)]).toEqual([value, "/pricing"]);
		}
	});

	it.each(roomPages)("carries %s through sign-in and back", async (page) => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const authorize = new URL(await client.authorizationUrl(page));
		expect(authorize.searchParams.getAll("return_to")).toEqual([page]);
		const session = await client.completeAuthorization(callback(authorize.toString()));
		expect(safeAuthorizationReturnTo(session.returnTo)).toBe(page);
	});

	it("keeps duplicate room return values on the existing invite fallbacks", () => {
		const invite = "/rooms/join/AbC_123-token";
		const entry = (...returns: string[]) => {
			const search = new URLSearchParams({ invite: "fixture" });
			for (const value of returns) search.append("returnTo", value);
			return inviteEntry(search, { invite: "fixture", returnTo: "/chat?session=pending" });
		};
		expect(entry(invite)?.returnTo).toBe(invite);
		for (const returns of [[invite, invite], [invite, "https://other.test"], ["//other.test", invite], [invite, "/rooms/join/another"]]) {
			expect(entry(...returns)?.returnTo).toBeUndefined();
			const failed = new URLSearchParams({ confirmation_error: "invite_expired" });
			for (const value of returns) failed.append("returnTo", value);
			expect(confirmationInviteFailure(failed)?.continuation.returnTo).toBe("/chat");
		}
	});

	it("carries a room invitation through sign-in and back", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const invite = "/rooms/join/AbC_123-token";
		const authorize = new URL(await client.authorizationUrl(invite));
		expect(authorize.searchParams.getAll("return_to")).toEqual([invite]);
		const session = await client.completeAuthorization(callback(authorize.toString()));
		expect(safeAuthorizationReturnTo(session.returnTo)).toBe(invite);
	});

	it("requires explicit public-client deployment configuration", () => {
		expect(publicClientConfig({})).toBeNull();
		expect(publicClientConfig({ VITE_NOTORGANIC_PUBLIC_ISSUER: "https://provider.test/", VITE_NOTORGANIC_AUTHORIZATION_URL: "https://portal.test/authorize", VITE_NOTORGANIC_CLIENT_ID: "https://keating.test/client", VITE_NOTORGANIC_REDIRECT_URI: "https://keating.test/notorganic/callback" })).toMatchObject({
			issuer: "https://provider.test",
			scope: "wallet:read usage:read billing:checkout web:search web:fetch infer:image infer:text realtime:connect extraction:run sync:key:read sync:read sync:write",
		});
		expect(publicClientMaxCostMicrousd({})).toBe(100_000);
		expect(() => publicClientMaxCostMicrousd({ VITE_NOTORGANIC_MAX_COST_MICROUSD: "0" })).toThrow("positive integer");
	});

	it("uses the actual browser origin for local and hosted public callbacks", () => {
		const env = {
			VITE_NOTORGANIC_ENABLED: "true",
			VITE_NOTORGANIC_PUBLIC_ISSUER: "https://api.notorganic.info",
			VITE_NOTORGANIC_AUTHORIZATION_URL: "https://id.notorganic.info/authorize",
			VITE_NOTORGANIC_CLIENT_ID: "",
			VITE_NOTORGANIC_REDIRECT_URI: "",
		};
		for (const origin of ["http://localhost:3000", "http://127.0.0.1:4321", "http://[::1]:3000", "https://keating.help", "https://chat.keating.help"]) {
			expect(publicClientConfig(env, origin)).toMatchObject({ clientId: origin, redirectUri: `${origin}/notorganic/callback` });
		}
		for (const origin of ["http://example.com", "file://", "null", "not a URL"]) {
			expect(publicClientConfig(env, origin)).toBeNull();
		}
		expect(publicClientConfig({ ...env, VITE_NOTORGANIC_ENABLED: "false" }, "http://localhost:3000")).toMatchObject({
			clientId: "http://localhost:3000",
			redirectUri: "http://localhost:3000/notorganic/callback",
		});
		expect(publicClientConfig({}, "http://localhost:3000")).toBeNull();
	});

	it("approves selected models once despite a legacy deployment scope and retains earlier model grants", async () => {
		installBrowser();
		const appConfig = publicClientConfig({
			VITE_NOTORGANIC_PUBLIC_ISSUER: config.issuer,
			VITE_NOTORGANIC_AUTHORIZATION_URL: config.authorizationUrl,
			VITE_NOTORGANIC_SCOPE: "wallet:read infer:balanced infer:gpt-6.1-sol web:search web:fetch",
		}, "https://chat.keating.help", false)!;
		let approvedScope = "wallet:read infer:balanced web:search web:fetch";
		const client = new NotOrganicPublicClient(appConfig, stubFetch(async () => Response.json({
			access_token: "model-access", token_type: "DPoP", email_verified: true, expires_in: 300, scope: approvedScope,
		})));
		localStorage.setItem("keating.notorganic.session", JSON.stringify({ accessToken: "previous-access", expiresAt: Date.now() + 300_000, scope: approvedScope }));
		for (const model of [NOTORGANIC_DEFAULT_MODEL, NOTORGANIC_SOL_MODEL]) {
			const authorize = new URL(await client.authorizationUrl("/chat", notOrganicModelScopes(model)));
			approvedScope = authorize.searchParams.get("scope")!;
			expect(approvedScope.split(" ")).toContain("infer:text");
			expect(approvedScope.split(" ")).not.toContain("infer:flint");
			expect(authorize.searchParams.has("prompt")).toBe(false);
			await client.completeAuthorization(callback(authorize.toString(), `code-${model.id}`));
			expect(notOrganicModelNeedsConsent(model, client.getSession())).toBe(false);
		}
		expect(notOrganicModelNeedsConsent(NOTORGANIC_DEFAULT_MODEL, client.getSession())).toBe(false);
		expect(appConfig.scope).not.toContain("infer:text");
	});

	it("reports omitted selected-model consent instead of completing another unusable connection", async () => {
		installBrowser();
		const previous = { accessToken: "previous-access", expiresAt: Date.now() + 300_000, scope: "wallet:read" };
		localStorage.setItem("keating.notorganic.session", JSON.stringify(previous));
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const search = callback(await client.authorizationUrl("/chat", notOrganicModelScopes(NOTORGANIC_DEFAULT_MODEL)));
		await expect(client.completeAuthorization(search)).rejects.toThrow("did not approve access to the selected model");
		expect(client.getSession()).toEqual(previous);
	});

	it("keeps first-party browser authorization on its origin despite legacy deployment pins", () => {
		for (const pinnedOrigin of ["https://keating.help", "https://chat.keating.help"]) {
			const env = {
				VITE_NOTORGANIC_PUBLIC_ISSUER: "https://api.notorganic.info",
				VITE_NOTORGANIC_AUTHORIZATION_URL: "https://id.notorganic.info/authorize",
				VITE_NOTORGANIC_CLIENT_ID: pinnedOrigin,
				VITE_NOTORGANIC_REDIRECT_URI: `${pinnedOrigin}/notorganic/callback`,
			};
			for (const origin of ["https://keating.help", "https://chat.keating.help"]) {
				expect(publicClientConfig(env, origin, false)).toMatchObject({ clientId: origin, redirectUri: `${origin}/notorganic/callback` });
			}
			expect(publicClientConfig(env, "http://127.0.0.1:5173", true)).toMatchObject({
				clientId: "http://127.0.0.1:53693", redirectUri: "http://127.0.0.1:53693/notorganic/callback",
			});
		}
	});

	it("returns a successful app-root sign-in to the same origin with its session intact", async () => {
		installBrowser();
		const origin = "https://chat.keating.help";
		const appConfig = publicClientConfig({
			VITE_NOTORGANIC_PUBLIC_ISSUER: "https://provider.test",
			VITE_NOTORGANIC_AUTHORIZATION_URL: "https://portal.test/authorize",
			VITE_NOTORGANIC_CLIENT_ID: "https://keating.help",
			VITE_NOTORGANIC_REDIRECT_URI: "https://keating.help/notorganic/callback",
		}, origin, false)!;
		const client = new NotOrganicPublicClient(appConfig, stubFetch(async (_input, init) => {
			expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: origin, redirect_uri: `${origin}/notorganic/callback` });
			return deviceToken("app-access", "app-refresh");
		}));
		const authorize = new URL(await client.authorizationUrl("/?session=learner-session"));
		expect(new URL(authorize.searchParams.get("redirect_uri")!).origin).toBe(origin);
		const session = await client.completeAuthorization(callback(authorize.toString()));
		expect(new URL(safeAuthorizationReturnTo(session.returnTo), origin).href).toBe(`${origin}/?session=learner-session`);
		expect(new NotOrganicPublicClient(appConfig).getSession()).toMatchObject({ accessToken: "app-access", refreshToken: "app-refresh" });
	});

	it("uses a state-bound PKCE handoff and exchanges it with a DPoP public key", async () => {
		installBrowser();
		let exchange: Record<string, unknown> | undefined;
		let checkoutHeaders: Headers | undefined;
		const client = new NotOrganicPublicClient({ issuer: "https://provider.test", authorizationUrl: "https://portal.test/authorize", clientId: "https://keating.test/client", redirectUri: "https://keating.test/notorganic/callback", scope: "wallet:read" }, (async (input, init) => {
			if (String(input).endsWith("/v1/public/token")) {
				exchange = JSON.parse(String(init?.body));
				return Response.json({ access_token: "short-lived", token_type: "DPoP", email_verified: true, expires_in: 300, scope: "wallet:read" });
			}
			const headers = new Headers(init?.headers);
			if (init?.method === "POST") checkoutHeaders = headers;
			expect(headers.get("authorization")).toBe("DPoP short-lived");
			expect(headers.get("dpop")).toContain(".");
			return Response.json({ balance_microusd: 500_000 });
		}) as typeof fetch);
		const authorize = new URL(await client.authorizationUrl("/chat"));
		expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
		expect(authorize.searchParams.get("code_challenge")).toBeTruthy();
		await expect(client.completeAuthorization(new URLSearchParams({ code: "one-time-code", state: "wrong" }))).rejects.toThrow("could not be verified");
		const session = await client.completeAuthorization(new URLSearchParams({ code: "one-time-code", state: authorize.searchParams.get("state")! }));
		expect(session.accessToken).toBe("short-lived");
		expect(session.returnTo).toBe("/chat");
		expect(exchange).toMatchObject({ code: "one-time-code", client_id: "https://keating.test/client", dpop_jwk: { kty: "EC", crv: "P-256" } });
		expect(exchange?.code_verifier).toBeTypeOf("string");
		const wallet = await client.request("/v1/wallet");
		expect(wallet.ok).toBe(true);
		const headers = await client.headersFor("POST", "https://provider.test/v1/chat/completions");
		expect(headers.get("authorization")).toBe("DPoP short-lived");
		expect(headers.get("dpop")).toContain(".");
		await client.request("/v1/billing/checkout", { method: "POST", body: "{}" });
		expect(checkoutHeaders?.get("idempotency-key")).toMatch(/^keating_/);
	});

	it("shares duplicate callbacks across remounted clients and reuses only a matching completed callback", async () => {
		installBrowser();
		let exchanges = 0;
		const fetcher = stubFetch(async () => { exchanges++; return successToken(); });
		const first = new NotOrganicPublicClient(config, fetcher);
		const search = callback(await first.authorizationUrl("/chat"));
		const second = new NotOrganicPublicClient(config, fetcher);
		const sessions = await Promise.all([first.completeAuthorization(search), second.completeAuthorization(search)]);
		expect(exchanges).toBe(1);
		expect(sessions[0]).toEqual(sessions[1]);
		const reloaded = new NotOrganicPublicClient(config, fetcher);
		expect(await reloaded.completeAuthorization(search)).toEqual(sessions[0]);
		expect(exchanges).toBe(1);
		await expect(reloaded.completeAuthorization(new URLSearchParams({ code: "different-code", state: search.get("state")! }))).rejects.toThrow("could not be verified");
		await expect(reloaded.completeAuthorization(new URLSearchParams({ code: search.get("code")!, state: "different-state" }))).rejects.toThrow("could not be verified");
	});

	it("carries the invite and return destination through callback failure and new-tab authorization", async () => {
		installBrowser();
		let exchanges = 0;
		const token = stubFetch(async () => {
			exchanges++;
			return inviteToken({ email_verified: true });
		});
		const client = new NotOrganicPublicClient(config, token);
		const initial = new URL(await client.authorizationUrl("/chat?from=invite", ["wallet:read"], { invite: "fixture-invite", signup: true }));
		expect(initial.searchParams.get("app")).toEqual("keating");
		expect(initial.searchParams.get("prompt")).toEqual("create");
		expect(initial.searchParams.get("invite")).toEqual("fixture-invite");
		expect(initial.searchParams.get("scope")?.split(" ")).toEqual(inviteScopes);
		expect(initial.searchParams.get("return_to")).toBe("https://keating.test/notorganic/callback?returnTo=%2Fchat%3Ffrom%3Dinvite");
		const error = new URLSearchParams({ state: initial.searchParams.get("state")!, error: "email_not_verified",
			error_description: "Confirm your email to get started.", resendUrl: "/confirm/resend" });
		await expect(client.completeAuthorization(error)).rejects.toMatchObject({
			code: "email_not_verified", message: "Confirm your email to get started.",
			continuation: { invite: "fixture-invite", returnTo: "/chat?from=invite", requiredScopes: inviteScopes },
			recovery: { resendUrl: "https://portal.test/confirm/resend" },
		});
		await expect(client.completeAuthorization(callback(initial.href))).rejects.toThrow("could not be verified");
		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: new MemoryStorage() });
		await expect(client.completeAuthorization(callback(initial.href))).rejects.toThrow("could not be verified");
		const resumed = new URL(await client.authorizationUrl("/chat?from=invite", ["wallet:read"], { invite: "fixture-invite", afterConfirmation: true }));
		expect(resumed.searchParams.get("state")).not.toEqual(initial.searchParams.get("state"));
		expect(resumed.searchParams.get("code_challenge")).not.toEqual(initial.searchParams.get("code_challenge"));
		expect(resumed.searchParams.has("prompt")).toBe(false);
		expect(resumed.searchParams.get("invite")).toEqual("fixture-invite");
		const returned = callback(resumed.href);
		expect((await client.completeAuthorization(returned)).returnTo).toEqual("/chat?from=invite");
		expect((await client.completeAuthorization(returned)).returnTo).toEqual("/chat?from=invite");
		expect(exchanges).toBe(1);
	});

	it("does not save an invite token missing lesson grants even when authority verifies the email", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => inviteToken({ email_verified: true, scope: "wallet:read infer:text" })));
		const authorize = await client.authorizationUrl("/chat", [], { invite: "fixture-invite" });
		await expect(client.completeAuthorization(callback(authorize))).rejects.toThrow("could not authorize Keating lesson access");
		expect(client.getSession()).toBeNull();
	});

	it("keeps token verification, wallet and provider failures separate and writes no session", async () => {
		for (const [status, code, category] of [
			[403, "email_not_verified", "verification"],
			[503, "verification_unknown", "readiness"],
			[410, "invite_expired", "invite"],
			[402, "insufficient_funds", "wallet"],
			[502, "provider_billing_error", "provider_billing"],
		] as const) {
			installBrowser();
			const client = new NotOrganicPublicClient(config, stubFetch(async () => Response.json({
				error: { code, category, supportId: "sup_fixture" }, code,
			}, { status })));
			const authorize = await client.authorizationUrl("/chat?from=invite", [], { invite: "fixture-invite" });
			await expect(client.completeAuthorization(callback(authorize))).rejects.toMatchObject({
				code, supportId: "sup_fixture", continuation: { returnTo: "/chat?from=invite", ...(category === "invite" ? {} : { invite: "fixture-invite" }) },
			});
			expect(client.getSession()).toBeNull();
		}
	});


	it.each(["callback", "token", "verified"] as const)("retires an invite across Back and a new tab after %s", async source => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => {
			exchanges++;
			return source === "verified" ? inviteToken({ email_verified: true })
				: Response.json({ code: "invite_expired" }, { status: 410 });
		}));
		const invite = "confidential-invite-fixture";
		const authorize = await client.authorizationUrl("/chat?lesson=kept", [], { invite });
		const returned = callback(authorize);
		if (source === "callback") {
			returned.delete("code");
			returned.set("error", "invite_expired");
		}
		if (source === "verified") await client.completeAuthorization(returned);
		else {
			await expect(client.completeAuthorization(returned)).rejects.toMatchObject({ code: "invite_expired", continuation: { returnTo: "/chat?lesson=kept" } });
			await expect(client.completeAuthorization(callback(authorize, "late-code"))).rejects.toThrow("could not be verified");
		}
		expect(client.pendingInvite()).toBeUndefined();
		const retirement = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
			.find(key => key.startsWith("keating.notorganic.invite-retirements:"))!;
		expect(retirement).toMatch(/^keating\.notorganic\.invite-retirements:[\w-]{43}$/);
		expect(retirement).not.toContain(invite);
		expect(localStorage.getItem(retirement)).toBe(source === "verified" ? "redeemed" : "invite_expired");
		Object.defineProperty(globalThis, "sessionStorage", { configurable: true, writable: true, value: new MemoryStorage() });
		await expect(client.authorizationUrl("/chat", [], { invite })).rejects.toMatchObject({
			code: source === "verified" ? "invite_already_redeemed" : "invite_expired",
		});
		expect(exchanges).toBe(source === "callback" ? 0 : 1);
	});

	it.each(["callback", "token", "verified"] as const)("keeps the sign-in outcome when optional invite storage rejects writes: %s", async source => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => {
			exchanges++;
			return source === "verified" ? inviteToken({ email_verified: true })
				: Response.json({ error: { code: "invite_expired", supportId: "storage_refusal" } }, { status: 410 });
		}));
		const invite = "fixture-storage-refusal";
		const authorize = await client.authorizationUrl("/chat?lesson=kept", [], { invite });
		const persistence = localStorage.setItem.bind(localStorage);
		localStorage.setItem = (key, value) => {
			if (key.startsWith("keating.notorganic.invite-retirements")) throw new DOMException("Storage blocked", "QuotaExceededError");
			persistence(key, value);
		};
		const remove = sessionStorage.removeItem.bind(sessionStorage);
		sessionStorage.removeItem = key => {
			if (key === "keating.notorganic.invite-intent") throw new DOMException("Storage blocked", "SecurityError");
			remove(key);
		};
		const returned = callback(authorize);
		if (source === "callback") {
			returned.delete("code");
			returned.set("error", "invite_expired");
			returned.set("support_id", "storage_refusal");
		}
		if (source === "verified") {
			const session = await client.completeAuthorization(returned);
			expect(client.getSession()?.id).toBe(session.id);
			expect(session.returnTo).toBe("/chat?lesson=kept");
		} else {
			await expect(client.completeAuthorization(returned)).rejects.toMatchObject({ code: "invite_expired", supportId: "storage_refusal" });
			await expect(client.completeAuthorization(callback(authorize, "late-code"))).rejects.toThrow("could not be verified");
		}
		expect(client.pendingInvite()).toBeUndefined();
		await expect(client.authorizationUrl("/chat", [], { invite })).rejects.toMatchObject({
			code: source === "verified" ? "invite_already_redeemed" : "invite_expired",
		});
		expect(exchanges).toBe(source === "callback" ? 0 : 1);
	});

	it("can restart a held invite after PKCE expires without accepting the old code", async () => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => {
			exchanges++;
			return inviteToken({ email_verified: true });
		}));
		const invite = "fixture-confirmed-after-ten-minutes";
		const target = "/chat?lesson=long-confirmation";
		const url = await client.authorizationUrl(target, [], { invite, afterConfirmation: true });
		const returned = callback(url);
		const now = Date.now;
		Date.now = () => now() + 11 * 60_000;
		try {
			await expect(client.completeAuthorization(returned)).rejects.toThrow("could not be verified");
			const next = client.retryAuthorizationContinuation(returned);
			expect(next).toMatchObject({ invite, returnTo: target, afterConfirmation: true });
			const restarted = new URL(await client.authorizationUrl(next!.returnTo, next!.requiredScopes, next));
			expect(restarted.searchParams.get("invite")).toBe(invite);
			expect(restarted.searchParams.get("state")).not.toBe(returned.get("state"));
			expect(restarted.searchParams.get("code_challenge")).not.toBe(new URL(url).searchParams.get("code_challenge"));
			expect(exchanges).toBe(0);
		} finally { Date.now = now; }
	});

	it.each([undefined, false])("refuses an issued invite token with email_verified=%s without consulting account timestamps", async email_verified => {
		installBrowser();
		const requests: string[] = [];
		const client = new NotOrganicPublicClient(config, stubFetch(async input => {
			requests.push(String(input));
			return inviteToken({ email_verified });
		}));
		const authorize = await client.authorizationUrl("/chat", [], { invite: "fixture-invite" });
		await expect(client.completeAuthorization(callback(authorize))).rejects.toMatchObject({
			code: "verification_unknown", message: "Not Organic couldn’t verify your sign-in. Try again in a moment.",
		});
		expect(client.getSession()).toBeNull();
		expect(requests).toEqual([`${config.issuer}/v1/public/token`]);
	});

	it("does not let an account response without verification fields alter the issued proof", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async (input, init) => {
			if (String(input).endsWith("/v1/public/token")) return inviteToken({ email_verified: true });
			const headers = new Headers(init?.headers);
			expect(headers.get("authorization")).toBe("DPoP short-lived");
			expect(proofClaims(headers.get("dpop"))).toMatchObject({ htm: "GET", htu: `${config.issuer}/v1/account` });
			return Response.json({ account: { id: "fixture", emailCheckedAt: Date.now() } });
		}));
		const authorize = await client.authorizationUrl("/chat", [], { invite: "fixture-invite" });
		await client.completeAuthorization(callback(authorize));
		expect(await (await client.request("/v1/account")).json()).toMatchObject({ account: { id: "fixture" } });
		expect(client.getSession()?.accessToken).toBe("short-lived");
	});

	it.each([
		["missing proof", { email_verified: undefined }],
		["invalid token lifetime with a proof", { expires_in: 0 }],
		["malformed rotated device token", { refresh_expires_in: 0 }],
		["empty success", null],
	] as const)("blocks renewal across reads and reconnects after %s", async (_case, payload) => {
		installBrowser();
		let renewals = 0;
		let signIns = 0;
		let authorizedReads = 0;
		const fetcher = stubFetch(async input => {
			const path = new URL(String(input)).pathname;
			if (path === "/v1/public/token") return deviceToken(`verified-access-${++signIns}`, `verified-refresh-${signIns}`);
			if (path === "/v1/public/device/token") {
				renewals++;
				return Response.json(payload && { ...await deviceToken("unproven-access", "unproven-refresh").json(), ...payload }, {
					headers: { "x-notorganic-support-id": "fixture_recovery" },
				});
			}
			if (path === "/v1/account" || path === "/v1/wallet") {
				authorizedReads++;
				return Response.json({ account: { id: "fixture" } });
			}
			throw new Error(`Unexpected path ${path}`);
		});
		const client = new NotOrganicPublicClient(config, fetcher);
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		expireAccess();
		const failed = { code: "verification_unknown", supportId: "fixture_recovery" };
		await expect(client.request("/v1/account")).rejects.toMatchObject(failed);
		const reopened = new NotOrganicPublicClient(config, fetcher);
		await expect(reopened.request("/v1/wallet")).rejects.toMatchObject(failed);
		await expect(reopened.headersFor("POST", `${config.issuer}/v1/responses`)).rejects.toMatchObject(failed);
		expect(reopened.getSession()).toBeNull();
		expect(localStorage.getItem("keating.notorganic.session")).not.toContain("-refresh");
		expect(localStorage.getItem("keating.notorganic.session")).not.toContain("-access");
		expect(renewals).toBe(1);
		expect(authorizedReads).toBe(0);
		await reopened.completeAuthorization(callback(await reopened.authorizationUrl("/chat")));
		expect(reopened.getSession()?.accessToken).toBe("verified-access-2");
		expect((await reopened.request("/v1/account")).ok).toBe(true);
		expect(authorizedReads).toBe(1);
	});


	it.each(["normal storage", "write blocked", "write and removal blocked"] as const)("preserves the first tutor failure and its owner in %s", async storageState => {
		installBrowser();
		let renewals = 0;
		let tutorRequests = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async input => {
			const path = new URL(String(input)).pathname;
			if (path === "/v1/public/token") return deviceToken("proven-access", "proven-refresh");
			if (path === "/v1/public/device/token") {
				renewals++;
				return Response.json({ ...await deviceToken("unproven-access", "unproven-refresh").json(), email_verified: undefined }, {
					headers: { "x-notorganic-support-id": "first_failure" },
				});
			}
			throw new Error(`Unexpected path ${path}`);
		}));
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		expireAccess();
		const owner = client.turnOwner();
		expect(owner).toBeTruthy();
		const storage = localStorage;
		const removeItem = storage.removeItem.bind(storage);
		if (storageState !== "normal storage") {
			storage.setItem = () => { throw new DOMException("Fixture storage quota", "QuotaExceededError"); };
			if (storageState === "write and removal blocked") storage.removeItem = () => { throw new DOMException("Fixture storage is read-only", "SecurityError"); };
		}
		const learner = { role: "user", content: "Could you explain equivalent fractions?", timestamp: 42 } as const;
		const draft = withTeachingDraftGate(async () => {
			await client.headersFor("POST", `${config.issuer}/v1/responses`);
			tutorRequests++;
			throw new Error("Inference was unexpectedly authorized.");
		}, {
			sessionId: "unproven-tutor", basePrompt: () => "Teach clearly.", makeCaller: () => async request => answerDraftGateReview(request),
			triage: false, maxAttempts: 1,
			requestIdentity: () => JSON.stringify([learner.timestamp, client.turnOwner()]),
		});
		const stream = await draft(NOTORGANIC_DEFAULT_MODEL, { systemPrompt: "Teach clearly.", messages: [learner] });
		const result = await stream.result();
		expect(result.stopReason).toBe("error");
		expect(readHostedFailure(result.errorMessage)).toMatchObject({ code: "verification_proof_missing", supportId: "first_failure" });
		expect(client.getSession()).toBeNull();
		expect(renewals).toBe(1);
		expect(tutorRequests).toBe(0);
		expect(client.turnOwner()).toBe(owner);
		await expect(client.request("/v1/wallet")).rejects.toMatchObject({ code: "verification_unknown", supportId: "first_failure" });
		expect(renewals).toBe(1);
		storage.removeItem = removeItem;
		await client.signOut();
		expect(client.turnOwner()).toBeNull();
		expect(await client.activeSession()).toBeNull();
	});

	it.each(["issuer", "clientId", "redirectUri"] as const)("binds the callback to its original %s without consuming the valid transaction", async (field) => {
		installBrowser();
		let exchanges = 0;
		const fetcher = stubFetch(async () => { exchanges++; return successToken(); });
		const client = new NotOrganicPublicClient(config, fetcher);
		const search = callback(await client.authorizationUrl());
		const changed = new NotOrganicPublicClient({ ...config, [field]: "https://different.test" }, fetcher);
		await expect(changed.completeAuthorization(search)).rejects.toThrow("could not be verified");
		expect(exchanges).toBe(0);
		await expect(client.completeAuthorization(search)).resolves.toMatchObject({ accessToken: "short-lived" });
		expect(exchanges).toBe(1);
	});

	it.each([Date.now() - 10 * 60_000, Date.now() + 60_000, "invalid", null])("rejects expired or invalid transaction timestamps: %j", async (createdAt) => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => { exchanges++; return successToken(); }));
		const search = callback(await client.authorizationUrl());
		const transaction = JSON.parse(sessionStorage.getItem("keating.notorganic.authorization")!);
		sessionStorage.setItem("keating.notorganic.authorization", JSON.stringify({ ...transaction, createdAt }));
		await expect(client.completeAuthorization(search)).rejects.toThrow("could not be verified");
		expect(exchanges).toBe(0);
	});

	it("does not accept a callback in a new tab without a locally stored transaction", async () => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => { exchanges++; return successToken(); }));
		const search = callback(await client.authorizationUrl());
		sessionStorage.clear();
		await expect(client.completeAuthorization(search)).rejects.toThrow("Return to the browser tab where you started signing in");
		expect(exchanges).toBe(0);
	});

	it("keeps the verified transaction for retry after a transient exchange failure", async () => {
		installBrowser();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => {
			if (++exchanges === 1) throw new Error("Network unavailable");
			return successToken();
		}));
		const search = callback(await client.authorizationUrl());
		await expect(client.completeAuthorization(search)).rejects.toMatchObject({
			code: "connection_failed", message: "Not Organic could not finish sign-in. Check your connection and try again.",
		});
		await expect(client.completeAuthorization(search)).resolves.toMatchObject({ accessToken: "short-lived" });
		expect(exchanges).toBe(2);
	});


	it("keeps the held confirmation and destination through missing code and unrelated Settings entry", async () => {
		installBrowser();
		const invite = "fixture-confirmed";
		const client = new NotOrganicPublicClient(config, stubFetch(async () => inviteToken({ email_verified: true })));
		const initial = new URL(await client.authorizationUrl("/chat?lesson=preserved", [], { invite, afterConfirmation: true }));
		await expect(client.completeAuthorization(new URLSearchParams({ state: initial.searchParams.get("state")! }))).rejects.toMatchObject({
			code: "connection_failed", continuation: { invite, returnTo: "/chat?lesson=preserved", afterConfirmation: true },
		});
		expect(client.retryAuthorizationContinuation(initial.searchParams)).toMatchObject({ invite, returnTo: "/chat?lesson=preserved" });
		await client.authorizationUrl("/settings");
		expect(client.retryAuthorizationContinuation(initial.searchParams)).toBeUndefined();
		const held = client.pendingInvite();
		expect(held).toEqual({ invite, returnTo: "/chat?lesson=preserved", afterConfirmation: true });
		const reopened = await client.authorizationUrl(held!.returnTo, [], held);
		expect(new URL(reopened).searchParams.get("state")).not.toBe(initial.searchParams.get("state"));
		expect(client.retryAuthorizationContinuation(new URL(reopened).searchParams)).toMatchObject({ invite, returnTo: "/chat?lesson=preserved" });
		await expect(client.completeAuthorization(callback(reopened))).resolves.toMatchObject({ returnTo: "/chat?lesson=preserved" });
		expect(client.pendingInvite()).toBeUndefined();
	});


	it("does not reuse a mounted callback continuation after clearing browser storage", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => { throw new Error("Offline fixture"); }));
		const returned = callback(await client.authorizationUrl("/chat?lesson=private", [], { invite: "fixture-held" }));
		await expect(client.completeAuthorization(returned)).rejects.toMatchObject({ code: "connection_failed" });
		expect(client.retryAuthorizationContinuation(returned)?.invite).toBe("fixture-held");
		sessionStorage.clear();
		localStorage.clear();
		expect(client.retryAuthorizationContinuation(returned)).toBeUndefined();
		expect(client.pendingInvite()).toBeUndefined();
	});

	it("cannot restore a signed-out session using a completed callback", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const search = callback(await client.authorizationUrl());
		await client.completeAuthorization(search);
		await client.signOut();
		await expect(client.completeAuthorization(search)).rejects.toThrow("could not be verified");
		expect(client.getSession()).toBeNull();
	});

	it("chooses an account for a fresh login and after sign-out, but reuses a connected account for extra scopes", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const first = await client.authorizationUrl("/chat");
		expect(new URL(first).searchParams.get("prompt")).toBe("select_account");
		await client.completeAuthorization(callback(first));
		expect(new URL(await client.authorizationUrl("/chat?settings=judgement")).searchParams.has("prompt")).toBe(false);
		await client.signOut();
		const next = new URL(await new NotOrganicPublicClient(config).authorizationUrl("/chat"));
		expect(next.searchParams.get("prompt")).toBe("select_account");
		expect(next.searchParams.get("state")).not.toBe(new URL(first).searchParams.get("state"));
	});

	it("expires completion receipts even while the provider session remains valid", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => successToken()));
		const search = callback(await client.authorizationUrl());
		await client.completeAuthorization(search);
		const receipt = JSON.parse(sessionStorage.getItem("keating.notorganic.authorization-completed")!);
		sessionStorage.setItem("keating.notorganic.authorization-completed", JSON.stringify({ ...receipt, createdAt: Date.now() - 10 * 60_000 }));
		await expect(client.completeAuthorization(search)).rejects.toThrow("could not be verified");
		expect(client.getSession()).not.toBeNull();
	});

	it("does not let an old exchange consume a newer login or establish its session", async () => {
		installBrowser();
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let exchanges = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async () => {
			if (++exchanges === 1) { started.resolve(); await release.promise; }
			return successToken();
		}));
		const first = client.completeAuthorization(callback(await client.authorizationUrl()));
		await started.promise;
		const newer = callback(await client.authorizationUrl());
		release.resolve();
		await expect(first).rejects.toThrow("could not be verified");
		expect(client.getSession()).toBeNull();
		await expect(client.completeAuthorization(newer)).resolves.toMatchObject({ accessToken: "short-lived" });
		expect(exchanges).toBe(2);
	});

	it.each([false, true])("calls native fetch with its browser receiver, explicitly injected: %s", async (explicit) => {
		installBrowser();
		const originalFetch = globalThis.fetch;
		const calls: string[] = [];
		globalThis.fetch = Object.assign(async function(this: typeof globalThis, ...args: Parameters<typeof fetch>) {
			expect(this).toBe(globalThis);
			calls.push(String(args[0]));
			return String(args[0]).endsWith("/v1/public/token") ? successToken() : Response.json({ balance_microusd: 10 });
		}, { preconnect: originalFetch.preconnect });
		try {
			const client = explicit ? new NotOrganicPublicClient(config, globalThis.fetch) : new NotOrganicPublicClient(config);
			await client.completeAuthorization(callback(await client.authorizationUrl()));
			expect(await (await client.request("/v1/wallet")).json()).toEqual({ balance_microusd: 10 });
			expect(calls).toEqual(["https://provider.test/v1/public/token", "https://provider.test/v1/wallet"]);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
	it("renews an expired access token through the device session instead of asking to sign in", async () => {
		installBrowser();
		const calls: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
		let refreshes = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async (input, init) => {
			const url = String(input);
			calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {}, headers: new Headers(init?.headers) });
			if (url.endsWith("/v1/public/token")) return deviceToken("access-1", "refresh-1");
			if (url.endsWith("/v1/public/device/token")) { refreshes++; return deviceToken("access-2", "refresh-2"); }
			return Response.json({ ok: true });
		}) as typeof fetch);
		const signedIn = await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		expect(calls[0]!.body).toMatchObject({ device_session: true, device_name: "Keating web" });
		// The session outlives the tab that signed in.
		sessionStorage.clear();
		expireAccess();
		expect(client.getSession()).not.toBeNull();
		await Promise.all([client.request("/v1/wallet"), client.request("/v1/wallet")]);
		expect(refreshes).toBe(1);
		const refresh = calls.find(call => call.url.endsWith("/v1/public/device/token"))!;
		expect(refresh.body).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1" });
		expect(proofClaims(refresh.headers.get("dpop"))).toMatchObject({ htm: "POST", htu: "https://provider.test/v1/public/device/token", ath: await sha256("refresh-1") });
		expect(calls.filter(call => call.url.endsWith("/v1/wallet")).map(call => call.headers.get("authorization"))).toEqual(["DPoP access-2", "DPoP access-2"]);
		const renewed = client.getSession()!;
		expect(renewed).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2", id: signedIn.id });
		expect(renewed.returnTo).toBeUndefined();
	});

	it("keeps a course invite destination out of the long-lived session, including one an earlier build saved (KQ-017)", async () => {
		installBrowser();
		const destination = "/courses/join/course-invite-fixture";
		const fetcher = stubFetch(async input => {
			const url = String(input);
			if (url.endsWith("/v1/public/token")) return deviceToken("access-1", "refresh-1");
			if (url.endsWith("/v1/public/device/token")) return deviceToken("access-2", "refresh-2");
			return Response.json({ ok: true });
		});
		const client = new NotOrganicPublicClient(config, fetcher);
		const search = callback(await client.authorizationUrl(destination));
		const stored = () => localStorage.getItem("keating.notorganic.session")!;
		// The callback still goes to the destination, and so does the same callback mounted again
		// in this document before the page leaves.
		const completed = await client.completeAuthorization(search);
		expect(completed.returnTo).toBe(destination);
		expect((await new NotOrganicPublicClient(config, fetcher).completeAuthorization(search)).returnTo).toBe(destination);
		expect(stored()).not.toContain("course-invite-fixture");
		// The callback page's last step sends the learner there and drops it from the tab's receipt.
		sessionStorage.setItem("keating.notorganic.sign-in-return.v1", JSON.stringify({ search: search.toString() }));
		sessionStorage.setItem("keating:notorganic-pending-chat-turn", JSON.stringify({ sessionId: "s1", timestamp: 1, ready: false }));
		const testGlobal = globalThis as { window?: unknown };
		const hadWindow = "window" in testGlobal;
		const previousWindow = testGlobal.window;
		testGlobal.window = { sessionStorage }; // the sign-in return module reads window.sessionStorage
		const went: Array<{ to: string; receipt: string | null; signInReturn: string | null; pendingTurn: string | null }> = [];
		try {
			leaveCompletedCallback(client, completed, to => went.push({
				to,
				receipt: sessionStorage.getItem("keating.notorganic.authorization-completed"),
				signInReturn: sessionStorage.getItem("keating.notorganic.sign-in-return.v1"),
				pendingTurn: sessionStorage.getItem("keating:notorganic-pending-chat-turn"),
			}));
		} finally {
			if (hadWindow) testGlobal.window = previousWindow;
			else delete testGlobal.window;
		}
		expect(went.map(call => call.to)).toEqual([destination]);
		expect(went[0]!.receipt).not.toBeNull();
		expect(went[0]!.receipt).not.toContain("course-invite-fixture");
		expect(went[0]!.signInReturn).toBeNull();
		expect(JSON.parse(went[0]!.pendingTurn!)).toMatchObject({ sessionId: "s1", ready: true });
		sessionStorage.removeItem("keating:notorganic-pending-chat-turn");
		expect(sessionStorage.getItem("keating.notorganic.authorization-completed")).not.toContain("course-invite-fixture");
		expect(JSON.parse(sessionStorage.getItem("keating.notorganic.authorization-completed")!)).toMatchObject({ state: search.get("state") });
		// Reopening the callback after that still finds the session, without the destination.
		expect((await new NotOrganicPublicClient(config, fetcher).completeAuthorization(search)).returnTo).toBeUndefined();
		// A session saved by an earlier build loses it when the session is next rewritten, here by a renewal.
		localStorage.setItem("keating.notorganic.session", JSON.stringify({ ...JSON.parse(stored()), returnTo: destination }));
		expireAccess();
		await client.request("/v1/wallet");
		expect(JSON.parse(stored())).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2" });
		expect(stored()).not.toContain("course-invite-fixture");
	});

	it("refreshes current capabilities once and adopts only the provider response", async () => {
    installBrowser();
    let refreshes = 0;
    const client = new NotOrganicPublicClient(config, stubFetch(async (input, init) => {
      if (String(input).endsWith("/v1/public/token")) return deviceToken("access-1", "refresh-1");
      refreshes++;
      expect(JSON.parse(String(init?.body))).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1" });
      return Response.json({ access_token: "migrated", token_type: "DPoP", email_verified: true, expires_in: 300, scope: "wallet:read infer:text", refresh_token: "refresh-2", refresh_expires_in: 86400 });
    }));
    await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
    const [a, b] = await Promise.all([client.activeSession({ refresh: true }), client.activeSession({ refresh: true })]);
    expect(refreshes).toBe(1);
    expect(a).toEqual(b);
    expect(a?.scope).toBe("wallet:read infer:text");
    expect(await client.activeSession()).toEqual(a);
    expect(refreshes).toBe(1);
  });

  it("never invents text permission when forced refresh retains the old grant", async () => {
    installBrowser();
    const client = new NotOrganicPublicClient(config, stubFetch(async input => String(input).endsWith("/v1/public/token")
      ? deviceToken("access-1", "refresh-1") : deviceToken("access-2", "refresh-2")));
    await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
    expect((await client.activeSession({ refresh: true }))?.scope).toBe("wallet:read");
  });

  it("does not upgrade narrow third-party configured scopes during authorization", async () => {
    installBrowser();
    const client = new NotOrganicPublicClient({ ...config, scope: "infer:balanced" });
    expect(new URL(await client.authorizationUrl("/chat")).searchParams.get("scope")).toBe("infer:balanced");
  });

  it("cannot restore a signed-out session after forced refresh finishes", async () => {
    installBrowser();
    let complete!: (value: Response) => void;
    let started!: () => void;
    const pending = new Promise<void>(resolve => { started = resolve; });
    const client = new NotOrganicPublicClient(config, stubFetch(async input => {
      if (String(input).endsWith("/v1/public/token")) return deviceToken("access-1", "refresh-1");
      if (String(input).endsWith("/v1/public/device/revoke")) return new Response(null, { status: 204 });
      started();
      return await new Promise<Response>(resolve => { complete = resolve; });
    }));
    await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
    const refreshing = client.activeSession({ refresh: true });
    await pending;
    await client.signOut();
    complete(Response.json({ access_token: "migrated", token_type: "DPoP", email_verified: true, expires_in: 300, scope: "infer:text", refresh_token: "refresh-2", refresh_expires_in: 86400 }));
    expect(await refreshing).toBeNull();
    expect(client.getSession()).toBeNull();
  });

	it("signs out when the provider rejects the device session", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async (input) =>
			String(input).endsWith("/v1/public/token") ? deviceToken("access-1", "refresh-1") : Response.json({ error: { code: "invalid_device_session" } }, { status: 401 })) as typeof fetch);
		await client.completeAuthorization(callback(await client.authorizationUrl()));
		expireAccess();
		await expect(client.headersFor("GET", "https://provider.test/v1/wallet")).rejects.toThrow("Connect your Not Organic account");
		expect(client.getSession()).toBeNull();
	});

	it("keeps the session through a transient renewal failure", async () => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async (input) =>
			String(input).endsWith("/v1/public/token") ? deviceToken("access-1", "refresh-1") : new Response("unavailable", { status: 503 })) as typeof fetch);
		await client.completeAuthorization(callback(await client.authorizationUrl()));
		expireAccess();
		await expect(client.activeSession()).rejects.toThrow("could not renew");
		expect(client.getSession()?.refreshToken).toBe("refresh-1");
	});

	it.each([[403, "email_not_verified"], [503, "verification_unknown"]] as const)("quarantines the session on a %i verification error during renewal", async (status, code) => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async input => String(input).endsWith("/v1/public/token")
			? deviceToken("access-1", "refresh-1")
			: Response.json({ error: { code } }, { status, headers: { "x-notorganic-support-id": "sup_fixture" } })));
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		await expect(client.activeSession({ refresh: true })).rejects.toMatchObject({
			code, supportId: "sup_fixture", continuation: { returnTo: "/chat" },
		});
		expect(client.getSession()).toBeNull();
		await expect(client.activeSession({ refresh: true })).rejects.toMatchObject({ code, supportId: "sup_fixture" });
	});


	it.each([[403, "email_not_verified"], [503, "verification_unknown"]] as const)("locks out a denied protected read without consuming its response: %i", async (status, code) => {
		installBrowser();
		let reads = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async input => {
			if (String(input).endsWith("/v1/public/token")) return deviceToken("verified-access", "verified-refresh");
			expect(String(input)).toBe(`${config.issuer}/v1/account`);
			reads++;
			return Response.json({ error: { code, supportId: "protected_read" } }, { status });
		}));
		const result = callback(await client.authorizationUrl("/chat"));
		await client.completeAuthorization(result);
		const denied = await client.request("/v1/account");
		expect(denied.status).toBe(status);
		expect(await denied.json()).toEqual({ error: { code, supportId: "protected_read" } });
		expect(client.getSession()).toBeNull();
		await expect(client.request("/v1/account")).rejects.toMatchObject({ code, supportId: "protected_read" });
		await expect(client.completeAuthorization(result)).rejects.toThrow("could not be verified");
		expect(reads).toBe(1);
	});

	it.each([
		[402, "email_not_verified"], [502, "verification_unknown"], [503, "provider_unavailable"],
	] as const)("keeps a verified session after unrelated inference failure %i / %s", async (status, code) => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => deviceToken("access-1", "refresh-1")));
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		const inference = `${config.issuer}/v1/responses`;
		const send = createNotOrganicInferenceFetch(client, inference, {
			idempotencyKey: "fixture-inference", maxCostMicrousd: 1000,
			fetch: stubFetch(async () => Response.json({ error: { code, message: "fixture failure" } }, { status })),
		});
		const response = await send(inference, { method: "POST", body: "{}" });
		expect(response.status).toBe(status);
		const classification = readHostedFailure((await response.json()).error.message);
		expect(classification?.code).not.toBe("email_not_verified");
		expect(classification?.code).not.toBe("verification_unknown");
		expect(client.getSession()?.accessToken).toBe("access-1");
		expect(await client.verificationRecovery()).toBeNull();
	});

	it.each([
		["tutor", 403, "email_not_verified"],
		["knowledge", 503, "verification_unknown"],
		["inference", 412, "verification_unknown"],
	] as const)("quarantines a typed denial from %s without repeating the protected dispatch", async (path, status, code) => {
		installBrowser();
		const client = new NotOrganicPublicClient(config, stubFetch(async () => inviteToken({
			email_verified: true, scope: `wallet:read knowledge:read ${TUTOR_CONSULTATION_SCOPE}`,
		})));
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		let dispatched = 0;
		const fetcher = stubFetch(async (input, init) => {
			dispatched++;
			const request = new Request(input, init);
			expect(request.headers.get("authorization")).toBe("DPoP short-lived");
			return Response.json({ error: { code, supportId: "protected_fixture" } }, { status });
		});
		if (path === "tutor") {
			const tutor = new TutorConsultationClient(client, config.issuer, 1000, fetcher);
			await expect(tutor.consult({ question: "A hint?" })).rejects.toMatchObject({ code, supportId: "protected_fixture" });
		} else if (path === "knowledge") {
			const knowledge = new KnowledgeClient(knowledgeTransport(client, fetcher), "fixture");
			await expect(knowledge.refresh()).rejects.toMatchObject({ code, supportId: "protected_fixture" });
		} else {
			const inference = `${config.issuer}/v1/responses`;
			const send = createNotOrganicInferenceFetch(client, inference, { fetch: fetcher, idempotencyKey: "legacy", maxCostMicrousd: 1000 });
			const response = await send(inference, { method: "POST", body: "{}" });
			expect(readHostedFailure((await response.json()).error.message)).toMatchObject({ code, supportId: "protected_fixture" });
		}
		expect(client.getSession()).toBeNull();
		await expect(client.request("/v1/account")).rejects.toMatchObject({ code, supportId: "protected_fixture" });
		expect(dispatched).toBe(1);
	});

	it("does not quarantine a newer sign-in on a late denial to the older credential", async () => {
		installBrowser();
		let signIns = 0;
		let release: () => void = () => {};
		let readStarted: () => void = () => {};
		const started = new Promise<void>(resolve => { readStarted = resolve; });
		const wait = new Promise<void>(resolve => { release = resolve; });
		const client = new NotOrganicPublicClient(config, stubFetch(async input => {
			if (String(input).endsWith("/v1/public/token")) return deviceToken(`verified-access-${++signIns}`, `verified-refresh-${signIns}`);
			readStarted();
			await wait;
			return Response.json({ error: { code: "verification_unknown" } }, { status: 503 });
		}));
		await client.completeAuthorization(callback(await client.authorizationUrl()));
		const read = client.request("/v1/account");
		await started;
		try { await client.completeAuthorization(callback(await client.authorizationUrl(), "new-code")); }
		finally { release(); }
		expect((await read).status).toBe(503);
		expect(client.getSession()?.accessToken).toBe("verified-access-2");
	});

	it("does not replay a token renewal that returns an unexpected portal conflict", async () => {
		installBrowser();
		let renewals = 0;
		const client = new NotOrganicPublicClient(config, stubFetch(async input => {
			if (String(input).endsWith("/v1/public/token")) return deviceToken("access-1", "refresh-1");
			expect(String(input)).toBe(`${config.issuer}/v1/public/device/token`);
			renewals++;
			return Response.json({ error: { code: "verification_in_progress", message: "Provider internals" } }, {
				status: 409, headers: { "x-notorganic-support-id": "fixture_overlap", "retry-after": "1" },
			});
		}));
		await client.completeAuthorization(callback(await client.authorizationUrl("/chat")));
		await expect(client.activeSession({ refresh: true })).rejects.toMatchObject({
			code: "connection_failed", status: 409, supportId: "fixture_overlap",
			message: "Not Organic could not complete this request. Try again in a moment.",
		});
		expect(renewals).toBe(1);
		expect(client.getSession()?.refreshToken).toBe("refresh-1");
	});

	it("revokes the device session on sign-out", async () => {
		installBrowser();
		const calls: { url: string; body: unknown; dpop: string | null }[] = [];
		const client = new NotOrganicPublicClient(config, stubFetch(async (input, init) => {
			calls.push({ url: String(input), body: JSON.parse(String(init?.body)), dpop: new Headers(init?.headers).get("dpop") });
			return String(input).endsWith("/v1/public/token") ? deviceToken("access-1", "refresh-1") : new Response(null, { status: 204 });
		}) as typeof fetch);
		await client.completeAuthorization(callback(await client.authorizationUrl()));
		await client.signOut();
		expect(client.getSession()).toBeNull();
		const revoke = calls.at(-1)!;
		expect(revoke).toMatchObject({ url: "https://provider.test/v1/public/device/revoke", body: { refresh_token: "refresh-1" } });
		expect(proofClaims(revoke.dpop).ath).toBe(await sha256("refresh-1"));
	});

	it("cancels pending sign-in before waiting for device revocation", async () => {
		installBrowser();
		const revoking = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const client = new NotOrganicPublicClient(config, stubFetch(async (input) => {
			if (String(input).endsWith("/revoke")) {
				revoking.resolve();
				await release.promise;
				return new Response(null, { status: 204 });
			}
			return deviceToken("access-1", "refresh-1");
		}));
		await client.completeAuthorization(callback(await client.authorizationUrl()));
		const pendingCallback = callback(await client.authorizationUrl());
		const signingOut = client.signOut();
		await revoking.promise;
		try {
			await expect(client.completeAuthorization(pendingCallback)).rejects.toThrow("could not be verified");
			expect(client.getSession()).toBeNull();
		} finally {
			release.resolve();
			await signingOut;
		}
	});
});
