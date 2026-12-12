import { describe, expect, test } from "bun:test";
import {
	EMAIL_NOT_VERIFIED_MESSAGE,
	confirmEmailReducer,
	formatCountdown,
	initialConfirmEmailState,
	maskEmail,
	normalizeVerificationCode,
	parseConfirmResponse,
	parseNotOrganicAccountRefusal,
	parseProviderInstant,
	parseResendResponse,
	parseVerificationReturn,
	parseVerificationStatus,
	secondsUntil,
	ticketUsable,
	verificationPortalUrl,
	type ConfirmEmailEvent,
	type ConfirmEmailState,
} from "../src/email-verification.js";

const refusalBody = {
	error: {
		code: "email_not_verified",
		type: "permission_error",
		message: "Confirm your email to get started.",
		verification: {
			url: "https://portal.test/confirm?flow=abc",
			email_hint: "k•••@gmail.com",
			ticket: "vt_abc.DEF-123",
			ticket_expires_at: "2026-12-09T12:30:00Z",
			resend_available_at: 1_796_000_000,
		},
	},
};

describe("email_not_verified parsing", () => {
	test("reads the provider's refusal and its verification handoff", () => {
		const refusal = parseNotOrganicAccountRefusal(403, refusalBody);
		expect(refusal).toEqual({
			code: "email_not_verified",
			status: 403,
			message: "Confirm your email to get started.",
			verification: {
				url: "https://portal.test/confirm?flow=abc",
				emailHint: "k•••@gmail.com",
				ticket: "vt_abc.DEF-123",
				ticketExpiresAt: Date.parse("2026-12-09T12:30:00Z"),
				resendAvailableAt: 1_796_000_000_000,
			},
		});
	});

	test("accepts the flat envelope and a refusal without the handoff (older providers)", () => {
		expect(parseNotOrganicAccountRefusal(403, { code: "email_not_verified", type: "permission_error", message: "Confirm your email to get started." }))
			.toMatchObject({ code: "email_not_verified", verification: null });
		expect(parseNotOrganicAccountRefusal(403, { error: { code: "email_not_verified" } })).toMatchObject({ message: EMAIL_NOT_VERIFIED_MESSAGE });
	});

	test("recognises verification_unknown only as a server failure", () => {
		expect(parseNotOrganicAccountRefusal(503, { error: { code: "verification_unknown", retry_after_ms: 2_000 } }))
			.toMatchObject({ code: "verification_unknown", retryAfterMs: 2_000 });
		expect(parseNotOrganicAccountRefusal(400, { error: { code: "verification_unknown" } })).toBeNull();
	});

	test("ignores every other failure, including other 403s", () => {
		expect(parseNotOrganicAccountRefusal(403, { error: { code: "insufficient_scope" } })).toBeNull();
		expect(parseNotOrganicAccountRefusal(401, { error: { code: "invalid_device_session" } })).toBeNull();
		expect(parseNotOrganicAccountRefusal(500, null)).toBeNull();
		expect(parseNotOrganicAccountRefusal(200, { code: "email_not_verified" })).toBeNull();
	});

	test("drops unsafe portal URLs and malformed tickets instead of trusting them", () => {
		const refusal = parseNotOrganicAccountRefusal(403, { error: { code: "email_not_verified", verification: {
			url: "javascript:alert(1)", ticket: "has spaces in it", email_hint: "a•@b.c",
		} } });
		expect(refusal?.code === "email_not_verified" && refusal.verification).toEqual({ emailHint: "a•@b.c" });
		expect(verificationPortalUrl("http://evil.test/x", "https://keating.help/notorganic/callback")).toBeUndefined();
	});

	test("timestamps may be seconds, milliseconds or ISO", () => {
		expect(parseProviderInstant(1_700_000_000)).toBe(1_700_000_000_000);
		expect(parseProviderInstant(1_700_000_000_123)).toBe(1_700_000_000_123);
		expect(parseProviderInstant("2026-01-01T00:00:00Z")).toBe(Date.parse("2026-01-01T00:00:00Z"));
		expect(parseProviderInstant("soon")).toBeUndefined();
	});

	test("a ticket is usable until shortly before it expires", () => {
		expect(ticketUsable({ ticket: "t", ticketExpiresAt: 10_000 }, 1_000)).toBe(true);
		expect(ticketUsable({ ticket: "t", ticketExpiresAt: 10_000 }, 6_000)).toBe(false);
		expect(ticketUsable({ ticket: "t" }, 6_000)).toBe(true);
		expect(ticketUsable({ emailHint: "x" })).toBe(false);
	});

	test("the portal link returns to Keating's allow-listed callback", () => {
		const url = new URL(verificationPortalUrl("https://portal.test/confirm?flow=abc", "https://keating.help/notorganic/callback")!);
		expect(url.searchParams.get("flow")).toBe("abc");
		expect(url.searchParams.get("return_to")).toBe("https://keating.help/notorganic/callback");
	});
});

