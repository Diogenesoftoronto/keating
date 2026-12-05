import { notOrganicPublicClient } from "../../notorganic-provider";
import { isVerificationDenialCode, validSupportId, verificationCopy } from "../../notorganic-provider/gateway-failure";

/**
 * A Not Organic verification denial that reached the browser through Keating's
 * own Live server routes. Only the typed code and status pairs count; anything
 * Keating's server says about itself carries neither.
 *
 * Hands it to the observer direct calls use, which retires the capability that
 * was refused, and returns the error to show. Undefined for everything else.
 */
export function relayedVerificationDenial(
	denial: { code?: unknown; status?: unknown; supportId?: unknown },
	authorization: string,
	client: Pick<NonNullable<ReturnType<typeof notOrganicPublicClient>>, "observeVerificationResponse"> | null = notOrganicPublicClient(),
): Error | undefined {
	const { code, status } = denial;
	if (typeof status !== "number" || !isVerificationDenialCode(code, status)) return;
	const supportId = validSupportId(denial.supportId);
	const response = Response.json({ code }, { status, headers: supportId ? { "x-notorganic-support-id": supportId } : {} });
	void client?.observeVerificationResponse(response, authorization).catch(() => {});
	// The mark, not the wording, is what the failure card trusts: a frame forwarded
	// from upstream can spell out the same code.
	return Object.assign(new Error(`${code}: ${verificationCopy[code]}`), { verificationDenial: code });
}
