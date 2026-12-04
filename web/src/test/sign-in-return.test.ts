import { afterEach, expect, it } from "bun:test";
import { captureSignInReturn, finishSignInReturn, onSignInReturn, signInReturnSearch } from "../lib/sign-in-return";

const originalWindow = globalThis.window;

/** One browser tab: an address, its history entry state, and tab storage that can be made to fail. */
function tab(saved = new Map<string, string>()) {
	const routerState = { __TSR_index: 1 };
	let address = new URL("http://localhost/");
	const storage = { failWrites: false, saved };
	const open = (href: string) => {
		address = new URL(href, address);
		globalThis.window = {
			location: {
				get pathname() { return address.pathname; },
				get search() { return address.search; },
				get hash() { return address.hash; },
			},
			history: {
				state: routerState,
				replaceState(state: unknown, _title: string, next: string) {
					expect(state).toBe(routerState);
					address = new URL(next, address);
				},
			},
			sessionStorage: {
				getItem: (key: string) => saved.get(key) ?? null,
				setItem(key: string, value: string) {
					if (storage.failWrites) throw new Error("quota");
					saved.set(key, value);
				},
				removeItem: (key: string) => { saved.delete(key); },
			},
		} as unknown as Window & typeof globalThis;
	};
	return { open, storage, href: () => address.href };
}

afterEach(() => {
	finishSignInReturn();
	globalThis.window = originalWindow;
});

it.each([
	["a confirmed invite", "?invite=INV-123&confirmed=1&returnTo=%2Fchat%3Flesson%3Dprivate"],
	["an authorization answer", "?code=one-time-code&state=attempt-state"],
	["a refused confirmation", "?confirmation_error=invite_expired&support_id=sup_42&returnTo=%2Fchat"],
	["a provider refusal with a fragment", "?error=access_denied&state=attempt-state&support_id=sup_42#detail"],
])("takes %s off the address and hands the same values to sign-in", (_name, query) => {
	const browser = tab();
	browser.open(`http://localhost/notorganic/callback${query}`);
	expect(onSignInReturn()).toBe(true);
	captureSignInReturn();
	expect(browser.href()).toBe("http://localhost/notorganic/callback");
	expect(signInReturnSearch().toString()).toBe(new URLSearchParams(query.split("#")[0]).toString());
	expect(browser.href()).toBe("http://localhost/notorganic/callback");
});

it("gives a reload or Back in the same tab the values it arrived with, and nothing once sign-in has finished", () => {
	const browser = tab();
	browser.open("http://localhost/notorganic/callback?invite=INV-123&confirmed=1&returnTo=%2Fchat");
	captureSignInReturn();
	// A reload: the page starts again on the bare address with only tab storage.
	finishSignInReturnInMemoryOnly();
	browser.open("http://localhost/notorganic/callback");
	expect(signInReturnSearch().get("invite")).toBe("INV-123");
	expect(signInReturnSearch().get("returnTo")).toBe("/chat");

	finishSignInReturn();
	browser.open("http://localhost/notorganic/callback");
	expect(signInReturnSearch().toString()).toBe("");
});

it("keeps the values when stale-build recovery reloads the bare address with its marker", () => {
	const browser = tab();
	browser.open("http://localhost/notorganic/callback?invite=INV-123&confirmed=1&state=attempt-state&returnTo=%2Fchat%3Flesson%3Dprivate");
	captureSignInReturn();
	// stale-build-recovery builds its reload from location.href, which is now the bare path.
	finishSignInReturnInMemoryOnly();
	browser.open("http://localhost/notorganic/callback?keating-refresh=x");
	captureSignInReturn();
	expect(browser.href()).toBe("http://localhost/notorganic/callback");
	expect(signInReturnSearch().get("invite")).toBe("INV-123");
	expect(signInReturnSearch().get("state")).toBe("attempt-state");
	expect(signInReturnSearch().get("returnTo")).toBe("/chat?lesson=private");
	expect(signInReturnSearch().has("keating-refresh")).toBe(false);
	// And a second reload still has them.
	finishSignInReturnInMemoryOnly();
	browser.open("http://localhost/notorganic/callback?keating-refresh=y");
	expect(signInReturnSearch().get("invite")).toBe("INV-123");
});

it("replaces an earlier return with the newest one", () => {
	const browser = tab();
	browser.open("http://localhost/notorganic/callback?invite=FIRST&confirmed=1");
	captureSignInReturn();
	browser.open("http://localhost/notorganic/callback?code=c&state=s");
	expect(signInReturnSearch().toString()).toBe("code=c&state=s");
	finishSignInReturnInMemoryOnly();
	browser.open("http://localhost/notorganic/callback");
	expect(signInReturnSearch().toString()).toBe("code=c&state=s");
});

it("still completes on this page when the tab cannot save, and does not fall back to an older return", () => {
	const browser = tab();
	browser.open("http://localhost/notorganic/callback?invite=OLD&confirmed=1");
	captureSignInReturn();
	browser.storage.failWrites = true;
	browser.open("http://localhost/notorganic/callback?invite=NEW&confirmed=1");
	expect(signInReturnSearch().get("invite")).toBe("NEW");
	expect(browser.href()).toBe("http://localhost/notorganic/callback");
	finishSignInReturnInMemoryOnly();
	browser.open("http://localhost/notorganic/callback");
	expect(signInReturnSearch().toString()).toBe("");
});

it("treats the return address the way the router does, without regard to case", () => {
	const browser = tab();
	browser.open("http://localhost/NotOrganic/Callback/?invite=INV-123&confirmed=1");
	expect(onSignInReturn()).toBe(true);
	captureSignInReturn();
	expect(browser.href()).toBe("http://localhost/NotOrganic/Callback/");
	expect(signInReturnSearch().get("invite")).toBe("INV-123");
});

it("leaves every other page's address alone", () => {
	const browser = tab();
	for (const href of ["http://localhost/chat?invite=INV-123&code=c", "http://localhost/notorganic/callback/extra?code=c", "http://localhost/pricing#plans"]) {
		browser.open(href);
		expect(onSignInReturn()).toBe(false);
		captureSignInReturn();
		expect(browser.href()).toBe(href);
	}
	expect(browser.storage.saved.size).toBe(0);
});

/** What a reload does to the module: memory is gone, tab storage is not. */
function finishSignInReturnInMemoryOnly() {
	const tabWindow = globalThis.window;
	globalThis.window = { ...tabWindow, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } } as unknown as Window & typeof globalThis;
	finishSignInReturn();
	globalThis.window = tabWindow;
}
