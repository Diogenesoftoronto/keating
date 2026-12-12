import { parseNotOrganicAccountRefusal, type EmailVerificationHandoff, type NotOrganicAccountRefusal } from "@keating/learner-contracts";

/**
 * The pending "confirm your email" handoff for this tab.
 *
 * The ticket is a short-lived bearer credential, so it lives only in this tab's
 * sessionStorage (it must survive the round trip through the hosted portal and
 * the callback page) and never in localStorage, logs or analytics.
 */
export interface PendingEmailVerification {
	verification: EmailVerificationHandoff | null;
	/** Where the blocked action began; resumed after confirmation. */
	returnTo: string;
	requiredScopes?: readonly string[];
	/** What the provider refused: the code exchange (no session yet), a session refresh, or an API request. */
	reason: "exchange" | "refresh" | "request" | "callback";
	createdAt: number;
}

export const EMAIL_UNCONFIRMED_EVENT = "keating:notorganic-email-unconfirmed";
const KEY = "keating.notorganic.email-verification";
const MAX_AGE = 60 * 60_000;

function tabStorage(): Storage | null {
	try {
		return typeof sessionStorage === "undefined" ? null : sessionStorage;
	} catch {
		return null;
	}
}

let memory: PendingEmailVerification | null = null;

export function pendingEmailVerification(now = Date.now()): PendingEmailVerification | null {
	const storage = tabStorage();
	let value = memory;
	if (storage) {
		try {
			const raw = storage.getItem(KEY);
			value = raw ? JSON.parse(raw) as PendingEmailVerification : null;
		} catch {
			value = null;
		}
	}
	if (!value || typeof value.returnTo !== "string" || !Number.isFinite(value.createdAt) || now - value.createdAt > MAX_AGE) {
		if (value) clearPendingEmailVerification();
		return null;
	}
	return value;
}

export function savePendingEmailVerification(value: PendingEmailVerification): void {
	memory = value;
	try {
		tabStorage()?.setItem(KEY, JSON.stringify(value));
	} catch { /* Blocked storage keeps the handoff for this page only. */ }
}

export function clearPendingEmailVerification(): void {
	memory = null;
	try {
		tabStorage()?.removeItem(KEY);
	} catch { /* Nothing stored. */ }
}

function currentPath(): string {
	const location = globalThis.location;
	return location ? `${location.pathname ?? "/"}${location.search ?? ""}` : "/chat";
}

export function captureEmailVerification(body: unknown, reason: PendingEmailVerification["reason"], returnTo?: string, requiredScopes?: readonly string[]): void {
	const refusal = parseNotOrganicAccountRefusal(403, body);
	if (refusal?.code === "email_not_verified") recordEmailNotVerified(refusal, { reason, returnTo, requiredScopes });
}

/**
 * Remember the refusal and tell the app to show the confirm-email prompt. Each handoff belongs to the current refusal.
 */
export function recordEmailNotVerified(
	refusal: Extract<NotOrganicAccountRefusal, { code: "email_not_verified" }>,
	options: { reason: PendingEmailVerification["reason"]; returnTo?: string; requiredScopes?: readonly string[] },
): PendingEmailVerification {
	const pending: PendingEmailVerification = {
		verification: refusal.verification,
		returnTo: options.returnTo ?? currentPath(),
		reason: options.reason,
		...(options.requiredScopes?.length ? { requiredScopes: options.requiredScopes } : {}),
		createdAt: Date.now(),
	};
	savePendingEmailVerification(pending);
	try {
		(globalThis as { window?: EventTarget }).window?.dispatchEvent(new CustomEvent(EMAIL_UNCONFIRMED_EVENT));
	} catch { /* No window (tests, workers). */ }
	return pending;
}
