import { describe, expect, test } from "bun:test";
import {
	addInviteParameters, authorizationAccountFailure, authorizationFailure, callbackAuthorizationFailure, emailVerificationStatus, inviteEntry, readInvite,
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
			return_to: "https://keating.example.test/notorganic/callback?invite=&returnTo=%2Fchat%3Fask%3Dfractions",
		});
		expect(readInvite(url.searchParams)).toBe(continuation.invite);
	});

	test("starts a fresh transaction for email continuation and never treats a code as an invite entry", () => {
		const query = new URLSearchParams({ invite: continuation.invite, returnTo: continuation.returnTo, confirmed: "1" });
		expect(inviteEntry(query)).toEqual({ ...continuation, afterConfirmation: true });
		query.set("state", "previous-tab");
		query.set("code", "previous-code");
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
		expect(callback.continuation).toEqual(continuation);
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

	test("keeps callback query email hints out of the page and retains a support reference", () => {
		const failure = callbackAuthorizationFailure(new URLSearchParams({
			error: "email_not_verified", emailHint: "fixture@example.test", support_id: "sup_fixture",
			recovery_url: "https://id.example.test/verify/recover",
		}), options);
		expect(failure.recovery.emailHint).toBeUndefined();
		expect(failure.recovery.portalUrl).toBe("https://id.example.test/verify/recover");
		expect(failure.supportId).toBe("sup_fixture");
	});

	test("preserves the three verification states with a conservative fallback", () => {
		expect(emailVerificationStatus({ emailVerificationStatus: "confirmed", emailConfirmed: true })).toBe("confirmed");
		expect(emailVerificationStatus({ emailConfirmed: false })).toBe("unconfirmed");
		expect(emailVerificationStatus({ emailConfirmed: null })).toBe("unknown");
		expect(emailVerificationStatus({ emailVerificationStatus: "confirmed", emailConfirmed: false })).toBe("unknown");
		expect(emailVerificationStatus({})).toBeUndefined();
	});

	test("blocks explicitly unconfirmed and unknown account payloads even when the transport succeeds", () => {
		expect(authorizationAccountFailure({ account: { emailConfirmed: false, resendUrl: "/verify/resend" } }, options))
			.toMatchObject({ code: "email_not_verified", recovery: { resendUrl: "https://id.example.test/verify/resend" } });
		expect(authorizationAccountFailure({ account: { emailConfirmed: null } }, options)).toMatchObject({ code: "verification_unknown" });
		expect(authorizationAccountFailure({ account: { emailConfirmed: true } }, options)).toBeNull();
	});
});
