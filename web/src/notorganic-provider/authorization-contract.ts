/** Wire adapter for the NotOrganic invite, verification and authorization contract. */
import { appAuthorizationReturnTo, NotOrganicPublicClientError } from "./public-client";
import { providerCopy, validSupportId, verificationCopy, walletCopy } from "./gateway-failure";

export interface NotOrganicAuthorizationContinuation {
	invite?: string;
	returnTo: string;
	requiredScopes?: readonly string[];
	afterConfirmation?: boolean;
	signup?: boolean;
}

export const INVITE_LESSON_SCOPES = ["infer:text", "web:search", "judgement:evaluate"] as const;

export function firstChatSignInScopes(returnTo: string, hasSession: boolean, requested: readonly string[]): readonly string[] {
	return !hasSession && /^\/chat(?:[?#]|$)/.test(returnTo)
		? [...new Set([...requested, ...INVITE_LESSON_SCOPES])]
		: requested;
}

const inviteCopy = {
	invite_invalid: "This invite code is invalid. Check the code or ask for a new invite.",
	invite_expired: "This invite has expired. Ask for a new invite.",
	invite_already_redeemed: "This invite was already used by another account. Use the original account or ask for a new invite.",
};
const copy = {
	...verificationCopy, ...inviteCopy, ...walletCopy, ...providerCopy,
	invalid_authorization: "Your Not Organic sign-in expired or was rejected. Try signing in again.",
	rate_limited: "Not Organic received too many requests. Wait a moment and try again.",
	storage_quota_exceeded: "Your Not Organic account is out of storage.",
};
type AuthorizationFailureCode = keyof typeof copy | "connection_failed";
type EmailVerificationStatus = "confirmed" | "unconfirmed" | "unknown";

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

export function inviteEntry(search: URLSearchParams, pending?: { invite: string; returnTo?: string }): { invite?: string; returnTo?: string; afterConfirmation: boolean } | null {
	const afterConfirmation = singleParameter(search, "confirmed") === "1";
	if (search.has("confirmation_error") || search.has("error")) return null;
	if (!afterConfirmation && (search.has("state") || search.has("code") || !search.has("invite"))) return null;
	const invite = readInvite(search);
	return {
		invite: invite ?? pending?.invite,
		returnTo: appAuthorizationReturnTo(singleParameter(search, "returnTo")) ?? (search.has("returnTo") ? undefined : pending?.returnTo),
		afterConfirmation: afterConfirmation && Boolean(invite ?? pending?.invite),
	};
}

export function inviteEntryHref(returnTo: string): string {
	return `/notorganic/callback?${new URLSearchParams({ invite: "", returnTo })}`;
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

export function emailVerificationStatus(value: unknown): EmailVerificationStatus | undefined {
	const { emailVerificationStatus: status, emailConfirmed, email_verified: verifiedToken } = record(value);
	if (emailConfirmed !== undefined && verifiedToken !== undefined && emailConfirmed !== verifiedToken) return "unknown";
	const valueFromAuthority = emailConfirmed !== undefined ? emailConfirmed : verifiedToken;
	if (valueFromAuthority !== undefined && valueFromAuthority !== null && typeof valueFromAuthority !== "boolean") return "unknown";
	const fromConfirmed = valueFromAuthority === true ? "confirmed" : valueFromAuthority === false ? "unconfirmed"
		: valueFromAuthority === null ? "unknown" : undefined;
	if (status === undefined) return fromConfirmed;
	if (status !== "confirmed" && status !== "unconfirmed" && status !== "unknown") return "unknown";
	return fromConfirmed === undefined || fromConfirmed === status ? status : "unknown";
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
	const value = error.code ?? envelope.code ?? envelope.error;
	const code = typeof value === "string" && Object.hasOwn(copy, value)
		? value as keyof typeof copy
		: options.status === 402 ? "insufficient_funds" : "connection_failed";
	const message = code === "connection_failed" ? options.fallback : copy[code];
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
	return new NotOrganicAuthorizationError(code, message, continuation, recovery, supportId, options.status);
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

export function authorizationAccountFailure(
	payload: unknown,
	options: Parameters<typeof authorizationFailure>[1],
	requireStatus = false,
): NotOrganicAuthorizationError | null {
	const envelope = record(payload);
	const account = record(envelope.account ?? payload);
	const status = emailVerificationStatus(account) ?? emailVerificationStatus(envelope);
	if (status === "unconfirmed") return authorizationFailure({ ...envelope, ...account, code: "email_not_verified" }, options);
	if (status === "unknown" || (requireStatus && status === undefined)) return authorizationFailure({ code: "verification_unknown" }, options);
	return null;
}
