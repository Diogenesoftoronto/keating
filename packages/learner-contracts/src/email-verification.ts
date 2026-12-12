/**
 * Not Organic email confirmation: the provider refuses an unconfirmed account
 * with `403 email_not_verified`. This module parses that refusal and the
 * verification endpoints, and holds the confirm-email state machine shared by
 * the web dialog and the mobile sheet. It is pure: no fetch, no storage.
 *
 * The verification ticket is a bearer credential. Callers keep it in memory or
 * tab/session-scoped storage only, and never log it.
 */

export const VERIFICATION_CODE_LENGTH = 6;
export const VERIFICATION_RETURN_PATH = "/notorganic/callback";
const MAX_TICKET_LENGTH = 4_096;

export interface EmailVerificationHandoff {
	/** Hosted confirmation page. Absent when the provider predates the handoff. */
	url?: string;
	emailHint?: string;
	ticket?: string;
	ticketExpiresAt?: number;
	resendAvailableAt?: number;
}

export type NotOrganicAccountRefusal =
	| { code: "email_not_verified"; status: number; message: string; verification: EmailVerificationHandoff | null }
	| { code: "verification_unknown"; status: number; message: string; retryAfterMs?: number };

export const EMAIL_NOT_VERIFIED_MESSAGE = "Confirm your email to get started.";
export const VERIFICATION_UNKNOWN_MESSAGE = "Not Organic couldn’t check your email confirmation just now. Try again in a moment.";

type Json = Record<string, unknown>;
const record = (value: unknown): Json | null => value && typeof value === "object" && !Array.isArray(value) ? value as Json : null;
const text = (value: unknown, max = 512): string | undefined =>
	typeof value === "string" && value.trim() && value.length <= max ? value.trim() : undefined;

