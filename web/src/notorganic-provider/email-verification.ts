import {
	parseConfirmResponse,
	parseNotOrganicAccountRefusal,
	parseResendResponse,
	parseVerificationStatus,
	ticketUsable,
	verificationPortalUrl,
	type ConfirmOutcome,
	type ResendOutcome,
	type VerificationStatus,
} from "@keating/learner-contracts";
import type { NotOrganicPublicClient } from "./public-client";
import type { PendingEmailVerification } from "./email-verification-store";

export {
	EMAIL_UNCONFIRMED_EVENT,
	clearPendingEmailVerification,
	pendingEmailVerification,
	type PendingEmailVerification,
} from "./email-verification-store";

/** Same-origin relay for deployments where the gateway does not allow this origin (CORS). */
export const VERIFICATION_PROXY_PATH = "/api/notorganic/verification";
const GATEWAY_PATH = "/v1/account/verification";

type Action = "status" | "resend" | "confirm" | "email";
const ACTION_PATH: Record<Action, string> = { status: "", resend: "/resend", confirm: "/confirm", email: "/email" };

export class VerificationUnknownError extends Error {}

export interface EmailVerificationApi {
	readonly canUseCode: boolean;
	readonly portalUrl?: string;
	status(): Promise<VerificationStatus>;
	resend(): Promise<ResendOutcome>;
	confirm(code: string): Promise<ConfirmOutcome>;
	changeEmail(email: string): Promise<{ ok: true; resendAvailableAt?: number } | { ok: false; message: string }>;
}

/**
 * Calls the gateway's verification endpoints with the refusal's ticket
 * (`Authorization: Verification <ticket>`) or, without one, the signed-in DPoP
 * session. If the browser cannot reach the gateway directly, it retries once
 * through Keating's relay. The ticket is never written to logs.
 */
export function createEmailVerificationApi(input: {
	pending: PendingEmailVerification | null;
	client: NotOrganicPublicClient | null;
	fetcher?: typeof fetch;
	now?: () => number;
}): EmailVerificationApi {
	const { pending, client } = input;
	const fetcher = input.fetcher ?? globalThis.fetch.bind(globalThis);
	const now = input.now ?? Date.now;
	const verification = pending?.verification ?? null;
	let hasSession = false;
	try { hasSession = !!client?.getSession(); } catch { /* Storage blocked: no session. */ }
	const canUseCode = !!client && (ticketUsable(verification, now()) || hasSession);
	const portalUrl = verification?.url && client ? verificationPortalUrl(verification.url, client.config.redirectUri) : undefined;

	async function call(action: Action, body?: unknown): Promise<{ status: number; body: unknown; headers: Headers }> {
		if (!client) throw new Error("This Keating deployment has not enabled Not Organic sign-in.");
		const method = action === "status" ? "GET" : "POST";
		const path = `${GATEWAY_PATH}${ACTION_PATH[action]}`;
		const init: RequestInit = { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
		const headers = new Headers(body !== undefined ? { "content-type": "application/json" } : {});
		let response: Response;
		if (ticketUsable(verification, now())) {
			headers.set("authorization", `Verification ${verification.ticket}`);
			const url = `${client.config.issuer}${path}`;
			try {
				response = await fetcher(url, { ...init, headers, credentials: "omit" });
			} catch (cause) {
				if (!(cause instanceof TypeError)) throw cause;
				// Network or CORS refusal: retry through Keating's own relay.
				response = await fetcher(`${VERIFICATION_PROXY_PATH}/${action}`, { ...init, headers, credentials: "same-origin" });
			}
		} else {
			response = await client.request(path, { ...init, headers });
		}
		return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
	}

	function unknown(status: number, body: unknown): never | void {
		const refusal = parseNotOrganicAccountRefusal(status, body);
		if (refusal?.code === "verification_unknown") throw new VerificationUnknownError(refusal.message);
	}

	return {
		canUseCode,
		...(portalUrl ? { portalUrl } : {}),
		async status() {
			const result = await call("status");
			unknown(result.status, result.body);
			const status = result.status >= 200 && result.status < 300 ? parseVerificationStatus(result.body) : null;
			if (!status) throw new Error("We couldn’t check your confirmation just now. Try again.");
			return status;
		},
		async resend() {
			const result = await call("resend");
			unknown(result.status, result.body);
			return parseResendResponse(result.status, result.body, now(), result.headers.get("retry-after"));
		},
		async confirm(code) {
			const result = await call("confirm", { code });
			unknown(result.status, result.body);
			return parseConfirmResponse(result.status, result.body);
		},
		async changeEmail(email) {
			const result = await call("email", { email: email.trim() });
			unknown(result.status, result.body);
			if (result.status >= 200 && result.status < 300) {
				const resend = parseResendResponse(result.status, result.body, now());
				return resend.kind === "sent" && resend.resendAvailableAt ? { ok: true, resendAvailableAt: resend.resendAvailableAt } : { ok: true };
			}
			const envelope = (result.body as { error?: { message?: unknown }; message?: unknown } | null);
			const message = typeof envelope?.error?.message === "string" ? envelope.error.message : typeof envelope?.message === "string" ? envelope.message : undefined;
			if (result.status === 429) return { ok: false, message: message ?? "Too many changes. Wait a moment and try again." };
			return { ok: false, message: message ?? "We couldn’t change the address. Check it and try again." };
		},
	};
}
