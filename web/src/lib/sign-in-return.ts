/**
 * The sign-in return address carries one-time values: the invite, the OAuth code and state,
 * a support reference and the learner's destination. The entry imports this module before
 * analytics and the router, so they only ever see the bare path. The values stay in this tab.
 */
const RETURN_PATH = /^\/notorganic\/callback\/?$/;
const STORAGE_KEY = "keating.notorganic.sign-in-return.v1";
let returned = "";

function tabStore(): Storage | undefined {
	try { return window.sessionStorage; } catch { return undefined; }
}

/** Take the query off the address. A reload or Back in this tab gets the same values again. */
export function captureSignInReturn(): void {
	if (typeof window === "undefined" || !RETURN_PATH.test(window.location?.pathname ?? "")) return;
	const { pathname, search, hash } = window.location;
	if (search.length > 1) {
		returned = search;
		// If the tab cannot save it, this page still completes; a reload starts sign-in again.
		try { tabStore()?.setItem(STORAGE_KEY, search); } catch { try { tabStore()?.removeItem(STORAGE_KEY); } catch { /* nothing saved */ } }
	} else if (!returned) {
		try { returned = tabStore()?.getItem(STORAGE_KEY) ?? ""; } catch { /* nothing saved */ }
	}
	if (search || hash) window.history.replaceState(window.history.state, "", pathname);
}

captureSignInReturn();

/** The values the sign-in return arrived with. */
export function signInReturnSearch(): URLSearchParams {
	captureSignInReturn();
	return new URLSearchParams(returned);
}

/** Sign-in finished: the one-time values are spent. */
export function finishSignInReturn(): void {
	returned = "";
	try { tabStore()?.removeItem(STORAGE_KEY); } catch { /* nothing saved */ }
}

/**
 * Analytics asks this once, as it starts. Every arrival at the sign-in return is a full page
 * load, so a document that starts there is left out of session recording for its lifetime.
 */
export function onSignInReturn(): boolean {
	return typeof window !== "undefined" && RETURN_PATH.test(window.location?.pathname ?? "");
}
