import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { completeAuthorizationFromUrl, createAuthorizationRequest } from "../src/lib/notorganic-account/auth";
import { refreshDeviceSession, setAccountFetchForTests } from "../src/lib/notorganic-account/client";
import { accountCredentialKeysForTests, loadDeviceSession, saveDeviceSession, setAccountCredentialStoreForTests } from "../src/lib/notorganic-account/credentials";
import { setAccountCryptoAdapterForTests } from "../src/lib/notorganic-account/crypto";
import { setDeviceKeyAdapterForTests } from "../src/lib/notorganic-account/dpop";
import { NOTORGANIC_MOBILE_CLIENT_ID, NOTORGANIC_MOBILE_REDIRECT_URI, type NotOrganicAccountConfig } from "../src/lib/notorganic-account/contracts";
import {
  NotOrganicEmailNotVerifiedError,
  NotOrganicVerificationUnknownError,
  clearMobileVerification,
  createMobileVerificationApi,
  pendingMobileVerification,
  subscribeMobileVerification,
} from "../src/lib/notorganic-account/verification";

const config: NotOrganicAccountConfig = {
  issuer: "https://gateway.test",
  authorizationUrl: "https://identity.test/authorize",
  clientId: NOTORGANIC_MOBILE_CLIENT_ID,
  redirectUri: NOTORGANIC_MOBILE_REDIRECT_URI,
  scope: "infer:balanced wallet:read",
};
const refusal = (verification?: Record<string, unknown>) => Response.json({ error: { code: "email_not_verified", type: "permission_error", message: "Confirm your email to get started.", ...(verification ? { verification } : {}) } }, { status: 403 });
const handoff = { url: "https://portal.test/confirm", email_hint: "le•••@example.com", ticket: "vt_mobile-ticket", ticket_expires_at: Date.now() + 600_000 };
let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  setAccountCredentialStoreForTests({
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    deleteItem: async key => { values.delete(key); },
  });
  setAccountCryptoAdapterForTests({
    randomBytes: async length => new Uint8Array(length).fill(9),
    sha256Base64: async value => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))).toString("base64"),
  });
  setDeviceKeyAdapterForTests({ getOrCreatePublicJwkAsync: async () => ({ kty: "EC", crv: "P-256", x: "x", y: "y" }), signAsync: async () => "sig", deleteKeyAsync: async () => {} });
  clearMobileVerification();
});

afterEach(() => {
  setAccountCredentialStoreForTests(null);
  setAccountCryptoAdapterForTests(null);
  setDeviceKeyAdapterForTests(null);
  setAccountFetchForTests(null);
});

describe("mobile email_not_verified", () => {
  test("a refused exchange throws the typed error and keeps the ticket in memory only", async () => {
    const seen: unknown[] = [];
    const unsubscribe = subscribeMobileVerification(value => seen.push(value));
    setAccountFetchForTests((async () => refusal(handoff)) as typeof fetch);
    const request = await createAuthorizationRequest(config);
    const failure = await completeAuthorizationFromUrl(`${NOTORGANIC_MOBILE_REDIRECT_URI}?code=c1&state=${request.state}`, config).catch(error => error);
    unsubscribe();
    expect(failure).toBeInstanceOf(NotOrganicEmailNotVerifiedError);
    expect(failure.message).toBe("Confirm your email to get started.");
    expect(pendingMobileVerification()).toMatchObject({ reason: "exchange", verification: { ticket: "vt_mobile-ticket", emailHint: "le•••@example.com" } });
    expect(seen).toHaveLength(1);
    for (const value of values.values()) expect(value).not.toContain("vt_mobile-ticket");
  });

  test("a refused refresh keeps the device session", async () => {
    await saveDeviceSession({ issuer: config.issuer, accessToken: "a1", accessExpiresAt: Date.now() - 1, refreshToken: "r1", refreshExpiresAt: Date.now() + 86_400_000, scope: config.scope });
    setAccountFetchForTests((async () => refusal()) as typeof fetch);
    await expect(refreshDeviceSession(config)).rejects.toBeInstanceOf(NotOrganicEmailNotVerifiedError);
    expect(await loadDeviceSession()).toMatchObject({ refreshToken: "r1" });
    expect(values.has(accountCredentialKeysForTests().session)).toBe(true);
    expect(pendingMobileVerification()).toMatchObject({ reason: "refresh", verification: null });
  });

  test("verification_unknown is transient and does not record a handoff", async () => {
    await saveDeviceSession({ issuer: config.issuer, accessToken: "a1", accessExpiresAt: Date.now() - 1, refreshToken: "r1", refreshExpiresAt: Date.now() + 86_400_000, scope: config.scope });
    setAccountFetchForTests((async () => Response.json({ error: { code: "verification_unknown" } }, { status: 503 })) as typeof fetch);
    await expect(refreshDeviceSession(config)).rejects.toBeInstanceOf(NotOrganicVerificationUnknownError);
    expect(pendingMobileVerification()).toBeNull();
  });

  test("callback error=email_not_verified opens confirmation instead of 'denied'", async () => {
    const request = await createAuthorizationRequest(config);
    await expect(completeAuthorizationFromUrl(`${NOTORGANIC_MOBILE_REDIRECT_URI}?error=email_not_verified&state=${request.state}`, config))
      .rejects.toBeInstanceOf(NotOrganicEmailNotVerifiedError);
  });

  test("resuming after confirmation skips the account chooser", async () => {
    const url = new URL((await createAuthorizationRequest(config, { selectAccount: false })).url);
    expect(url.searchParams.has("prompt")).toBe(false);
  });
});

describe("mobile verification API", () => {
  test("uses the ticket and returns the portal to the app's deep link", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = createMobileVerificationApi({
      pending: { verification: { ticket: "vt_mobile-ticket", ticketExpiresAt: Date.now() + 600_000, url: "https://portal.test/confirm" }, reason: "exchange", createdAt: Date.now() },
      session: null,
      config,
      transport: { fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return String(input).endsWith("/confirm") ? Response.json({ error: { code: "verification_code_expired" } }, { status: 410 }) : new Response(null, { status: 202 });
      }) as typeof fetch },
    });
    expect(api.canUseCode).toBe(true);
    expect(new URL(api.portalUrl!).searchParams.get("return_to")).toBe(NOTORGANIC_MOBILE_REDIRECT_URI);
    expect(await api.resend()).toEqual({ kind: "sent" });
    expect((await api.confirm("123456")).kind).toBe("expired");
    expect(calls.map(call => call.url)).toEqual(["https://gateway.test/v1/account/verification/resend", "https://gateway.test/v1/account/verification/confirm"]);
    expect(new Headers(calls[1]!.init!.headers).get("authorization")).toBe("Verification vt_mobile-ticket");
  });

  test("falls back to the device session when there is no ticket", async () => {
    let authorization: string | null = null;
    const api = createMobileVerificationApi({
      pending: { verification: null, reason: "refresh", createdAt: Date.now() },
      session: { accessToken: "a", accessExpiresAt: Date.now() + 60_000, refreshToken: "r", refreshExpiresAt: Date.now() + 60_000, scope: "" },
      config,
      transport: {
        fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => { authorization = new Headers(init?.headers).get("authorization"); return Response.json({ confirmed: true }); }) as typeof fetch,
        sessionHeaders: async () => new Headers({ authorization: "DPoP a" }),
      },
    });
    expect(await api.status()).toEqual({ confirmed: true });
    expect(authorization).toBe("DPoP a");
  });
});