describe("verification endpoints", () => {
	test("status", () => {
		expect(parseVerificationStatus({ confirmed: false, email_hint: "k•@x.io", sent_at: 1_700_000_000, resend_available_at: 1_700_000_060 }))
			.toEqual({ confirmed: false, emailHint: "k•@x.io", sentAt: 1_700_000_000_000, resendAvailableAt: 1_700_000_060_000 });
		expect(parseVerificationStatus({ email_hint: "x" })).toBeNull();
	});
	test("resend: accepted, rate limited (body or header), failed", () => {
		expect(parseResendResponse(202, null, 0)).toEqual({ kind: "sent" });
		expect(parseResendResponse(429, { error: { code: "verification_rate_limited", retry_after_ms: 45_000 } }, 1_000)).toEqual({ kind: "rate_limited", resendAvailableAt: 46_000 });
		expect(parseResendResponse(429, null, 1_000, "30")).toEqual({ kind: "rate_limited", resendAvailableAt: 31_000 });
		expect(parseResendResponse(500, null, 0).kind).toBe("failed");
	});
	test("confirm: success, invalid, expired, other", () => {
		expect(parseConfirmResponse(200, { confirmed: true })).toEqual({ kind: "confirmed" });
		expect(parseConfirmResponse(400, { error: { code: "verification_code_invalid" } }).kind).toBe("invalid");
		expect(parseConfirmResponse(410, { error: { code: "verification_code_expired" } }).kind).toBe("expired");
		expect(parseConfirmResponse(502, null).kind).toBe("failed");
	});
	test("portal return parameters", () => {
		expect(parseVerificationReturn(new URLSearchParams("confirmed=1"))).toEqual({ kind: "confirmed" });
		expect(parseVerificationReturn(new URLSearchParams("confirmation_error=expired&support_id=sup_123")))
			.toMatchObject({ kind: "error", code: "expired", supportId: "sup_123" });
		expect(parseVerificationReturn(new URLSearchParams("confirmation_error=<script>&support_id=a b"))).toMatchObject({ code: "unknown" });
		expect(parseVerificationReturn(new URLSearchParams("confirmation_error=<script>&support_id=a b"))).not.toHaveProperty("supportId");
		expect(parseVerificationReturn(new URLSearchParams("code=abc&state=xyz"))).toBeNull();
	});
});

describe("helpers", () => {
	test("codes keep digits only, at most six", () => {
		expect(normalizeVerificationCode(" 12-34 567 ")).toBe("123456");
		expect(normalizeVerificationCode("abc")).toBe("");
	});
	test("masking and countdowns", () => {
		expect(maskEmail("learner@example.com")).toBe("le•••••@example.com");
		expect(maskEmail("ab@x.io")).toBe("a•@x.io");
		expect(secondsUntil(10_500, 1_000)).toBe(10);
		expect(secondsUntil(undefined)).toBe(0);
		expect(formatCountdown(75)).toBe("1:15");
		expect(formatCountdown(9)).toBe("9s");
	});
});

