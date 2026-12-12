import {
  parseConfirmResponse,
  parseNotOrganicAccountRefusal,
  parseResendResponse,
  parseVerificationStatus,
  ticketUsable,
  verificationPortalUrl,
  type ConfirmOutcome,
  type EmailVerificationHandoff,
  type NotOrganicAccountRefusal,
  type ResendOutcome,
  type VerificationStatus,
} from "@keating/learner-contracts";
import type { NotOrganicAccountConfig, NotOrganicDeviceSession } from "./contracts";
import { defaultNotOrganicAccountConfig } from "./contracts";

/** Not Organic knows this learner but their email is not confirmed. The device session is kept. */
export class NotOrganicEmailNotVerifiedError extends Error {
  readonly code = "email_not_verified";
  constructor(readonly refusal: Extract<NotOrganicAccountRefusal, { code: "email_not_verified" }>) {
    super(refusal.message);
    this.name = "NotOrganicEmailNotVerifiedError";
  }
}

/** Not Organic could not check confirmation (503). Transient. */
export class NotOrganicVerificationUnknownError extends Error {
  readonly code = "verification_unknown";
  constructor(readonly refusal: Extract<NotOrganicAccountRefusal, { code: "verification_unknown" }>) {
    super(refusal.message);
    this.name = "NotOrganicVerificationUnknownError";
  }
}

export interface PendingMobileVerification {
  verification: EmailVerificationHandoff | null;
  reason: "exchange" | "refresh" | "request";
  createdAt: number;
}

/**
 * The handoff, including its bearer ticket, lives only in memory: it is never
 * written to SecureStore, AsyncStorage or logs. Restarting the app falls back
 * to a fresh sign-in, which yields a new ticket.
 */
let pending: PendingMobileVerification | null = null;
const listeners = new Set<(value: PendingMobileVerification | null) => void>();

export function pendingMobileVerification(): PendingMobileVerification | null {
  return pending;
}

export function subscribeMobileVerification(listener: (value: PendingMobileVerification | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: PendingMobileVerification | null): void {
  pending = next;
  for (const listener of listeners) listener(next);
}

export function clearMobileVerification(): void {
  publish(null);
}

/** Typed error for a provider refusal, remembering the confirm-email handoff. Null for any other failure. */
export function mobileAccountRefusalError(status: number, body: unknown, reason: PendingMobileVerification["reason"]): Error | null {
  const refusal = parseNotOrganicAccountRefusal(status, body);
  if (!refusal) return null;
  if (refusal.code === "verification_unknown") return new NotOrganicVerificationUnknownError(refusal);
  publish({ verification: refusal.verification ?? pending?.verification ?? null, reason, createdAt: Date.now() });
  return new NotOrganicEmailNotVerifiedError(refusal);
}

export interface MobileVerificationTransport {
  fetch: typeof fetch;
  /** Authorization headers for the signed-in device session, when there is one. */
  sessionHeaders?: (url: string, method: string) => Promise<Headers | null>;
}

export interface MobileVerificationApi {
  readonly canUseCode: boolean;
  readonly portalUrl?: string;
  status(): Promise<VerificationStatus>;
  resend(): Promise<ResendOutcome>;
  confirm(code: string): Promise<ConfirmOutcome>;
  changeEmail(email: string): Promise<{ ok: true; resendAvailableAt?: number } | { ok: false; message: string }>;
}

const ACTIONS = { status: "", resend: "/resend", confirm: "/confirm", email: "/email" } as const;

export function createMobileVerificationApi(input: {
  pending: PendingMobileVerification | null;
  session: NotOrganicDeviceSession | null;
  transport: MobileVerificationTransport;
  config?: NotOrganicAccountConfig;
  now?: () => number;
}): MobileVerificationApi {
  const config = input.config ?? defaultNotOrganicAccountConfig();
  const now = input.now ?? Date.now;
  const verification = input.pending?.verification ?? null;
  const canUseCode = ticketUsable(verification, now()) || (!!input.session && !!input.transport.sessionHeaders);
  const portalUrl = verification?.url ? verificationPortalUrl(verification.url, config.redirectUri) : undefined;

  async function call(action: keyof typeof ACTIONS, body?: unknown) {
    const url = `${config.issuer}/v1/account/verification${ACTIONS[action]}`;
    const method = action === "status" ? "GET" : "POST";
    let headers: Headers | null = null;
    if (ticketUsable(verification, now())) headers = new Headers({ authorization: `Verification ${verification.ticket}` });
    else headers = await input.transport.sessionHeaders?.(url, method) ?? null;
    if (!headers) throw new Error("Sign in again to confirm your email.");
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await input.transport.fetch(url, { method, headers, redirect: "error", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const parsed = await response.json().catch(() => null) as unknown;
    const refusal = parseNotOrganicAccountRefusal(response.status, parsed);
    if (refusal?.code === "verification_unknown") throw new NotOrganicVerificationUnknownError(refusal);
    return { status: response.status, body: parsed, headers: response.headers };
  }

  return {
    canUseCode,
    ...(portalUrl ? { portalUrl } : {}),
    async status() {
      const result = await call("status");
      const status = result.status >= 200 && result.status < 300 ? parseVerificationStatus(result.body) : null;
      if (!status) throw new Error("We couldn’t check your confirmation just now. Try again.");
      return status;
    },
    async resend() {
      const result = await call("resend");
      return parseResendResponse(result.status, result.body, now(), result.headers.get("retry-after"));
    },
    async confirm(code) {
      const result = await call("confirm", { code });
      return parseConfirmResponse(result.status, result.body);
    },
    async changeEmail(email) {
      const result = await call("email", { email: email.trim() });
      if (result.status >= 200 && result.status < 300) {
        const sent = parseResendResponse(result.status, result.body, now());
        return sent.kind === "sent" && sent.resendAvailableAt ? { ok: true, resendAvailableAt: sent.resendAvailableAt } : { ok: true };
      }
      const envelope = result.body as { error?: { message?: unknown } } | null;
      return { ok: false, message: typeof envelope?.error?.message === "string" ? envelope.error.message : "We couldn’t change the address. Check it and try again." };
    },
  };
}
