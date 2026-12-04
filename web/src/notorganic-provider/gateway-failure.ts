/** Safe copy for account and upstream failures on hosted Not Organic operations. */
export const verificationCopy = {
	email_not_verified: "Confirm your email to get started.",
	verification_unknown: "We couldn’t check your email confirmation status. Try signing in again.",
};
/** Only contract status/code pairs revoke the current browser capability. */
export function isVerificationDenialCode(code: unknown, status: number | undefined): code is keyof typeof verificationCopy {
	return (status === 403 && code === "email_not_verified")
		|| ((status === 503 || status === 412) && code === "verification_unknown");
}

export const walletCopy = {
	insufficient_funds: "Your Not Organic wallet doesn’t have enough credit to continue.",
	outstanding_balance: "Settle the outstanding balance in your Not Organic wallet to continue.",
	budget_exceeded: "This request exceeded your Not Organic budget.",
};
export const providerCopy = {
	provider_billing_error: "Keating’s model provider has a billing issue. Try again later.",
	provider_unavailable: "Keating’s model provider is temporarily unavailable. Try again later.",
};

export const hostedRequestFailedCopy = "Not Organic could not complete this request. Try again in a moment.";
const hostedCopy = { ...verificationCopy, ...walletCopy, ...providerCopy,
	verification_proof_missing: "Not Organic couldn’t verify your sign-in. Sign in again to continue.",
	request_failed: hostedRequestFailedCopy,
};
type HostedFailureCode = keyof typeof hostedCopy;

export function validSupportId(value: unknown): string | undefined {
	return typeof value === "string" && /^[a-z\d_-]{1,100}$/i.test(value) ? value : undefined;
}

function isHostedFailureCode(value: string): value is HostedFailureCode {
	return Object.hasOwn(hostedCopy, value);
}

// Flue classifies errors by matching words and HTTP status digits in their text.
// Keep opaque references outside that vocabulary while they cross the runtime.
const supportAlphabet = "abcdefghijklmnop";

/**
 * Pi's transport carries rejected requests as text. Preserve only the
 * recognized code and support ID across that boundary and the draft gate.
 */
export function hostedFailureMarker(code: string, supportId?: string): string | undefined {
	if (!isHostedFailureCode(code)) return;
	const id = validSupportId(supportId);
	const encoded = id?.replace(/./g, character => {
		const byte = character.charCodeAt(0);
		return supportAlphabet[byte >> 4] + supportAlphabet[byte & 15];
	});
	return `Not Organic request failed [${code}${encoded ? `;~${encoded}` : ""}].`;
}

export function readHostedFailure(message: string | undefined) {
	const match = message?.match(/Not Organic request failed \[([a-z_]{1,32})(?:;(~(?:[a-p]{2}){1,100}|[a-zA-Z\d_-]{1,100}))?\]\./);
	if (!match) return undefined;
	const [, code, reference] = match;
	if (!isHostedFailureCode(code)) return undefined;
	// Messages saved before the codec used a plain support reference.
	const supportId = reference?.startsWith("~") ? validSupportId(reference.slice(1).replace(/../g, pair =>
		String.fromCharCode(supportAlphabet.indexOf(pair[0]) * 16 + supportAlphabet.indexOf(pair[1])))) : reference;
	return {
		code,
		message: hostedCopy[code],
		supportId,
		wallet: Object.hasOwn(walletCopy, code),
		needsRecovery: code !== "provider_unavailable",
	};
}

export interface HostedSearchFailure {
	message: string;
	action?: "reconnect" | "wallet";
}

export function hostedSearchFailure(failure: { code: string; status?: number; supportId?: string }): HostedSearchFailure {
	const { code, status } = failure;
	const supportId = validSupportId(failure.supportId);
	const message = isHostedFailureCode(code) ? hostedCopy[code]
		: status === 401 || status === 403 ? "Reconnect Not Organic to allow web search access."
			: "Try again in a moment.";
	const action = Object.hasOwn(verificationCopy, code) || (status === 401 || status === 403) && !isHostedFailureCode(code)
		? "reconnect" : Object.hasOwn(walletCopy, code) ? "wallet" : undefined;
	return { message: `Not Organic web search could not check this reply. ${message}${supportId ? ` Support reference ${supportId}.` : ""}`, action };
}