describe("confirm-email state machine", () => {
	const start = (canUseCode = true) => initialConfirmEmailState({ verification: { emailHint: "k•••@gmail.com", resendAvailableAt: 5_000 }, canUseCode });
	const run = (state: ConfirmEmailState, ...events: ConfirmEmailEvent[]) => events.reduce(confirmEmailReducer, state);

	test("a full code submits, then confirms", () => {
		let state = run(start(), { type: "code", value: "12345" }, { type: "submit" });
		expect(state.phase).toBe("entering");
		state = run(state, { type: "code", value: "123456" }, { type: "submit" });
		expect(state.phase).toBe("submitting");
		expect(run(state, { type: "confirm-result", outcome: { kind: "confirmed" } }).phase).toBe("confirmed");
	});

	test("a wrong code clears the cells and shows why; typing again clears the error", () => {
		const rejected = run(start(), { type: "code", value: "111111" }, { type: "submit" }, { type: "confirm-result", outcome: { kind: "invalid", message: "No match" } });
		expect(rejected).toMatchObject({ phase: "entering", code: "", error: "No match", errorKind: "invalid" });
		expect(run(rejected, { type: "code", value: "2" })).not.toHaveProperty("error");
	});

	test("an expired code keeps its message until a new code is sent", () => {
		const expired = run(start(), { type: "code", value: "111111" }, { type: "submit" }, { type: "confirm-result", outcome: { kind: "expired", message: "Expired" } });
		expect(run(expired, { type: "code", value: "2" }).error).toBe("Expired");
		const resent = run(expired, { type: "resend" }, { type: "resend-result", outcome: { kind: "sent", resendAvailableAt: 99_000 } });
		expect(resent).toMatchObject({ resending: false, notice: "We sent a new code.", resendAvailableAt: 99_000 });
		expect(resent).not.toHaveProperty("error");
	});

	test("resend is single-flight and rate limits move the timer", () => {
		const sending = run(start(), { type: "resend" });
		expect(run(sending, { type: "resend" })).toBe(sending);
		expect(run(sending, { type: "resend-result", outcome: { kind: "rate_limited", resendAvailableAt: 70_000 } })).toMatchObject({ resending: false, resendAvailableAt: 70_000 });
	});

	test("changing the address masks the new one and returns to code entry", () => {
		const changed = run(start(), { type: "change-start" }, { type: "change-submit" }, { type: "change-result", ok: true, email: "new.person@example.org" });
		expect(changed).toMatchObject({ phase: "entering", emailHint: "ne••••••@example.org" });
		const refused = run(start(), { type: "change-start" }, { type: "change-submit" }, { type: "change-result", ok: false, message: "Taken" });
		expect(refused).toMatchObject({ phase: "changing", error: "Taken" });
		expect(run(refused, { type: "change-cancel" })).toMatchObject({ phase: "entering" });
	});

	test("status and the portal can confirm from outside the code flow", () => {
		expect(run(start(), { type: "status", status: { confirmed: true } }).phase).toBe("confirmed");
		expect(run(start(), { type: "status", status: { confirmed: false, emailHint: "z•@q.io" } }).emailHint).toBe("z•@q.io");
		expect(run(start(), { type: "portal-return", result: { kind: "confirmed" } }).phase).toBe("confirmed");
		expect(run(start(), { type: "portal-return", result: { kind: "error", code: "expired", supportId: "s1", message: "Expired link" } }))
			.toMatchObject({ phase: "entering", error: "Expired link", supportId: "s1", errorKind: "portal" });
	});

	test("without a ticket or session, codes cannot be submitted", () => {
		expect(run(start(false), { type: "code", value: "123456" }, { type: "submit" }).phase).toBe("entering");
	});

	test("confirmed is terminal", () => {
		const done = run(start(), { type: "status", status: { confirmed: true } });
		expect(run(done, { type: "unknown", message: "late failure" }, { type: "code", value: "1" })).toBe(done);
	});

	test("a transient failure returns to the step that was in flight", () => {
		const failed = run(start(), { type: "code", value: "123456" }, { type: "submit" }, { type: "unknown", message: "Try later" });
		expect(failed).toMatchObject({ phase: "entering", error: "Try later", errorKind: "unknown" });
	});
});