/** Accepts epoch seconds, epoch milliseconds or an ISO timestamp. */
export function parseProviderInstant(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e12 ? Math.round(value * 1_000) : Math.round(value);
	if (typeof value === "string" && value.trim()) {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

function safePortalUrl(value: unknown): string | undefined {
	const raw = text(value, 2_048);
	if (!raw) return undefined;
	try {
		const url = new URL(raw);
		const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (url.username || url.password) return undefined;
		return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

function safeTicket(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_TICKET_LENGTH && /^[\x21-\x7e]+$/u.test(value) ? value : undefined;
}

export function parseVerificationHandoff(value: unknown): EmailVerificationHandoff | null {
	const source = record(value);
	if (!source) return null;
	const handoff: EmailVerificationHandoff = {};
	const url = safePortalUrl(source.url);
	const emailHint = text(source.email_hint, 320);
	const ticket = safeTicket(source.ticket);
	const ticketExpiresAt = parseProviderInstant(source.ticket_expires_at);
	const resendAvailableAt = parseProviderInstant(source.resend_available_at);
	if (url) handoff.url = url;
	if (emailHint) handoff.emailHint = emailHint;
	if (ticket) handoff.ticket = ticket;
	if (ticketExpiresAt) handoff.ticketExpiresAt = ticketExpiresAt;
	if (resendAvailableAt) handoff.resendAvailableAt = resendAvailableAt;
	return Object.keys(handoff).length ? handoff : null;
}

/** The provider's error envelope: `{ error: { code, message, ... } }` or the same fields at the top level. */
function errorEnvelope(body: unknown): Json | null {
	const root = record(body);
	if (!root) return null;
	return record(root.error) ?? root;
}

export function providerErrorCode(body: unknown): string | undefined {
	return text(errorEnvelope(body)?.code, 128);
}

/** Recognises the account refusals this flow handles; any other failure returns null. */
export function parseNotOrganicAccountRefusal(status: number, body: unknown): NotOrganicAccountRefusal | null {
	const envelope = errorEnvelope(body);
	const code = text(envelope?.code, 128);
	if (code === "email_not_verified" && (status === 403 || status === 401)) {
		const root = record(body);
		return {
			code,
			status,
			message: text(envelope?.message) ?? EMAIL_NOT_VERIFIED_MESSAGE,
			verification: parseVerificationHandoff(envelope?.verification ?? root?.verification),
		};
	}
	if (code === "verification_unknown" && status >= 500) {
		const retryAfterMs = typeof envelope?.retry_after_ms === "number" && Number.isFinite(envelope.retry_after_ms) && envelope.retry_after_ms >= 0
			? envelope.retry_after_ms : undefined;
		return { code, status, message: text(envelope?.message) ?? VERIFICATION_UNKNOWN_MESSAGE, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
	}
	return null;
}

export function ticketUsable(handoff: EmailVerificationHandoff | null | undefined, now = Date.now()): handoff is EmailVerificationHandoff & { ticket: string } {
	return !!handoff?.ticket && (handoff.ticketExpiresAt === undefined || handoff.ticketExpiresAt > now + 5_000);
}

/** The hosted confirmation page, told to come back to Keating's allow-listed callback. */
export function verificationPortalUrl(portal: string, returnTo: string): string | undefined {
	const safe = safePortalUrl(portal);
	if (!safe) return undefined;
	const url = new URL(safe);
	url.searchParams.set("return_to", returnTo);
	return url.toString();
}

export interface VerificationStatus {
	confirmed: boolean;
	emailHint?: string;
	sentAt?: number;
	resendAvailableAt?: number;
}

export function parseVerificationStatus(body: unknown): VerificationStatus | null {
	const source = record(body);
	const value = record(source?.verification) ?? source;
	if (!value || typeof value.confirmed !== "boolean") return null;
	const status: VerificationStatus = { confirmed: value.confirmed };
	const emailHint = text(value.email_hint, 320);
	const sentAt = parseProviderInstant(value.sent_at);
	const resendAvailableAt = parseProviderInstant(value.resend_available_at);
	if (emailHint) status.emailHint = emailHint;
	if (sentAt) status.sentAt = sentAt;
	if (resendAvailableAt) status.resendAvailableAt = resendAvailableAt;
	return status;
}

export type ResendOutcome =
	| { kind: "sent"; resendAvailableAt?: number }
	| { kind: "rate_limited"; resendAvailableAt: number }
	| { kind: "failed"; message: string };

export function parseResendResponse(status: number, body: unknown, now = Date.now(), retryAfterHeader?: string | null): ResendOutcome {
	if (status >= 200 && status < 300) {
		const resendAvailableAt = parseProviderInstant(record(body)?.resend_available_at);
		return resendAvailableAt ? { kind: "sent", resendAvailableAt } : { kind: "sent" };
	}
	const envelope = errorEnvelope(body);
	if (status === 429 || envelope?.code === "verification_rate_limited") {
		const retryMs = typeof envelope?.retry_after_ms === "number" && Number.isFinite(envelope.retry_after_ms) && envelope.retry_after_ms >= 0
			? envelope.retry_after_ms
			: retryAfterHeader && /^\d+$/u.test(retryAfterHeader) ? Number(retryAfterHeader) * 1_000 : 60_000;
		return { kind: "rate_limited", resendAvailableAt: now + retryMs };
	}
	return { kind: "failed", message: text(envelope?.message) ?? "We couldn’t send a new code. Try again in a moment." };
}

export type ConfirmOutcome =
	| { kind: "confirmed" }
	| { kind: "invalid"; message: string }
	| { kind: "expired"; message: string }
	| { kind: "failed"; message: string };

export function parseConfirmResponse(status: number, body: unknown): ConfirmOutcome {
	const envelope = errorEnvelope(body);
	if (status >= 200 && status < 300) {
		return record(body)?.confirmed === false
			? { kind: "invalid", message: "That code didn’t match. Check the latest email and try again." }
			: { kind: "confirmed" };
	}
	if (status === 400 || envelope?.code === "verification_code_invalid") {
		return { kind: "invalid", message: "That code didn’t match. Check the latest email and try again." };
	}
	if (status === 410 || envelope?.code === "verification_code_expired") {
		return { kind: "expired", message: "That code has expired. Send a new one to continue." };
	}
	return { kind: "failed", message: text(envelope?.message) ?? "We couldn’t confirm your email just now. Try again." };
}

export type VerificationReturn =
	| { kind: "confirmed" }
	| { kind: "error"; code: string; supportId?: string; message: string };

const RETURN_ERROR_MESSAGES: Record<string, string> = {
	expired: "That confirmation link has expired. Send a new code below.",
	link_expired: "That confirmation link has expired. Send a new code below.",
	already_used: "That confirmation link was already used. If you still see this, send a new code.",
	invalid: "That confirmation link isn’t valid. Enter the code from your email instead.",
	mismatch: "That link was for a different address. Check the address below or change it.",
};

/** Reads `?confirmed=1` or `?confirmation_error=<code>&support_id=…` from the portal's return. */
export function parseVerificationReturn(search: URLSearchParams): VerificationReturn | null {
	if (search.get("confirmed") === "1") return { kind: "confirmed" };
	const code = search.get("confirmation_error");
	if (code === null) return null;
	const safeCode = /^[a-z0-9_]{1,64}$/u.test(code) ? code : "unknown";
	const supportId = search.get("support_id");
	return {
		kind: "error",
		code: safeCode,
		...(supportId && /^[A-Za-z0-9_-]{1,128}$/u.test(supportId) ? { supportId } : {}),
		message: RETURN_ERROR_MESSAGES[safeCode] ?? "We couldn’t confirm your email from that link. Enter the code from your email instead.",
	};
}

export function normalizeVerificationCode(value: string): string {
	return value.replace(/\D+/gu, "").slice(0, VERIFICATION_CODE_LENGTH);
}

/** Masks a full address the learner just typed; provider hints are shown as given. */
export function maskEmail(value: string): string {
	const at = value.lastIndexOf("@");
	if (at < 1) return value;
	const local = value.slice(0, at);
	const keep = local.length > 3 ? 2 : 1;
	return `${local.slice(0, keep)}${"•".repeat(Math.min(Math.max(local.length - keep, 1), 6))}${value.slice(at)}`;
}

export function plausibleEmail(value: string): boolean {
	return value.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim());
}

export function secondsUntil(instant: number | undefined, now = Date.now()): number {
	return instant === undefined ? 0 : Math.max(0, Math.ceil((instant - now) / 1_000));
}

export function formatCountdown(seconds: number): string {
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return minutes ? `${minutes}:${String(rest).padStart(2, "0")}` : `${rest}s`;
}

// ── State machine ────────────────────────────────────────────────────────────

export type ConfirmPhase =
	| "entering"   // waiting for a code
	| "submitting" // code sent for checking
	| "changing"   // editing the address
	| "saving"     // new address submitted
	| "confirmed"; // done; the blocked action may resume

export interface ConfirmEmailState {
	phase: ConfirmPhase;
	code: string;
	emailHint?: string;
	resendAvailableAt?: number;
	resending: boolean;
	/** Short confirmation shown after resend or address change. */
	notice?: string;
	/** Problem with the code or a request; shown as an alert. */
	error?: string;
	errorKind?: "invalid" | "expired" | "failed" | "portal" | "unknown";
	supportId?: string;
	/** True when there is a ticket or session to call the verification API with. */
	canUseCode: boolean;
	portalUrl?: string;
}

export type ConfirmEmailEvent =
	| { type: "code"; value: string }
	| { type: "submit" }
	| { type: "confirm-result"; outcome: ConfirmOutcome }
	| { type: "resend" }
	| { type: "resend-result"; outcome: ResendOutcome }
	| { type: "change-start" }
	| { type: "change-cancel" }
	| { type: "change-submit" }
	| { type: "change-result"; ok: true; email: string; resendAvailableAt?: number }
	| { type: "change-result"; ok: false; message: string }
	| { type: "status"; status: VerificationStatus }
	| { type: "portal-return"; result: VerificationReturn }
	| { type: "unknown"; message: string };

export function initialConfirmEmailState(input: { verification: EmailVerificationHandoff | null; canUseCode: boolean; portalUrl?: string }): ConfirmEmailState {
	return {
		phase: "entering",
		code: "",
		resending: false,
		canUseCode: input.canUseCode,
		...(input.verification?.emailHint ? { emailHint: input.verification.emailHint } : {}),
		...(input.verification?.resendAvailableAt ? { resendAvailableAt: input.verification.resendAvailableAt } : {}),
		...(input.portalUrl ? { portalUrl: input.portalUrl } : {}),
	};
}

const clearMessages = ({ notice: _notice, error: _error, errorKind: _kind, supportId: _support, ...rest }: ConfirmEmailState) => rest;

export function confirmEmailReducer(state: ConfirmEmailState, event: ConfirmEmailEvent): ConfirmEmailState {
	if (state.phase === "confirmed") return state;
	switch (event.type) {
		case "code": {
			if (state.phase !== "entering") return state;
			const code = normalizeVerificationCode(event.value);
			// Editing a rejected code clears the rejection; an expired code still needs a new one.
			return state.errorKind === "invalid" || state.errorKind === "failed" ? { ...clearMessages(state), code } : { ...state, code };
		}
		case "submit":
			if (state.phase !== "entering" || !state.canUseCode || state.code.length !== VERIFICATION_CODE_LENGTH) return state;
			return { ...clearMessages(state), phase: "submitting" };
		case "confirm-result":
			if (state.phase !== "submitting") return state;
			if (event.outcome.kind === "confirmed") return { ...clearMessages(state), phase: "confirmed" };
			return { ...state, phase: "entering", code: "", error: event.outcome.message, errorKind: event.outcome.kind };
		case "resend":
			if (state.resending || state.phase === "submitting" || state.phase === "saving") return state;
			return { ...state, resending: true, notice: undefined };
		case "resend-result": {
			if (!state.resending) return state;
			const outcome = event.outcome;
			if (outcome.kind === "sent") {
				const base = state.errorKind === "expired" ? clearMessages(state) : state;
				return { ...base, resending: false, code: "", notice: "We sent a new code.", ...(outcome.resendAvailableAt ? { resendAvailableAt: outcome.resendAvailableAt } : {}) };
			}
			if (outcome.kind === "rate_limited") return { ...state, resending: false, resendAvailableAt: outcome.resendAvailableAt, notice: "A code was sent recently. You can ask for another when the timer ends." };
			return { ...state, resending: false, error: outcome.message, errorKind: "failed" };
		}
		case "change-start":
			return state.phase === "entering" ? { ...clearMessages(state), phase: "changing" } : state;
		case "change-cancel":
			return state.phase === "changing" ? { ...clearMessages(state), phase: "entering" } : state;
		case "change-submit":
			return state.phase === "changing" ? { ...clearMessages(state), phase: "saving" } : state;
		case "change-result":
			if (state.phase !== "saving") return state;
			return event.ok
				? { ...clearMessages(state), phase: "entering", code: "", emailHint: maskEmail(event.email), notice: `We sent a code to ${maskEmail(event.email)}.`, ...(event.resendAvailableAt ? { resendAvailableAt: event.resendAvailableAt } : {}) }
				: { ...state, phase: "changing", error: event.message, errorKind: "failed" };
		case "status":
			if (event.status.confirmed) return { ...clearMessages(state), phase: "confirmed" };
			return {
				...state,
				...(event.status.emailHint ? { emailHint: event.status.emailHint } : {}),
				...(event.status.resendAvailableAt ? { resendAvailableAt: event.status.resendAvailableAt } : {}),
			};
		case "portal-return":
			return event.result.kind === "confirmed"
				? { ...clearMessages(state), phase: "confirmed" }
				: { ...clearMessages(state), phase: "entering", error: event.result.message, errorKind: "portal", ...(event.result.supportId ? { supportId: event.result.supportId } : {}) };
		case "unknown":
			return { ...state, phase: state.phase === "submitting" ? "entering" : state.phase === "saving" ? "changing" : state.phase, error: event.message, errorKind: "unknown" };
	}
}
