import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { IDBFactory } from "fake-indexeddb";
import { initialConfirmEmailState, confirmEmailReducer, type ConfirmEmailState } from "@keating/learner-contracts";
import { NotOrganicPublicClient } from "../notorganic-provider/public-client";
import { NotOrganicAuthorizationError } from "../notorganic-provider/authorization-contract";
import {
	EMAIL_UNCONFIRMED_EVENT,
	VERIFICATION_PROXY_PATH,
	clearPendingEmailVerification,
	createEmailVerificationApi,
	pendingEmailVerification,
} from "../notorganic-provider/email-verification";
import { EmailConfirmView, type EmailConfirmViewProps } from "../components/NotOrganicEmailConfirm";

class MemoryStorage implements Storage {
	private readonly values = new Map<string, string>();
	get length() { return this.values.size; }
	clear() { this.values.clear(); }
	getItem(key: string) { return this.values.get(key) ?? null; }
	key(index: number) { return [...this.values.keys()][index] ?? null; }
	removeItem(key: string) { this.values.delete(key); }
	setItem(key: string, value: string) { this.values.set(key, value); }
}

const config = { issuer: "https://provider.test", authorizationUrl: "https://portal.test/authorize", clientId: "https://keating.test/client", redirectUri: "https://keating.test/notorganic/callback", scope: "wallet:read" };
const stubFetch = (handler: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch => Object.assign(handler, { preconnect: fetch.preconnect });
const refusal = (verification?: Record<string, unknown>) => Response.json({ error: { code: "email_not_verified", type: "permission_error", message: "Confirm your email to get started.", ...(verification ? { verification } : {}) } }, { status: 403 });
const handoff = { url: "https://portal.test/confirm?flow=f1", email_hint: "le•••@example.com", ticket: "vt_secret-ticket", ticket_expires_at: Date.now() + 15 * 60_000, resend_available_at: Date.now() + 30_000 };
const callback = (authorize: string) => new URLSearchParams({ code: "one-time-code", state: new URL(authorize).searchParams.get("state")! });
const globalKeys = ["window", "location", "localStorage", "sessionStorage", "indexedDB"] as const;
const originals = Object.fromEntries(globalKeys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let events: string[];

beforeEach(() => {
	events = [];
	const window = new EventTarget();
	window.addEventListener(EMAIL_UNCONFIRMED_EVENT, () => events.push(EMAIL_UNCONFIRMED_EVENT));
	const values = { window, location: { origin: "https://keating.test", pathname: "/chat", search: "?session=s1" }, localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(), indexedDB: new IDBFactory() };
	for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	clearPendingEmailVerification();
});

afterEach(() => {
	for (const key of globalKeys) {
		if (originals[key]) Object.defineProperty(globalThis, key, originals[key]!);
		else Reflect.deleteProperty(globalThis, key);
	}
});

describe("email_not_verified in the web public client", () => {
	it("turns a refused code exchange into a typed error and keeps the handoff in this tab only", async () => {
		const client = new NotOrganicPublicClient(config, stubFetch(async () => refusal(handoff)));
		const authorize = await client.authorizationUrl("/chat?session=s1", ["web:search"]);
		const failure = await client.completeAuthorization(callback(authorize)).catch(error => error);
		expect(failure).toBeInstanceOf(NotOrganicAuthorizationError);
		expect(failure.code).toBe("email_not_verified");
		expect(failure.message).toBe("Confirm your email to get started.");
		expect(failure.message).not.toContain("could not finish sign-in");
		const pending = pendingEmailVerification();
		expect(pending).toMatchObject({ reason: "exchange", returnTo: "/chat?session=s1", requiredScopes: ["web:search"], verification: { ticket: "vt_secret-ticket", emailHint: "le•••@example.com" } });
		// Tickets never reach the durable store.
		expect(JSON.stringify(Object.entries(localStorage))).not.toContain("vt_secret-ticket");
		for (let i = 0; i < localStorage.length; i++) expect(localStorage.getItem(localStorage.key(i)!)).not.toContain("vt_secret-ticket");
		expect(events).toEqual([EMAIL_UNCONFIRMED_EVENT]);
		expect(client.retryAuthorizationContinuation(callback(authorize))?.returnTo).toBe("/chat?session=s1");
	});

	it("quarantines a refused refresh and retains only the confirmation handoff", async () => {
		localStorage.setItem("keating.notorganic.session", JSON.stringify({ accessToken: "a1", expiresAt: Date.now() - 1, refreshToken: "r1", refreshExpiresAt: Date.now() + 86_400_000, scope: "wallet:read" }));
		const client = new NotOrganicPublicClient(config, stubFetch(async () => refusal(handoff)));
		await expect(client.activeSession()).rejects.toMatchObject({ code: "email_not_verified" });
		expect(client.getSession()).toBeNull();
		expect(localStorage.getItem("keating.notorganic.session")).not.toContain("r1");
		expect(pendingEmailVerification()).toMatchObject({ reason: "refresh", returnTo: "/chat?session=s1" });
	});

	it("still clears a session the provider actually revoked", async () => {
		localStorage.setItem("keating.notorganic.session", JSON.stringify({ accessToken: "a1", expiresAt: Date.now() - 1, refreshToken: "r1", refreshExpiresAt: Date.now() + 86_400_000, scope: "wallet:read" }));
		const client = new NotOrganicPublicClient(config, stubFetch(async () => Response.json({ error: { code: "invalid_grant" } }, { status: 403 })));
		expect(await client.activeSession()).toBeNull();
		expect(client.getSession()).toBeNull();
		expect(pendingEmailVerification()).toBeNull();
	});

	it("withholds the credential after verification_unknown without prompting for a code", async () => {
		localStorage.setItem("keating.notorganic.session", JSON.stringify({ accessToken: "a1", expiresAt: Date.now() - 1, refreshToken: "r1", refreshExpiresAt: Date.now() + 86_400_000, scope: "wallet:read" }));
		const client = new NotOrganicPublicClient(config, stubFetch(async () => Response.json({ error: { code: "verification_unknown" } }, { status: 503 })));
		await expect(client.activeSession()).rejects.toMatchObject({ code: "verification_unknown" });
		expect(client.getSession()).toBeNull();
		expect(pendingEmailVerification()).toBeNull();
	});

	it("maps a callback error=email_not_verified to the confirm prompt, not 'not approved'", async () => {
		const client = new NotOrganicPublicClient(config, stubFetch(async () => new Response(null, { status: 500 })));
		const authorize = await client.authorizationUrl("/courses");
		const state = new URL(authorize).searchParams.get("state")!;
		await expect(client.completeAuthorization(new URLSearchParams({ state, error: "email_not_verified" }))).rejects.toMatchObject({ code: "email_not_verified" });
		expect(pendingEmailVerification()).toMatchObject({ reason: "callback", returnTo: "/courses", verification: null });
	});

	it("resumes the portal session without the account chooser when asked", async () => {
		const client = new NotOrganicPublicClient(config, stubFetch(async () => new Response(null)));
		expect(new URL(await client.authorizationUrl("/chat")).searchParams.get("prompt")).toBe("select_account");
		expect(new URL(await client.authorizationUrl("/chat", [], { selectAccount: false })).searchParams.has("prompt")).toBe(false);
	});
});

describe("verification API transport", () => {
	const pending = () => ({ verification: { ticket: "vt_secret-ticket", ticketExpiresAt: Date.now() + 600_000, url: "https://portal.test/confirm", emailHint: "le•••@example.com" }, returnTo: "/chat", reason: "exchange" as const, createdAt: Date.now() });

	it("uses the ticket, and sends the portal back to Keating's callback", async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const fetcher = stubFetch(async (input, init) => {
			calls.push({ url: String(input), init });
			if (String(input).endsWith("/confirm")) return Response.json({ confirmed: true });
			if (String(input).endsWith("/resend")) return Response.json({ error: { code: "verification_rate_limited", retry_after_ms: 20_000 } }, { status: 429 });
			return Response.json({ confirmed: false, email_hint: "le•••@example.com" });
		});
		const api = createEmailVerificationApi({ pending: pending(), client: new NotOrganicPublicClient(config, fetcher), fetcher });
		expect(api.canUseCode).toBe(true);
		expect(new URL(api.portalUrl!).searchParams.get("return_to")).toBe("https://keating.test/notorganic/callback");
		expect(await api.status()).toMatchObject({ confirmed: false });
		expect(await api.resend()).toMatchObject({ kind: "rate_limited" });
		expect(await api.confirm("123456")).toEqual({ kind: "confirmed" });
		expect(calls.map(call => call.url)).toEqual([
			"https://provider.test/v1/account/verification",
			"https://provider.test/v1/account/verification/resend",
			"https://provider.test/v1/account/verification/confirm",
		]);
		expect(new Headers(calls[2]!.init!.headers).get("authorization")).toBe("Verification vt_secret-ticket");
		expect(calls[2]!.init!.body).toBe(JSON.stringify({ code: "123456" }));
		expect(calls[2]!.init!.credentials).toBe("omit");
	});

	it("falls back to Keating's relay when the gateway is unreachable from the browser", async () => {
		const urls: string[] = [];
		const fetcher = stubFetch(async input => {
			urls.push(String(input));
			if (String(input).startsWith("https://provider.test")) throw new TypeError("Failed to fetch");
			return Response.json({ confirmed: true });
		});
		const api = createEmailVerificationApi({ pending: pending(), client: new NotOrganicPublicClient(config, fetcher), fetcher });
		expect(await api.confirm("654321")).toEqual({ kind: "confirmed" });
		expect(urls).toEqual(["https://provider.test/v1/account/verification/confirm", `${VERIFICATION_PROXY_PATH}/confirm`]);
	});

	it("without a ticket or session, the code flow is unavailable", () => {
		const api = createEmailVerificationApi({ pending: { ...pending(), verification: null }, client: new NotOrganicPublicClient(config, stubFetch(async () => new Response(null))) });
		expect(api.canUseCode).toBe(false);
		expect(api.portalUrl).toBeUndefined();
	});
});

describe("confirm-email view states", () => {
	const noop = () => undefined;
	const base = initialConfirmEmailState({ verification: { emailHint: "le•••@example.com", resendAvailableAt: 75_000 }, canUseCode: true, portalUrl: "https://portal.test/confirm?return_to=x" });
	const render = (state: ConfirmEmailState, extra: Partial<EmailConfirmViewProps> = {}) => renderToStaticMarkup(<EmailConfirmView state={state} now={0}
		onCode={noop} onSubmit={noop} onResend={noop} onChangeStart={noop} onChangeCancel={noop} onChangeSubmit={noop} onCheckAgain={noop} onContinue={noop} onDismiss={noop} {...extra} />);

	it("entering: masked address, six labelled digits, countdown and the portal link", () => {
		const html = render(base);
		expect(html).toContain("le•••@example.com");
		expect(html.match(/aria-label="Digit \d of 6"/g)).toHaveLength(6);
		expect(html).toContain('autoComplete="one-time-code"');
		expect(html).toContain('inputMode="numeric"');
		expect(html).toContain("Resend code in 1:15");
		expect(html).toContain('href="https://portal.test/confirm?return_to=x"');
		expect(html).toContain("Change address");
	});

	it("invalid code: alert and invalid cells", () => {
		const state = confirmEmailReducer({ ...base, code: "111111", phase: "submitting" }, { type: "confirm-result", outcome: { kind: "invalid", message: "That code didn’t match." } });
		const html = render(state);
		expect(html).toContain('role="alert"');
		expect(html).toContain("That code didn’t match.");
		expect(html).toContain('aria-invalid="true"');
	});

	it("portal error shows the support reference", () => {
		const html = render(confirmEmailReducer(base, { type: "portal-return", result: { kind: "error", code: "expired", supportId: "sup_42", message: "That link has expired." } }));
		expect(html).toContain("sup_42");
	});

	it("resend available once the timer ends", () => {
		expect(render(base, { now: 80_000 })).toContain(">Resend code</span>");
	});

	it("change address form", () => {
		const html = render(confirmEmailReducer(base, { type: "change-start" }));
		expect(html).toContain('type="email"');
		expect(html).toContain("Send code");
	});

	it("success resumes the blocked action", () => {
		const html = render(confirmEmailReducer(base, { type: "status", status: { confirmed: true } }));
		expect(html).toContain("Email confirmed");
		expect(html).toContain(">Continue</span>");
		expect(html).toContain("k-dot k-ok");
	});

	it("fallback without a ticket: no code cells, continue re-authorizes", () => {
		const html = render(initialConfirmEmailState({ verification: null, canUseCode: false }));
		expect(html).not.toContain("Digit 1 of 6");
		expect(html).toContain("I’ve confirmed, continue");
	});
});

describe("access prompt confirm mode", () => {
	const settings = {
		VITE_NOTORGANIC_ENABLED: "true",
		VITE_NOTORGANIC_PUBLIC_ISSUER: "https://provider.test",
		VITE_NOTORGANIC_AUTHORIZATION_URL: "https://portal.test/authorize",
		VITE_NOTORGANIC_CLIENT_ID: "https://keating.test",
		VITE_NOTORGANIC_REDIRECT_URI: "https://keating.test/notorganic/callback",
	};
	const saved = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
	beforeEach(() => { Object.assign(process.env, settings); });
	afterEach(async () => {
		const { closeNotOrganicPrompt, getActiveNotOrganicPrompt } = await import("../components/NotOrganicAccessPromptDialog");
		if (getActiveNotOrganicPrompt()) closeNotOrganicPrompt(false);
		for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
	});

	it("an open access prompt switches to confirm mode and its caller resumes on success", async () => {
		const { promptNotOrganicAccess, promptNotOrganicEmailConfirmation, closeNotOrganicPrompt, getActiveNotOrganicPrompt, NotOrganicAccessPromptDialog } = await import("../components/NotOrganicAccessPromptDialog");
		const access = promptNotOrganicAccess({ force: true, allowSignIn: true });
		const confirmation = promptNotOrganicEmailConfirmation();
		expect(getActiveNotOrganicPrompt()?.emailConfirmation).toBe(true);
		expect(renderToStaticMarkup(<NotOrganicAccessPromptDialog />)).toContain("Confirm your email");
		closeNotOrganicPrompt(true);
		expect(await access).toBe(true);
		expect(await confirmation).toBe(true);
	});

	it("a refusal recorded earlier in the tab opens the next access prompt in confirm mode", async () => {
		const { promptNotOrganicAccess, getActiveNotOrganicPrompt } = await import("../components/NotOrganicAccessPromptDialog");
		const client = new NotOrganicPublicClient(config, stubFetch(async () => refusal()));
		const authorize = await client.authorizationUrl("/chat");
		await client.completeAuthorization(callback(authorize)).catch(() => undefined);
		void promptNotOrganicAccess({ allowSignIn: true });
		await Promise.resolve();
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(getActiveNotOrganicPrompt()?.emailConfirmation).toBe(true);
	});
});
