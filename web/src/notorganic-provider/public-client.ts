import { DEFAULT_NOTORGANIC_SCOPE, SPENDING_LIMITS, notOrganicInferenceScope } from "@keating/runtime-config";
import { isNotOrganicDesktop, NOTORGANIC_DESKTOP_ORIGIN, NOTORGANIC_DESKTOP_CALLBACK } from "../keating/notorganic-desktop";
import { APP_ORIGIN, WEBSITE_ORIGIN, isApplicationPath } from "../lib/hosted-navigation";
import { captureEmailVerification, clearPendingEmailVerification } from "./email-verification-store";
import { isVerificationDenialCode } from "./gateway-failure";
import type { InviteRetirement, NotOrganicAuthorizationContinuation, NotOrganicAuthorizationError } from "./authorization-contract";

/**
 * Browser-only Not Organic public-client boundary.
 *
 * Keating is deliberately not a payment or identity authority. This module
 * implements the client half of the provider's authorization-code contract:
 * PKCE protects the redirect handoff and a non-extractable browser DPoP key
 * binds the short-lived capability to this browser. No DID, product assertion,
 * or provider signing credential is accepted or stored here.
 */

export interface NotOrganicPublicClientConfig {
	issuer: string;
	authorizationUrl: string;
	clientId: string;
	redirectUri: string;
	scope: string;
}

export interface NotOrganicPublicToken {
	access_token: string;
	token_type: "DPoP";
	expires_in: number;
	scope: string;
	refresh_token?: string;
	refresh_expires_in?: number;
	email_verified?: boolean;
}

export interface NotOrganicProviderSession {
	accessToken: string;
	expiresAt: number;
	scope: string;
	returnTo?: string;
	/** Rotating device-session credential; lets the 5-minute access token renew without another sign-in. */
	refreshToken?: string;
	refreshExpiresAt?: number;
	/** Stable across refreshes; changes only when the learner signs in again. */
	id?: string;
}

interface UnprovenRefresh {
	unprovenRefresh: { issuer: string; owner: string; supportId?: string };
}

interface VerificationDenial {
	verificationDenial: UnprovenRefresh["unprovenRefresh"] & { code: "email_not_verified" | "verification_unknown"; status?: number };
}

type UnavailableSession = UnprovenRefresh | VerificationDenial;
type SessionRecord = NotOrganicProviderSession | UnavailableSession;

function recoveryOwner(record: UnavailableSession) {
	return "unprovenRefresh" in record ? record.unprovenRefresh : record.verificationDenial;
}

interface AuthorizationTransaction {
	state: string;
	verifier: string;
	issuer: string;
	clientId: string;
	redirectUri: string;
	createdAt: number;
	returnTo?: string;
	requiredScopes?: string[];
	lessonSignIn?: boolean;
	invite?: string;
	inviteKey?: string;
	afterConfirmation?: boolean;
	signup?: boolean;
	failedCallback?: boolean;
}

type InviteIntent = Pick<AuthorizationTransaction, "issuer" | "clientId" | "redirectUri" | "createdAt" | "returnTo" | "inviteKey" | "afterConfirmation"> & { invite: string };

interface AuthorizationReceipt extends Omit<AuthorizationTransaction, "verifier"> {
	codeHash: string;
	sessionId: string;
}

export function appAuthorizationReturnTo(value: unknown): string | undefined {
	if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return;
	const url = new URL(value, "https://keating.help");
	return url.origin === WEBSITE_ORIGIN && (["/", "/pricing"].includes(url.pathname) || isApplicationPath(url.pathname))
		? `${url.pathname}${url.search}` : undefined;
}

export function safeAuthorizationReturnTo(value: string | undefined): string {
	return appAuthorizationReturnTo(value) ?? "/pricing";
}

export class NotOrganicPublicClientError extends Error {}

const TRANSACTION_KEY = "keating.notorganic.authorization";
const RECEIPT_KEY = "keating.notorganic.authorization-completed";
const RETIRED_INVITES_KEY = "keating.notorganic.invite-retirements";
const INVITE_INTENT_KEY = "keating.notorganic.invite-intent";
const AUTHORIZATION_TTL = 10 * 60_000;
const INVITE_CONTINUATION_TTL = 7 * 24 * 60 * 60_000;
const pendingExchanges = new WeakMap<Storage, Map<string, Promise<NotOrganicProviderSession>>>();
const SESSION_KEY = "keating.notorganic.session";
const DPOP_DATABASE = "keating-notorganic";
const DPOP_STORE = "keys";
const DPOP_KEY = "browser-dpop";
const DEVICE_NAME = "Keating web";
const REFRESH_MARGIN = 15_000;
const refreshes = new Map<string, Promise<NotOrganicProviderSession | null>>();
const volatileRenewalRecovery = new WeakMap<Storage, UnavailableSession>();
const volatileInviteRetirements = new WeakMap<Storage, Map<string, InviteRetirement>>();

