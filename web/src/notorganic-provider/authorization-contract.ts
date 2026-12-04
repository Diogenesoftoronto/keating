/** Wire adapter for the NotOrganic invite, verification and authorization contract. */
import { appAuthorizationReturnTo, NotOrganicPublicClientError } from "./public-client";
import { hostedFailureMarker, hostedRequestFailedCopy, isVerificationDenialCode, providerCopy, validSupportId, verificationCopy, walletCopy } from "./gateway-failure";

export interface NotOrganicAuthorizationContinuation {
	invite?: string;
	returnTo: string;
	requiredScopes?: readonly string[];
	afterConfirmation?: boolean;
	signup?: boolean;
}

const CHAT_TEXT_SCOPE = "infer:text";
export const INVITE_LESSON_SCOPES = [CHAT_TEXT_SCOPE, "web:search", "judgement:evaluate"] as const;

export function firstChatSignInScopes(returnTo: string, hasSession: boolean, required: readonly string[], appRootIsChat = false) {
	const route = returnTo.split(/[?#]/, 1)[0];
	const lessonSignIn = !hasSession && (route === "/chat" || (appRootIsChat && route === "/"));
	return lessonSignIn
		? { required: [...new Set([...required, CHAT_TEXT_SCOPE])], requestedScopes: INVITE_LESSON_SCOPES, lessonSignIn }
		: { required };
}

const inviteCopy = {
	invite_invalid: "This invite code is invalid. Check the code or ask for a new invite.",
	invite_expired: "This invite has expired. Ask for a new invite.",
	invite_already_redeemed: "This invite was already used by another account. Use the original account or ask for a new invite.",
};
export type InviteRetirement = keyof typeof inviteCopy | "redeemed";

export function isTerminalInviteRefusal(code: string): code is keyof typeof inviteCopy {
	return Object.hasOwn(inviteCopy, code);
}

export function retiredInviteFailure(retirement: InviteRetirement, returnTo: string): NotOrganicAuthorizationError {
	const code = retirement === "redeemed" ? "invite_already_redeemed" : retirement;
	const message = retirement === "redeemed" ? "This invite has already been used. Sign in with the account that used it, or enter another invite."
		: inviteCopy[retirement];
	return new NotOrganicAuthorizationError(code, message, { returnTo }, {});
}

const copy = {
	...verificationCopy, ...inviteCopy, ...walletCopy, ...providerCopy,
	invalid_authorization: "Your Not Organic sign-in expired or was rejected. Try signing in again.",
	rate_limited: "Not Organic received too many requests. Wait a moment and try again.",
	storage_quota_exceeded: "Your Not Organic account is out of storage.",
};
type AuthorizationFailureCode = keyof typeof copy | "connection_failed";

export class NotOrganicAuthorizationError extends NotOrganicPublicClientError {
	constructor(
		readonly code: AuthorizationFailureCode,
		message: string,
		readonly continuation: NotOrganicAuthorizationContinuation,
		readonly recovery: { resendUrl?: string; updateEmailUrl?: string; portalUrl?: string; emailHint?: string },
		readonly supportId?: string,
		readonly status?: number,
	) {
		super(message);
	}
}

export function readInvite(search: URLSearchParams): string | undefined {
	return singleParameter(search, "invite")?.trim() || undefined;
}

function singleParameter(search: URLSearchParams, field: string): string | undefined {
	const values = search.getAll(field);
	return values.length === 1 ? values[0] : undefined;
}

export function inviteEntry(search: URLSearchParams, pending?: { invite: string; returnTo?: string; afterConfirmation?: boolean }): { invite?: string; returnTo?: string; afterConfirmation: boolean } | null {
	const held = singleParameter(search, "newInvite") === "1" ? undefined : pending;
	const afterConfirmation = singleParameter(search, "confirmed") === "1";
	if (search.has("confirmation_error") || search.has("error")) return null;
	if (!afterConfirmation && (search.has("state") || search.has("code") || !search.has("invite"))) return null;
	const invite = readInvite(search);
	return {
		invite: invite ?? held?.invite,
		returnTo: appAuthorizationReturnTo(singleParameter(search, "returnTo")) ?? (search.has("returnTo") ? undefined : held?.returnTo),
		afterConfirmation: (afterConfirmation || (!invite && held?.afterConfirmation === true)) && Boolean(invite ?? held?.invite),
	};
}

export function inviteEntryHref(returnTo: string, options: { fresh?: boolean } = {}): string {
	const search = new URLSearchParams({ invite: "", returnTo });
	if (options.fresh) search.set("newInvite", "1");
	return `/notorganic/callback?${search}`;
}

export function addInviteParameters(url: URL, invite: string, returnTo: string, redirectUri: string): void {
	url.searchParams.set("invite", invite);
	url.searchParams.set("app", "keating");
	const continuation = new URL(redirectUri);
	continuation.searchParams.set("returnTo", returnTo);
	url.searchParams.set("return_to", continuation.href);
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function responseCode(envelope: Record<string, unknown>, error: Record<string, unknown>): unknown {
	return error.code ?? envelope.code ?? envelope.error;
}

const VERIFICATION_IN_PROGRESS = "verification_in_progress";

export function isVerificationOverlap(payload: unknown, status: number): boolean {
	if (status !== 409) return false;
	const envelope = record(payload);
	return responseCode(envelope, record(envelope.error)) === VERIFICATION_IN_PROGRESS;
}

function recoveryUrl(value: unknown, authority: string): string | undefined {
	if (typeof value !== "string" || !value.trim()) return;
	try {
		const url = new URL(value, authority);
		if ((url.protocol === "https:" || url.protocol === "http:")
			&& url.origin === new URL(authority).origin && !url.username && !url.password) return url.href;
	} catch { /* A malformed recovery URL is unusable. */ }
}

export function authorizationFailure(
	payload: unknown,
	options: {
		authority: string;
		continuation: NotOrganicAuthorizationContinuation;
		fallback: string;
		status?: number;
		supportId?: string | null;
	},
): NotOrganicAuthorizationError {
	const envelope = record(payload);
	const error = record(envelope.error);
	const value = responseCode(envelope, error);
	const mismatchedVerification = typeof value === "string" && Object.hasOwn(verificationCopy, value)
		&& options.status !== undefined && !isVerificationDenialCode(value, options.status);
	const code = typeof value === "string" && Object.hasOwn(copy, value) && !mismatchedVerification
		? value as keyof typeof copy
		: options.status === 402 ? "insufficient_funds" : "connection_failed";
	const fallback = value === VERIFICATION_IN_PROGRESS ? hostedRequestFailedCopy : options.fallback;
	const message = code === "connection_failed" ? fallback : copy[code];
	const hint = error.emailHint ?? envelope.emailHint;
	const supportId = validSupportId(options.supportId) ?? validSupportId(error.supportId) ?? validSupportId(envelope.supportId);
	const returnTo = appAuthorizationReturnTo(record(error.recovery ?? envelope.recovery).returnTo);
	const recovery = code === "email_not_verified" ? {
		resendUrl: recoveryUrl(error.resendUrl ?? envelope.resendUrl, options.authority),
		updateEmailUrl: recoveryUrl(error.updateEmailUrl ?? envelope.updateEmailUrl, options.authority),
		portalUrl: recoveryUrl(error.recoveryUrl ?? envelope.recoveryUrl, options.authority),
		emailHint: typeof hint === "string" && hint.length <= 254 ? hint : undefined,
	} : {};
	const continuation = returnTo ? { ...options.continuation, returnTo } : options.continuation;
	return new NotOrganicAuthorizationError(code, message,
		isTerminalInviteRefusal(code) ? { returnTo: continuation.returnTo } : continuation, recovery, supportId, options.status);
}

export function callbackAuthorizationFailure(
	search: URLSearchParams,
	options: Parameters<typeof authorizationFailure>[1],
): NotOrganicAuthorizationError {
	// OAuth redirects place the user-facing explanation in error_description.
	// Keating supplies the localized action for known codes and keeps the generic
	// fallback for unknown errors, which can contain provider diagnostics.
	return authorizationFailure({
		error: search.get("error"),
		error_description: search.get("error_description"),
		resendUrl: search.get("resendUrl"),
		updateEmailUrl: search.get("updateEmailUrl"),
		recoveryUrl: search.get("recovery_url") ?? search.get("recoveryUrl"),
		supportId: search.get("support_id"),
	}, options);
}

/** The portal can return a failed confirmation without an OAuth transaction. */
export function confirmationInviteFailure(search: URLSearchParams): NotOrganicAuthorizationError | null {
	if (!search.has("confirmation_error") || ["state", "code", "error"].some(key => search.has(key))) return null;
	const value = search.get("confirmation_error");
	const code = value && Object.hasOwn(inviteCopy, value) ? value : undefined;
	const returnTo = appAuthorizationReturnTo(singleParameter(search, "returnTo")) ?? "/chat";
	return authorizationFailure({ code, supportId: search.get("support_id") }, {
		authority: "", continuation: { returnTo }, fallback: "This invite could not be used.",
	});
}

export function gatewayAuthorizationFailure(
	payload: unknown,
	response: Response,
	fallback: string,
	authority = "",
): NotOrganicAuthorizationError {
	return authorizationFailure(payload, {
		authority,
		continuation: { returnTo: "/chat" },
		fallback,
		status: response.status,
		supportId: response.headers.get("x-notorganic-support-id"),
	});
}

/** The browser only trusts verification proof beside the issued access token. */
class MissingEmailVerificationProof extends NotOrganicAuthorizationError {}

export function authorizationTokenFailure(
	payload: unknown,
	options: Parameters<typeof authorizationFailure>[1],
): NotOrganicAuthorizationError | null {
	return record(payload).email_verified === true ? null : new MissingEmailVerificationProof(
		"verification_unknown", "Not Organic couldn’t verify your sign-in. Try again in a moment.",
		options.continuation, {}, validSupportId(options.supportId),
	);
}

export function rejectedHostedRequest(error: unknown): { message: string; status: number } | undefined {
	if (!(error instanceof NotOrganicAuthorizationError)) return;
	const code = error instanceof MissingEmailVerificationProof ? "verification_proof_missing"
		: error.status === 409 && error.code === "connection_failed" ? "request_failed" : error.code;
	const message = hostedFailureMarker(code, error.supportId);
	if (message) return { message, status: error.status ?? 503 };
}
