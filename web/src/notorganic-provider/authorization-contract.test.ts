import { describe, expect, test } from "bun:test";
import {
	addInviteParameters, authorizationFailure, authorizationTokenFailure, callbackAuthorizationFailure, inviteEntry, readInvite,
} from "./authorization-contract";

const continuation = { invite: "A+B / C", returnTo: "/chat?ask=fractions" };
const options = { authority: "https://id.example.test/authorize", continuation, fallback: "Try connecting again." };

describe("NotOrganic authorization contract", () => {
	test("passes the app, invite and return destination through authorize", () => {
		const url = new URL(options.authority);
		addInviteParameters(url, continuation.invite, continuation.returnTo, "https://keating.example.test/notorganic/callback");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			invite: continuation.invite,
			app: "keating",
			return_to: "https://keating.example.test/notorganic/callback?returnTo=%2Fchat%3Fask%3Dfractions",
		});
		expect(readInvite(url.searchParams)).toBe(continuation.invite);
	});

	test("starts a fresh transaction for email continuation and never treats a code as an invite entry", () => {
		const query = new URLSearchParams({ invite: continuation.invite, returnTo: continuation.returnTo, confirmed: "1" });
		expect(inviteEntry(query)).toEqual({ ...continuation, afterConfirmation: true });
		query.set("state", "previous-tab");
		query.set("code", "previous-code");
		expect(inviteEntry(query)).toEqual({ ...continuation, afterConfirmation: true });
		query.delete("confirmed");
		expect(inviteEntry(query)).toBeNull();
	});

	test.each([
		[403, "email_not_verified", "verification"],
		[503, "verification_unknown", "readiness"],
		[400, "invite_invalid", "invite"],
		[410, "invite_expired", "invite"],
		[409, "invite_already_redeemed", "invite"],
		[402, "insufficient_funds", "wallet"],
		[402, "outstanding_balance", "wallet"],
		[402, "budget_exceeded", "wallet"],
		[502, "provider_billing_error", "provider_billing"],
		[503, "provider_unavailable", "provider_billing"],
	] as const)("distinguishes HTTP %i %s in both OAuth transports", (status, code, category) => {
		const payload = {
			error: { code, category, message: "Fixture description", invitePreserved: true, supportId: "sup_fixture" },
			code, message: "Fixture description",
		};
		const token = authorizationFailure(payload, { ...options, status });
		const callback = callbackAuthorizationFailure(
			new URLSearchParams({ error: code, error_description: payload.message }), options,
		);
		expect(token.code).toBe(code);
		expect(callback.code).toBe(code);
		expect(callback.message).toBe(token.message);
		expect(callback.continuation).toEqual(category === "invite" ? { returnTo: continuation.returnTo } : continuation);
	});

	test("limits recovery actions to the configured authority", () => {
		const failure = authorizationFailure({ error: {
			code: "email_not_verified", resendUrl: "/verify/resend", updateEmailUrl: "https://untrusted.test/",
			emailHint: "f***@example.test",
		} }, options);
		expect(failure.message).toBe("Confirm your email to get started.");
		expect(failure.recovery).toEqual({
			resendUrl: "https://id.example.test/verify/resend", updateEmailUrl: undefined, emailHint: "f***@example.test",
		});
		const unknown = authorizationFailure({ error: "verification_unknown", resendUrl: "/verify/resend" }, options);
		expect(unknown.recovery).toEqual({});
	});

	test("treats a portal-only conflict as an unrecognized app failure without leaking the response", () => {
		const payload = { error: { code: "verification_in_progress", message: "provider internals", supportId: "body_reference" } };
		expect(authorizationFailure(payload, { ...options, status: 409, fallback: payload.error.message, supportId: "header_reference" })).toMatchObject({
			code: "connection_failed", message: "Not Organic could not complete this request. Try again in a moment.", supportId: "header_reference", recovery: {},
		});
	});

	test("keeps callback query email hints out of the page and retains a support reference", () => {
		const failure = callbackAuthorizationFailure(new URLSearchParams({
			error: "email_not_verified", emailHint: "fixture@example.test", support_id: "sup_fixture",
			recovery_url: "https://id.example.test/verify/recover",
		}), options);
		expect(failure.recovery.emailHint).toBeUndefined();
		expect(failure.recovery.portalUrl).toBe("https://id.example.test/verify/recover");
		expect(failure.supportId).toBe("sup_fixture");
	});

	test("accepts only the top-level boolean token proof", () => {
		expect(authorizationTokenFailure({ email_verified: true }, options)).toBeNull();
		for (const payload of [
			{}, { email_verified: false }, { email_verified: "true" },
			{ account: { emailConfirmedAt: 1000, emailCheckedAt: 1100 } },
			{ account: { emailVerificationStatus: "confirmed", emailConfirmed: true } },
			{ access_token: "eyJhbGciOiJub25lIn0.eyJlbWFpbF92ZXJpZmllZCI6dHJ1ZX0." },
		]) expect(authorizationTokenFailure(payload, options)).toMatchObject({
			code: "verification_unknown", message: "Not Organic couldn’t verify your sign-in. Try again in a moment.", continuation,
		});
	});
});