function requestId(): string {
	return `keating_${crypto.randomUUID()}`;
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeJson(value: unknown): string {
	return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function sha256Base64Url(value: string): Promise<string> {
	return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function randomBase64Url(size = 32): string {
	const bytes = new Uint8Array(size);
	crypto.getRandomValues(bytes);
	return base64Url(bytes);
}

function requireBrowserStorage(): Storage {
	if (typeof sessionStorage === "undefined") {
		throw new NotOrganicPublicClientError("Not Organic browser sign-in requires browser session storage.");
	}
	return sessionStorage;
}

function readJson<T>(key: string): T | null {
	const value = requireBrowserStorage().getItem(key);
	if (!value) return null;
	try {
		return JSON.parse(value) as T;
	} catch {
		requireBrowserStorage().removeItem(key);
		return null;
	}
}

/** The signed-in session outlives a tab; PKCE state stays tab-scoped in sessionStorage. */
function sessionStore(): Storage {
	try {
		if (typeof localStorage !== "undefined") return localStorage;
	} catch { /* Blocked storage falls back to the tab. */ }
	return requireBrowserStorage();
}

function sessionOwner(session: NotOrganicProviderSession): string {
	// Earlier stored sessions lacked the app-generated login ID. Their access
	// lifetime still distinguishes them from every new, ID-bearing login.
	return session.id ?? `legacy:${session.expiresAt}`;
}

function inviteRetirement(key: string): InviteRetirement | undefined {
	const storage = sessionStore();
	const currentPage = volatileInviteRetirements.get(storage)?.get(key);
	if (currentPage) return currentPage;
	try {
		const saved = storage.getItem(`${RETIRED_INVITES_KEY}:${key}`);
		if (saved) return saved as InviteRetirement;
	} catch { /* The browser may block storage independently of sign-in. */ }
}

function readSessionRecord(): SessionRecord | null {
	const storage = sessionStore();
	const recovery = volatileRenewalRecovery.get(storage);
	let value: string | null;
	try { value = storage.getItem(SESSION_KEY); }
	catch (error) { if (recovery) return recovery; throw error; }
	if (!value) return recovery ?? null;
	try {
		const record = JSON.parse(value) as SessionRecord | null;
		if (!record || typeof record !== "object") return recovery ?? null;
		if (recovery && "accessToken" in record && sessionOwner(record) === recoveryOwner(recovery).owner) return recovery;
		volatileRenewalRecovery.delete(storage);
		return record;
	} catch {
		if (recovery) return recovery;
		storage.removeItem(SESSION_KEY);
		return null;
	}
}

function readSession(): NotOrganicProviderSession | null {
	const record = readSessionRecord();
	return record && "accessToken" in record ? record : null;
}

/** The destination can carry a course or room invite token: it never goes into the long-lived session. */
function withoutDestination({ returnTo: _destination, ...session }: NotOrganicProviderSession): NotOrganicProviderSession {
	return session;
}

function writeSession(session: SessionRecord): void {
	const storage = sessionStore();
	storage.setItem(SESSION_KEY, JSON.stringify("accessToken" in session ? withoutDestination(session) : session));
	volatileRenewalRecovery.delete(storage);
}

function stopSessionForVerification(recovery: UnavailableSession): void {
	try { writeSession(recovery); }
	catch {
		const storage = sessionStore();
		volatileRenewalRecovery.set(storage, recovery);
		try { storage.removeItem(SESSION_KEY); }
		catch { /* The current page still refuses the spent credential. */ }
	}
}

function clearSession(): void {
	const storage = sessionStore();
	storage.removeItem(SESSION_KEY);
	volatileRenewalRecovery.delete(storage);
	requireBrowserStorage().removeItem(SESSION_KEY);
}

const accessValid = (session: NotOrganicProviderSession, now: number) =>
	!!session.accessToken && Number.isFinite(session.expiresAt) && session.expiresAt > now + REFRESH_MARGIN;
const refreshValid = (session: NotOrganicProviderSession, now: number) =>
	typeof session.refreshToken === "string" && !!session.refreshToken
	&& Number.isFinite(session.refreshExpiresAt) && session.refreshExpiresAt! > now + REFRESH_MARGIN;

/** Refresh tokens rotate, so only one tab may spend one at a time. */
async function withRefreshLock<T>(name: string, task: () => Promise<T>): Promise<T> {
	const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
	return locks ? await locks.request(name, task) : await task();
}

function writeJson(key: string, value: unknown): void {
	requireBrowserStorage().setItem(key, JSON.stringify(value));
}

function openDpopDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DPOP_DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(DPOP_STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

async function readDpopKey(database: IDBDatabase): Promise<CryptoKeyPair | undefined> {
	return await new Promise<CryptoKeyPair | undefined>((resolve, reject) => {
		const request = database.transaction(DPOP_STORE, "readonly").objectStore(DPOP_STORE).get(DPOP_KEY);
		request.onsuccess = () => resolve(request.result as CryptoKeyPair | undefined);
		request.onerror = () => reject(request.error);
	});
}

let dpopKeyPair: Promise<CryptoKeyPair> | null = null;

/**
 * One device key per browser profile. Concurrent first uses (sign-in sends several signed requests at once,
 * possibly from several tabs) must not each create a key: a token bound to a key that a later write replaced
 * fails its first refresh with 401 and signs the learner out.
 */
async function loadOrCreateDpopKey(): Promise<CryptoKeyPair> {
	if (typeof indexedDB === "undefined") {
		throw new NotOrganicPublicClientError("Not Organic browser sign-in requires IndexedDB for its device-bound key.");
	}
	dpopKeyPair ??= (async () => {
		const database = await openDpopDatabase();
		try {
			const existing = await readDpopKey(database);
			if (existing) return existing;
			const create = async () => {
				// Another tab may have created the key while this one waited for the lock.
				const created = await readDpopKey(database);
				if (created) return created;
				const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
				await new Promise<void>((resolve, reject) => {
					const request = database.transaction(DPOP_STORE, "readwrite").objectStore(DPOP_STORE).add(pair, DPOP_KEY);
					request.onsuccess = () => resolve();
					request.onerror = () => reject(request.error);
				}).catch(async error => {
					// add() refuses to overwrite: if a key appeared in between, use that one.
					if (await readDpopKey(database)) return;
					throw error;
				});
				return (await readDpopKey(database)) ?? pair;
			};
			const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
			return locks ? await locks.request("keating-notorganic-dpop-key", create) : await create();
		} finally {
			database.close();
		}
	})().catch(error => { dpopKeyPair = null; throw error; });
	return await dpopKeyPair;
}

async function deleteDpopKey(): Promise<void> {
	dpopKeyPair = null;
	if (typeof indexedDB === "undefined") return;
	const database = await openDpopDatabase();
	try {
		await new Promise<void>((resolve, reject) => {
			const request = database.transaction(DPOP_STORE, "readwrite").objectStore(DPOP_STORE).delete(DPOP_KEY);
			request.onsuccess = () => resolve();
			request.onerror = () => reject(request.error);
		});
	} finally {
		database.close();
	}
}

async function dpopPublicJwk(): Promise<JsonWebKey> {
	return await crypto.subtle.exportKey("jwk", (await loadOrCreateDpopKey()).publicKey);
}

async function dpopProof(input: { method: string; url: string; accessToken: string }): Promise<string> {
	const pair = await loadOrCreateDpopKey();
	const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
	const header = encodeJson({ typ: "dpop+jwt", alg: "ES256", jwk });
	const payload = encodeJson({
		htm: input.method.toUpperCase(),
		htu: input.url,
		iat: Math.floor(Date.now() / 1000),
		jti: crypto.randomUUID(),
		ath: await sha256Base64Url(input.accessToken),
	});
	const signingInput = `${header}.${payload}`;
	const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(signingInput)));
	return `${signingInput}.${base64Url(signature)}`;
}


function publicClientEnv(): Record<string, string | undefined> {
	return import.meta.env ?? {};
}

function publicClientOrigin(origin: string | undefined): string | undefined {
	if (!origin) return undefined;
	try {
		const url = new URL(origin);
		const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return undefined;
		return url.origin;
	} catch {
		return undefined;
	}
}

export function publicClientConfig(
	env: Record<string, string | undefined> = publicClientEnv(),
	origin = globalThis.location?.origin,
	desktop = isNotOrganicDesktop(),
): NotOrganicPublicClientConfig | null {
	// Account authorization is independent of the hosted inference gate. The
	// account menu offers sign-in even while VITE_NOTORGANIC_ENABLED is false.
	// Require the explicit issuer/authorization contract in either case.
	const issuer = env.VITE_NOTORGANIC_PUBLIC_ISSUER?.trim().replace(/\/+$/, "");
	const authorizationUrl = env.VITE_NOTORGANIC_AUTHORIZATION_URL?.trim();
	// The provider accepts dynamic public clients at HTTPS and loopback origins.
	// Derive these together so localhost, 127.0.0.1, and custom dev ports return
	// to the exact origin holding the PKCE transaction and DPoP key.
	const browserOrigin = publicClientOrigin(origin);
	// The same hosted build serves the website and chat subdomain. A pinned
	// callback on the other host loses the tab's PKCE state and device-bound key.
	const hostedOrigin = browserOrigin === APP_ORIGIN || browserOrigin === WEBSITE_ORIGIN;
	const clientId = desktop ? NOTORGANIC_DESKTOP_ORIGIN : hostedOrigin ? browserOrigin : env.VITE_NOTORGANIC_CLIENT_ID?.trim() || browserOrigin;
	const redirectUri = desktop ? NOTORGANIC_DESKTOP_CALLBACK : hostedOrigin ? `${browserOrigin}/notorganic/callback` : env.VITE_NOTORGANIC_REDIRECT_URI?.trim()
		|| (browserOrigin ? `${browserOrigin}/notorganic/callback` : undefined);
	if (!issuer || !authorizationUrl || !clientId || !redirectUri) return null;
	return {
		issuer,
		authorizationUrl,
		clientId,
		redirectUri,
		scope: [...new Set([
			...(env.VITE_NOTORGANIC_SCOPE?.trim() || DEFAULT_NOTORGANIC_SCOPE).split(/\s+/),
			"sync:key:read", "sync:read", "sync:write",
		])].join(" "),
	};
}

export function publicClientMaxCostMicrousd(env: Record<string, string | undefined> = publicClientEnv()): number {
	const configured = Number(env.VITE_NOTORGANIC_MAX_COST_MICROUSD ?? SPENDING_LIMITS.notorganicRequestMicrousd);
	if (!Number.isSafeInteger(configured) || configured <= 0) {
		throw new NotOrganicPublicClientError("VITE_NOTORGANIC_MAX_COST_MICROUSD must be a positive integer.");
	}
	return configured;
}

function hasDeviceRefreshCredential(token: Partial<NotOrganicPublicToken>): boolean {
	return typeof token.refresh_token === "string" && !!token.refresh_token
		&& typeof token.refresh_expires_in === "number" && Number.isFinite(token.refresh_expires_in) && token.refresh_expires_in > 0;
}

function sessionFromToken(token: Partial<NotOrganicPublicToken>, base: Pick<NotOrganicProviderSession, "id" | "returnTo" | "refreshToken" | "refreshExpiresAt">): NotOrganicProviderSession | null {
	if (typeof token.access_token !== "string" || !token.access_token || token.token_type !== "DPoP"
		|| typeof token.expires_in !== "number" || !Number.isFinite(token.expires_in) || token.expires_in <= 0) return null;
	const now = Date.now();
	const rotated = hasDeviceRefreshCredential(token);
	return {
		accessToken: token.access_token,
		expiresAt: now + token.expires_in * 1_000,
		scope: typeof token.scope === "string" ? token.scope : "",
		...(base.id ? { id: base.id } : {}),
		...(base.returnTo ? { returnTo: base.returnTo } : {}),
		...(rotated
			? { refreshToken: token.refresh_token, refreshExpiresAt: now + token.refresh_expires_in! * 1_000 }
			: base.refreshToken ? { refreshToken: base.refreshToken, refreshExpiresAt: base.refreshExpiresAt } : {}),
	};
}

export class NotOrganicPublicClient {
	private readonly fetcher: typeof fetch;
	// Native browser fetch checks its receiver in Firefox. Storing it unbound
	// and invoking this.fetcher() incorrectly makes this client the Window.
	constructor(readonly config: NotOrganicPublicClientConfig, fetcher: typeof fetch = globalThis.fetch) {
		this.fetcher = fetcher === globalThis.fetch ? fetcher.bind(globalThis) : fetcher;
	}

	private inviteKey(invite: string): Promise<string> {
		return sha256Base64Url(JSON.stringify([this.config.issuer, this.config.clientId, this.config.redirectUri, invite]));
	}

	private markInviteRetired(key: string, retirement: InviteRetirement): void {
		const storage = sessionStore();
		// One key per invite keeps concurrent retirements in other tabs independent.
		try {
			storage.setItem(`${RETIRED_INVITES_KEY}:${key}`, retirement);
			volatileInviteRetirements.get(storage)?.delete(key);
		} catch {
			let currentPage = volatileInviteRetirements.get(storage);
			if (!currentPage) volatileInviteRetirements.set(storage, currentPage = new Map());
			currentPage.set(key, retirement);
		}
		try {
			if (readJson<InviteIntent>(INVITE_INTENT_KEY)?.inviteKey === key) requireBrowserStorage().removeItem(INVITE_INTENT_KEY);
		} catch { /* The retirement also prevents reading back a retained intent. */ }
	}

	private async retireRefusedInvite(transaction: AuthorizationTransaction, retirement: InviteRetirement): Promise<void> {
		if (!transaction.invite) return;
		const key = transaction.inviteKey ?? await this.inviteKey(transaction.invite);
		const current = readJson<AuthorizationTransaction>(TRANSACTION_KEY);
		if (current?.state !== transaction.state) return;
		this.markInviteRetired(key, retirement);
		const { invite: _invite, inviteKey: _key, ...retired } = current;
		try { writeJson(TRANSACTION_KEY, { ...retired, failedCallback: true }); }
		catch { /* The retirement also rejects any later code for this invite. */ }
	}

	private eligibleInvite(): InviteIntent | undefined {
		try {
			const saved = readJson<InviteIntent>(INVITE_INTENT_KEY) ?? readJson<AuthorizationTransaction>(TRANSACTION_KEY);
			if (typeof saved?.invite !== "string" || !saved.invite.trim()
				|| (saved.inviteKey && inviteRetirement(saved.inviteKey))) return;
			const { issuer, clientId, redirectUri, createdAt, invite, inviteKey, returnTo, afterConfirmation } = saved;
			const age = Date.now() - createdAt;
			if (issuer !== this.config.issuer || clientId !== this.config.clientId || redirectUri !== this.config.redirectUri
				|| !Number.isFinite(age) || age < 0 || age >= INVITE_CONTINUATION_TTL) return;
			return { issuer, clientId, redirectUri, createdAt, invite, inviteKey, returnTo: appAuthorizationReturnTo(returnTo), afterConfirmation };
		} catch { /* The invite form is still usable without browser storage. */ }
	}

	/** The eligible invite outlives a tab's individual authorization attempt. */
	pendingInvite(): { invite: string; returnTo?: string; afterConfirmation?: boolean } | undefined {
		const held = this.eligibleInvite();
		if (held) return { invite: held.invite, returnTo: held.returnTo, ...(held.afterConfirmation ? { afterConfirmation: true } : {}) };
	}

	async authorizationUrl(
		returnTo = "/pricing",
		requiredScopes: readonly string[] = [],
		inviteFlow: Pick<NotOrganicAuthorizationContinuation, "invite" | "afterConfirmation" | "signup">
			& { requestedScopes?: readonly string[]; lessonSignIn?: boolean; selectAccount?: boolean } = {},
	): Promise<string> {
		const verifier = randomBase64Url();
		const state = randomBase64Url();
		const session = this.getSession();
		const inviteContract = inviteFlow.invite ? await import("./authorization-contract") : undefined;
		const destination = safeAuthorizationReturnTo(returnTo);
		const inviteKey = inviteFlow.invite ? await this.inviteKey(inviteFlow.invite) : undefined;
		const retirement = inviteKey ? inviteRetirement(inviteKey) : undefined;
		if (inviteContract && retirement && (retirement === "redeemed" || inviteContract.isTerminalInviteRefusal(retirement))) {
			throw inviteContract.retiredInviteFailure(retirement, destination);
		}
		const required = [...new Set([
			...requiredScopes.flatMap(scope => scope.split(/\s+/)).filter(Boolean),
			...(inviteContract?.INVITE_LESSON_SCOPES ?? []),
		])];
		// A model explicitly chosen by the learner must survive legacy deployment
		// scope overrides. Retain grants already approved when adding its permission.
		const scope = [...new Set([
			...this.config.scope.split(/\s+/).map(scope =>
				(this.config.clientId === APP_ORIGIN || this.config.clientId === WEBSITE_ORIGIN) && scope.startsWith("infer:")
					? notOrganicInferenceScope(scope.slice(6)) : scope),
			...(session?.scope ?? "").split(/\s+/),
			...(inviteFlow.requestedScopes ?? []).flatMap(scope => scope.split(/\s+/)),
			...required,
		].filter(Boolean))].join(" ");
		requireBrowserStorage().removeItem(RECEIPT_KEY);
		const { invite, afterConfirmation, signup, lessonSignIn } = inviteFlow;
		const { issuer, clientId, redirectUri } = this.config;
		const createdAt = Date.now();
		const held = invite ? { issuer, clientId, redirectUri, createdAt, returnTo: destination, invite, inviteKey, afterConfirmation }
			: this.eligibleInvite();
		if (held && (invite || !readJson<InviteIntent>(INVITE_INTENT_KEY))) writeJson(INVITE_INTENT_KEY, held);
		writeJson(TRANSACTION_KEY, { state, verifier, issuer, clientId, redirectUri, createdAt, returnTo: destination,
			requiredScopes: required, invite, inviteKey, afterConfirmation, signup, lessonSignIn } satisfies AuthorizationTransaction);
		const url = new URL(this.config.authorizationUrl);
		// Initial sign-in uses the account chooser. The post-confirmation tab can
		// reuse the portal session created during signup.
		if (!session && !afterConfirmation && inviteFlow.selectAccount !== false) url.searchParams.set("prompt", invite && signup ? "create" : "select_account");
		url.searchParams.set("client_id", this.config.clientId);
		url.searchParams.set("redirect_uri", this.config.redirectUri);
		url.searchParams.set("response_type", "code");
		url.searchParams.set("code_challenge_method", "S256");
		url.searchParams.set("code_challenge", await sha256Base64Url(verifier));
		url.searchParams.set("scope", scope);
		url.searchParams.set("state", state);
		url.searchParams.set("return_to", destination);
		if (invite && inviteContract) {
			inviteContract.addInviteParameters(url, invite, destination, this.config.redirectUri);
		}
		return url.toString();
	}

	/**
	 * The signed-in session, if its access token is current or can be renewed.
	 * Its access token may be stale: send requests through request()/headersFor(),
	 * or await activeSession() for a current one.
	 */
	getSession(): NotOrganicProviderSession | null {
		const session = readSession();
		const now = Date.now();
		if (!session || (!accessValid(session, now) && !refreshValid(session, now))) {
			if (session) clearSession();
			return null;
		}
		return session;
	}

	/** Same owner while an in-flight lesson reports a failed renewal. No capability is exposed. */
	turnOwner(): string | null {
		const current = readSessionRecord();
		if (!current) return null;
		if (!("accessToken" in current)) {
			const owner = recoveryOwner(current);
			return owner?.issuer === this.config.issuer ? owner.owner : null;
		}
		const now = Date.now();
		return accessValid(current, now) || refreshValid(current, now) ? sessionOwner(current) : null;
	}

	/** Return the safe recovery guidance without authorizing another request. */
	async verificationRecovery() {
		const current = readSessionRecord();
		if (!current || "accessToken" in current || recoveryOwner(current)?.issuer !== this.config.issuer) return null;
		const { authorizationFailure, authorizationTokenFailure } = await import("./authorization-contract");
		const options = {
			authority: this.config.authorizationUrl,
			continuation: { returnTo: "/chat" }, fallback: "Not Organic could not renew your session.",
			supportId: recoveryOwner(current).supportId,
		};
		return "unprovenRefresh" in current ? authorizationTokenFailure(null, options)
			: authorizationFailure(current.verificationDenial, { ...options, status: current.verificationDenial.status });
	}

	/** A late denial for an old credential cannot invalidate a newer login. */
	recordVerificationDenial(failure: NotOrganicAuthorizationError, authorization: string | null): boolean {
		const { code, supportId, status } = failure;
		if (!isVerificationDenialCode(code, status)) return false;
		const current = readSession();
		if (!current || authorization !== `DPoP ${current.accessToken}`) return false;
		stopSessionForVerification({ verificationDenial: { issuer: this.config.issuer, owner: sessionOwner(current), code, supportId, status } });
		return true;
	}

	/** Read without consuming the response used by a protected transport. */
	async observeVerificationResponse(response: Response, authorization: string | null): Promise<NotOrganicAuthorizationError | undefined> {
		if (response.status !== 403 && response.status !== 412 && response.status !== 503) return;
		const { gatewayAuthorizationFailure } = await import("./authorization-contract");
		const body = await response.clone().json().catch(() => null);
		const failure = gatewayAuthorizationFailure(body, response, "", this.config.authorizationUrl);
		if (this.recordVerificationDenial(failure, authorization)) {
			if (failure.code === "email_not_verified") captureEmailVerification(body, "request");
			return failure;
		}
	}

	/** The session with a current access token, renewing it through the device session when needed. */
	async activeSession(options: { refresh?: boolean } = {}): Promise<NotOrganicProviderSession | null> {
		const session = this.getSession();
		if (!session) {
			const failure = await this.verificationRecovery();
			if (failure) throw failure;
			return null;
		}
		if (accessValid(session, Date.now()) && (!options.refresh || !refreshValid(session, Date.now()))) return session;
		const key = this.config.issuer;
		const pending = refreshes.get(key);
		if (pending) return await pending;
		const refresh = withRefreshLock(`keating-notorganic-refresh:${key}`, () => this.refreshSession(options.refresh ? session.refreshToken : undefined))
			.finally(() => refreshes.delete(key));
		refreshes.set(key, refresh);
		return await refresh;
	}

	private async refreshSession(expectedRefreshToken?: string): Promise<NotOrganicProviderSession | null> {
		// Another tab may have rotated the token while this one waited for the lock.
		const current = this.getSession();
		if (!current) {
			const failure = await this.verificationRecovery();
			if (failure) throw failure;
			return null;
		}
		if (expectedRefreshToken ? current.refreshToken !== expectedRefreshToken : accessValid(current, Date.now())) return current;
		const refreshToken = current.refreshToken!;
		const url = `${this.config.issuer}/v1/public/device/token`;
		const response = await this.fetcher(url, {
			method: "POST",
			headers: { "content-type": "application/json", dpop: await dpopProof({ method: "POST", url, accessToken: refreshToken }) },
			body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken }),
		});
		const token = await response.json().catch(() => null) as Partial<NotOrganicPublicToken> | null;
		// Signing out while the request was in flight cancels its authority to write.
		if (readSession()?.refreshToken !== refreshToken) return this.getSession();
		const { authorizationFailure, authorizationTokenFailure, isVerificationOverlap } = await import("./authorization-contract");
		const failureOptions = {
			authority: this.config.authorizationUrl,
			// As verificationRecovery: the sign-in destination was spent when the callback navigated.
			continuation: { returnTo: "/chat" },
			fallback: "Not Organic could not renew your session. Check your connection and try again.",
			status: response.status,
			supportId: response.headers.get("x-notorganic-support-id"),
		};
		if (isVerificationOverlap(token, response.status)) throw authorizationFailure(token, failureOptions);
		if (response.status === 403 || response.status === 412 || response.status === 503) {
			const failure = authorizationFailure(token, failureOptions);
			if (this.recordVerificationDenial(failure, `DPoP ${current.accessToken}`)) {
				if (failure.code === "email_not_verified") captureEmailVerification(token, "refresh");
				throw failure;
			}
			if (readSession()?.refreshToken !== refreshToken) return this.getSession();
		}
		if (response.status === 400 || response.status === 401 || response.status === 403) {
			clearSession();
			return null;
		}
		if (!response.ok) throw new NotOrganicPublicClientError(failureOptions.fallback);
		const next = token && sessionFromToken(token, current);
		const validRotation = token && (!(Object.hasOwn(token, "refresh_token") || Object.hasOwn(token, "refresh_expires_in")) || hasDeviceRefreshCredential(token));
		const tokenFailure = authorizationTokenFailure(next && validRotation ? token : null, failureOptions);
		if (readSession()?.refreshToken !== refreshToken) return this.getSession();
		if (!next || tokenFailure) {
			// A successful response may already have rotated the old credential.
			// Preserve only the safe recovery reference across reloads and tabs.
			stopSessionForVerification({ unprovenRefresh: { issuer: this.config.issuer, owner: sessionOwner(current), supportId: tokenFailure?.supportId } });
			throw tokenFailure ?? new NotOrganicPublicClientError(failureOptions.fallback);
		}
		writeSession(next);
		return next;
	}

	private matchesAuthorization(value: AuthorizationTransaction | AuthorizationReceipt | null, state: string | null, lifetime = AUTHORIZATION_TTL): boolean {
		const now = Date.now();
		return Boolean(value && state && value.state === state && value.issuer === this.config.issuer && value.clientId === this.config.clientId
			&& value.redirectUri === this.config.redirectUri && Number.isFinite(value.createdAt)
			&& value.createdAt <= now && now - value.createdAt < lifetime);
	}

	/** A mounted error can outlive the browser attempt that produced it. */
	retryAuthorizationContinuation(search: URLSearchParams): NotOrganicAuthorizationContinuation | undefined {
		try {
			const transaction = readJson<AuthorizationTransaction>(TRANSACTION_KEY);
			if (!transaction) return;
			const held = this.eligibleInvite();
			const invite = transaction.invite === held?.invite ? held : undefined;
			// A held invite can start fresh PKCE after its previous code expires.
			// Its bound transaction still identifies the destination for this Retry.
			if (!this.matchesAuthorization(transaction, search.get("state"), invite ? INVITE_CONTINUATION_TTL : AUTHORIZATION_TTL)) return;
			const continuation = this.failureOptions(transaction, "").continuation;
			return { ...continuation, invite: invite?.invite };
		} catch { /* No retry authority when browser storage is inaccessible. */ }
	}

	/** The callback has navigated: the destination, which can hold an invite token, is spent in this tab too. */
	forgetCompletedDestination(): void {
		try {
			const receipt = readJson<AuthorizationReceipt>(RECEIPT_KEY);
			if (!receipt?.returnTo) return;
			const { returnTo: _spent, ...kept } = receipt;
			writeJson(RECEIPT_KEY, kept);
		} catch { /* Nothing kept in this tab. */ }
	}

	async completeAuthorization(search: URLSearchParams): Promise<NotOrganicProviderSession> {
		const code = search.get("code");
		const state = search.get("state");
		const storage = requireBrowserStorage();
		const transaction = readJson<AuthorizationTransaction>(TRANSACTION_KEY);
		// A completed callback can be mounted again (or reloaded). Only return the
		// existing session when a locally recorded completion matches this exact
		// code, state and client. The callback alone never establishes a session.
		if (!transaction && code && state && !search.has("error")) {
			const receipt = readJson<AuthorizationReceipt>(RECEIPT_KEY);
			if (receipt && this.matchesAuthorization(receipt, state) && receipt.codeHash === await sha256Base64Url(code)) {
				const session = readSession();
				const now = Date.now();
				if (session && receipt.sessionId && session.id === receipt.sessionId
					&& (accessValid(session, now) || refreshValid(session, now))) {
					return receipt.returnTo ? { ...session, returnTo: receipt.returnTo } : session;
				}
			}
		}
		if (!transaction) {
			throw new NotOrganicPublicClientError("Not Organic sign-in could not be verified in this tab. Return to the browser tab where you started signing in, or start the connection again.");
		}
		if (!state || !this.matchesAuthorization(transaction, state) || typeof transaction.verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(transaction.verifier)) {
			throw new NotOrganicPublicClientError("Not Organic sign-in could not be verified. Start the connection again.");
		}
		if (search.has("error")) {
			try { writeJson(TRANSACTION_KEY, { ...transaction, failedCallback: true }); }
			catch { /* Keep the matched refusal even if browser storage disallows writes. */ }
			const { callbackAuthorizationFailure, isTerminalInviteRefusal } = await import("./authorization-contract");
			const failure = callbackAuthorizationFailure(search, this.failureOptions(transaction, "Not Organic sign-in was not approved. Try connecting again."));
			if (failure.code === "email_not_verified") captureEmailVerification({ code: failure.code }, "callback", transaction.returnTo, transaction.requiredScopes);
			if (transaction.invite && isTerminalInviteRefusal(failure.code)) await this.retireRefusedInvite(transaction, failure.code);
			throw failure;
		}
		if (!code || transaction.failedCallback || (transaction.inviteKey && inviteRetirement(transaction.inviteKey))) {
			const { authorizationFailure } = await import("./authorization-contract");
			throw authorizationFailure(null, this.failureOptions(transaction, "Not Organic sign-in could not be verified. Start the connection again."));
		}
		let exchanges = pendingExchanges.get(storage);
		if (!exchanges) pendingExchanges.set(storage, exchanges = new Map());
		const key = JSON.stringify([this.config.issuer, this.config.clientId, this.config.redirectUri, state, code]);
		const pending = exchanges.get(key);
		if (pending) return pending;
		const activeExchanges = exchanges;
		const exchange = this.exchangeAuthorization(code, transaction).finally(() => activeExchanges.delete(key));
		exchanges.set(key, exchange);
		return exchange;
	}

	private async exchangeAuthorization(code: string, transaction: AuthorizationTransaction): Promise<NotOrganicProviderSession> {
		const response = await this.fetcher(`${this.config.issuer}/v1/public/token`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code, code_verifier: transaction.verifier, client_id: this.config.clientId, redirect_uri: this.config.redirectUri, dpop_jwk: await dpopPublicJwk(), device_session: true, device_name: DEVICE_NAME }),
		}).catch(async () => {
			const { authorizationFailure } = await import("./authorization-contract");
			if (readJson<AuthorizationTransaction>(TRANSACTION_KEY)?.state !== transaction.state) {
				throw new NotOrganicPublicClientError("Not Organic sign-in could not be verified. Start the connection again.");
			}
			throw authorizationFailure(null, this.failureOptions(transaction, "Not Organic could not finish sign-in. Check your connection and try again."));
		});
		const token = await response.json().catch(() => null) as Partial<NotOrganicPublicToken> | null;
		const { INVITE_LESSON_SCOPES, authorizationFailure, authorizationTokenFailure, isTerminalInviteRefusal } = await import("./authorization-contract");
		const options = {
			...this.failureOptions(transaction, "Not Organic could not finish sign-in. Try connecting again."),
			status: response.status, supportId: response.headers.get("x-notorganic-support-id"),
		};
		if (!response.ok) {
			const failure = authorizationFailure(token, options);
			if (failure.code === "email_not_verified" && readJson<AuthorizationTransaction>(TRANSACTION_KEY)?.state === transaction.state) {
				captureEmailVerification(token, "exchange", transaction.returnTo, transaction.requiredScopes);
			}
			if (isTerminalInviteRefusal(failure.code)) await this.retireRefusedInvite(transaction, failure.code);
			throw failure;
		}
		const session = token && sessionFromToken(token, { id: crypto.randomUUID(), returnTo: options.continuation.returnTo });
		if (!session) throw authorizationFailure(null, options);
		const tokenFailure = authorizationTokenFailure(token, options);
		if (tokenFailure) throw tokenFailure;
		const granted = new Set(session.scope.split(/\s+/));
		if (transaction.requiredScopes?.some(scope => !granted.has(scope))) {
			if (transaction.invite || transaction.lessonSignIn || INVITE_LESSON_SCOPES.every(scope => transaction.requiredScopes?.includes(scope))) {
				throw authorizationFailure(null, { ...options, fallback: "Not Organic could not authorize Keating lesson access. Try signing in again." });
			}
			throw new NotOrganicPublicClientError("Not Organic did not approve access to the selected model. Choose another model or try signing in again.");
		}
		const codeHash = await sha256Base64Url(code);
		const consumedInvite = transaction.invite ? transaction.inviteKey ?? await this.inviteKey(transaction.invite) : undefined;
		// Signing out or starting a newer login while the request was in flight
		// cancels its authority to replace the current session/transaction.
		const current = readJson<AuthorizationTransaction>(TRANSACTION_KEY);
		if (current?.state !== transaction.state || current.failedCallback
			|| Date.now() - transaction.createdAt >= AUTHORIZATION_TTL) {
			throw new NotOrganicPublicClientError("Not Organic sign-in could not be verified. Start the connection again.");
		}
		writeSession(session);
		clearPendingEmailVerification();
		if (consumedInvite) this.markInviteRetired(consumedInvite, "redeemed");
		// The receipt is tab-scoped: it is honoured for AUTHORIZATION_TTL and removed only by the next sign-in or
		// sign-out in this tab. It holds the destination until the callback page navigates (forgetCompletedDestination).
		writeJson(RECEIPT_KEY, { state: transaction.state, issuer: transaction.issuer, clientId: transaction.clientId, redirectUri: transaction.redirectUri, createdAt: transaction.createdAt, codeHash, sessionId: session.id!, ...(session.returnTo ? { returnTo: session.returnTo } : {}) } satisfies AuthorizationReceipt);
		requireBrowserStorage().removeItem(TRANSACTION_KEY);
		return session;
	}

	private failureOptions(transaction: AuthorizationTransaction, fallback: string) {
		return {
			authority: this.config.authorizationUrl,
			continuation: {
				returnTo: safeAuthorizationReturnTo(transaction.returnTo),
				requiredScopes: transaction.requiredScopes,
				invite: transaction.invite,
				afterConfirmation: transaction.afterConfirmation,
				signup: transaction.signup,
			},
			fallback,
		};
	}

	async request(path: string, init: RequestInit = {}): Promise<Response> {
		const url = new URL(path, `${this.config.issuer}/`).toString();
		const headers = await this.headersFor(init.method ?? "GET", url, init.headers);
		const method = (init.method ?? "GET").toUpperCase();
		if (method !== "GET" && method !== "HEAD" && !headers.has("idempotency-key")) {
			headers.set("idempotency-key", requestId());
		}
		const response = await this.fetcher(url, { ...init, headers });
		await this.observeVerificationResponse(response, headers.get("authorization"));
		return response;
	}

	async headersFor(method: string, url: string, initial?: HeadersInit): Promise<Headers> {
		const session = await this.activeSession();
		if (!session) throw new NotOrganicPublicClientError("Connect your Not Organic account to continue.");
		const headers = new Headers(initial);
		headers.set("authorization", `DPoP ${session.accessToken}`);
		headers.set("dpop", await dpopProof({ method, url, accessToken: session.accessToken }));
		return headers;
	}

	async signOut(): Promise<void> {
		clearPendingEmailVerification();
		const refreshToken = readSession()?.refreshToken;
		clearSession();
		// Invalidate callback authority immediately, even if revocation is slow.
		requireBrowserStorage().removeItem(TRANSACTION_KEY);
		requireBrowserStorage().removeItem(RECEIPT_KEY);
		requireBrowserStorage().removeItem(INVITE_INTENT_KEY);
		if (refreshToken) {
			// Best effort: the local session is already gone, and the key is deleted below.
			const url = `${this.config.issuer}/v1/public/device/revoke`;
			await dpopProof({ method: "POST", url, accessToken: refreshToken })
				.then(dpop => this.fetcher(url, { method: "POST", headers: { "content-type": "application/json", dpop }, body: JSON.stringify({ refresh_token: refreshToken }), signal: AbortSignal.timeout(5_000) }))
				.catch(() => undefined);
		}
		await deleteDpopKey();
	}
}
