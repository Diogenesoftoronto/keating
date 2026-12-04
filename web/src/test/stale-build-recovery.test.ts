import { afterEach, describe, expect, it, mock } from "bun:test";
import { lazyRouteComponent } from "@tanstack/react-router";

import { setCursorBusy } from "../design-system/cursors/preference";
import { applyLandingDraft, captureLandingDraft } from "../lib/landing-draft";
import { ChunkUnavailable, chunkUnavailableText, loadChunkOr, PlainCode } from "../lib/lazy-chunk";
import { captureSignInReturn, finishSignInReturn, signInReturnSearch } from "../lib/sign-in-return";
import { installStaleBuildRecovery, isStaleBuildError, loadRouteChunk, recoverFromStaleBuild } from "../lib/stale-build-recovery";

describe("stale build recovery", () => {
	it("recognizes dynamic import chunk failures", () => {
		expect(isStaleBuildError(new TypeError("Failed to fetch dynamically imported module"))).toBe(true);
		expect(isStaleBuildError(new Error("ChunkLoadError: Loading chunk Chat failed"))).toBe(true);
		expect(isStaleBuildError(new Error("Unable to preload CSS for /assets/ModelSelector-DtCgDwXD.css"))).toBe(true);
	});

	it("recognizes module MIME fallback failures", () => {
		expect(
			isStaleBuildError(
				new Error(
					'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
				),
			),
		).toBe(true);
	});

	it("ignores unrelated runtime errors", () => {
		expect(isStaleBuildError(new Error("Provider API key is missing"))).toBe(false);
		expect(isStaleBuildError(undefined)).toBe(false);
	});
});

const restoreGlobals: (() => void)[] = [];
afterEach(() => { for (const restore of restoreGlobals.splice(0).reverse()) restore(); });

function provide(name: string, value: unknown) {
	const original = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { configurable: true, value });
	restoreGlobals.push(() => {
		if (original) Object.defineProperty(globalThis, name, original);
		else Reflect.deleteProperty(globalThis, name);
	});
}

class FakeElement {
	isConnected = true;
	value = "";
	closest() { return this; }
}
class FakeInput extends FakeElement {
	constructor(public type: string) { super(); }
}

function browserFixture() {
	const origin = "https://keating.test";
	const location = {
		origin, href: origin + "/courses?session=lesson-a#current", pathname: "/courses", search: "?session=lesson-a", hash: "#current",
		hostname: "keating.test", replace: mock((_url: string) => {}), reload: mock(() => {}),
	};
	const state = { online: true, entry: "/assets/v2.js", status: 200, type: "text/javascript", editing: false, composer: "", attachment: false, voice: false, openWork: false };
	const saved = new Map<string, string>();
	const stored = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) };
	// The notice is a status region holding its message and a Dismiss button.
	let notice: { id?: string; children: { textContent: string }[] } | null = null;
	const element = () => ({ textContent: "", children: [] as { textContent: string }[], setAttribute() {}, addEventListener() {}, remove() { notice = null; },
		append(this: { children: unknown[] }, ...items: unknown[]) { this.children.push(...items); },
		get firstElementChild() { return (this as unknown as { children: { textContent: string }[] }).children[0] ?? null; } });
	const listeners = new Map<string, ((event: unknown) => void)[]>();
	const moduleTag = (src: string) => ({ getAttribute: () => src });
	const fetchAsset = mock(async (input: URL) => input.pathname === "/index.html"
		? new Response("replacement document", { headers: { "content-type": "text/html" } })
		: new Response("export {};", { status: state.status, headers: { "content-type": state.type } }));
	const unregister = mock(), deleteCache = mock();
	provide("navigator", { get onLine() { return state.online; }, serviceWorker: { getRegistrations: () => [{ unregister }] } });
	provide("window", {
		location, caches: {}, history: { state: null, replaceState: mock() },
		addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, [...listeners.get(type) ?? [], listener]),
	});
	provide("Element", FakeElement);
	provide("HTMLInputElement", FakeInput);
	provide("caches", { keys: () => ["installed-shell"], delete: deleteCache });
	provide("sessionStorage", stored);
	provide("document", {
		// A chat page always has a mounted composer; only its contents count as open work.
		querySelector: (selector: string) => selector.startsWith("script") ? moduleTag("/assets/v1.js")
			: selector === "[data-open-work]" ? (state.openWork ? {} : null)
			: selector.endsWith("textarea") ? (state.voice ? null : { value: state.editing ? "an unsent question" : state.composer })
			: selector.includes("Remove attachment") ? (state.attachment ? {} : null)
			: selector.includes(":not([data-composer-field])") ? (state.voice ? {} : null) : null,
		createElement: () => element(),
		getElementById: () => notice,
		body: { append(item: typeof notice) { notice = item; } },
	});
	provide("DOMParser", class { parseFromString() { return { querySelector: () => moduleTag(state.entry) }; } });
	provide("fetch", fetchAsset);
	const fire = (type: string, target: unknown) => { for (const listener of listeners.get(type) ?? []) listener({ target }); };
	const noticeText = () => notice?.children[0]?.textContent ?? "";
	return { location, state, saved, noticeText, fire, fetchAsset, unregister, deleteCache };
}

const missingModule = new TypeError("Failed to fetch dynamically imported module");

describe("stale build navigation", () => {
	it("retains the installation offline and permits a later online recovery", async () => {
		const f = browserFixture();
		f.state.online = false;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.noticeText()).toContain("needs a connection");
		expect(f.location.replace).not.toHaveBeenCalled();
		expect(f.fetchAsset).not.toHaveBeenCalled();
		expect(f.saved.size).toBe(0);
		f.state.online = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
		expect(f.unregister).not.toHaveBeenCalled();
		expect(f.deleteCache).not.toHaveBeenCalled();
	});

	it("requires a new executable entry, then recovers once across routes and preserves the destination", async () => {
		const f = browserFixture();
		f.state.entry = "/assets/v1.js";
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.fetchAsset).toHaveBeenCalledTimes(1);
		f.state.entry = "/assets/v2.js";
		expect(await Promise.all([recoverFromStaleBuild(missingModule), recoverFromStaleBuild(missingModule)])).toEqual([true, true]);
		expect(f.fetchAsset).toHaveBeenCalledTimes(3);
		expect(f.fetchAsset.mock.calls.at(-1)?.[0].pathname).toBe("/assets/v2.js");
		const target = new URL(f.location.replace.mock.calls[0]![0]);
		expect(target.pathname).toBe("/courses");
		expect(target.searchParams.get("session")).toBe("lesson-a");
		expect(target.hash).toBe("#current");
		f.location.href = "https://keating.test/chat";
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.location.replace).toHaveBeenCalledTimes(1);
	});

	it("preserves caches and input when a new entry fails, is an HTML fallback or comes from another origin", async () => {
		const f = browserFixture();
		f.state.status = 503;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		f.state.status = 200;
		f.state.type = "text/html";
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		f.state.entry = "https://unrelated.test/injected.js";
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.fetchAsset.mock.calls.every(([url]) => url.origin === f.location.origin)).toBe(true);
		expect(f.noticeText()).toBe("This part of Keating could not load. Refresh the page to try again.");
		expect(f.saved.size).toBe(0);
		expect(f.location.replace).not.toHaveBeenCalled();
		expect(f.deleteCache).not.toHaveBeenCalled();
	});

	it("keeps an open lesson and checks again for editing during the entry fetch", async () => {
		const f = browserFixture();
		f.state.editing = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.fetchAsset).not.toHaveBeenCalled();
		f.state.editing = false;
		f.fetchAsset.mockImplementation(async (url: URL) => {
			if (url.pathname === "/index.html") return new Response("new", { headers: { "content-type": "text/html" } });
			f.state.editing = true;
			return new Response("export {};", { headers: { "content-type": "text/javascript" } });
		});
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.noticeText()).toContain("Finish your work");
		expect(f.location.replace).not.toHaveBeenCalled();
		expect(f.saved.size).toBe(0);
	});

	it("recovers a chat page whose composer is empty, and keeps unsent text, attachments and a running reply", async () => {
		const f = browserFixture();
		f.state.composer = "  \n";
		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
		expect(f.location.replace).toHaveBeenCalledTimes(1);

		const g = browserFixture();
		g.state.attachment = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		g.state.attachment = false;
		setCursorBusy(true);
		try {
			expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		} finally {
			setCursorBusy(false);
		}
		expect(g.noticeText()).toContain("Finish your work");
		expect(g.fetchAsset).not.toHaveBeenCalled();
		expect(g.location.replace).not.toHaveBeenCalled();
		expect(g.unregister).not.toHaveBeenCalled();
		expect(g.deleteCache).not.toHaveBeenCalled();
	});

	it("keeps an open voice composer, a field the learner typed into and a chosen answer", async () => {
		const f = browserFixture();
		installStaleBuildRecovery();
		f.state.voice = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		f.state.voice = false;

		const note = new FakeElement();
		note.value = "my unsent reflection";
		f.fire("input", note);
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		note.value = " ";
		const answer = new FakeInput("radio");
		f.fire("change", answer);
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.noticeText()).toContain("Finish your work");
		expect(f.fetchAsset).not.toHaveBeenCalled();
		answer.isConnected = false;
		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
	});

	it("keeps Quick check answers and edited code that live in component state, and says so in place", async () => {
		// QuestionRenderer marks a frame with unsubmitted answers, RunnableCodeBlock a block
		// with edits (they survive "Preview code" and Next unmounting their fields).
		const f = browserFixture();
		f.state.openWork = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.noticeText()).toContain("Finish your work");
		expect(f.fetchAsset).not.toHaveBeenCalled();
		expect(chunkUnavailableText()).toContain("Finish your work, then refresh");
		const missing = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://keating.test/assets/ActivityDialog.js"));
		expect(await loadChunkOr(missing)).toEqual({ default: ChunkUnavailable });
		expect(f.location.replace).not.toHaveBeenCalled();
		f.state.openWork = false;
		expect(chunkUnavailableText()).toBe("This part of Keating could not load. Refresh the page to try again.");
		f.state.online = false;
		expect(chunkUnavailableText()).toBe("This part needs a connection. Go online and try again.");
		f.state.online = true;
		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
	});

	it("keeps TanStack from reloading a route itself when recovery declines", async () => {
		for (const setup of ["offline", "composer text", "same build"] as const) {
			const f = browserFixture();
			if (setup === "offline") f.state.online = false;
			if (setup === "composer text") f.state.composer = "half-written question";
			if (setup === "same build") f.state.entry = "/assets/v1.js";
			const Route = lazyRouteComponent(() => loadRouteChunk(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://keating.test/assets/Chat.js"))));
			await Route.preload?.();
			let thrown: unknown;
			try { (Route as unknown as (props: object) => unknown)({}); } catch (error) { thrown = error; }
			expect(f.location.reload).not.toHaveBeenCalled();
			expect(f.location.replace).not.toHaveBeenCalled();
			expect(isStaleBuildError(thrown)).toBe(true);
			expect((thrown as Error).message.startsWith("Loading chunk failed")).toBe(true);
		}
	});

	it("hands a landing draft that has not reached the composer to the recovered page", async () => {
		const f = browserFixture();
		f.location.pathname = "/chat";
		f.location.search = "";
		f.location.hash = "#keating-practice=Explain+fractions+with+pizza";
		captureLandingDraft();
		f.location.href = "https://keating.test/chat";
		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
		const target = new URL(f.location.replace.mock.calls[0]![0]);
		expect(target.hash).toBe("#keating-practice=Explain+fractions+with+pizza");
		expect(target.pathname).toBe("/chat");
		applyLandingDraft({ getState: () => ({ text: "" }), setText() {} });
	});

	it("keeps the sign-in return's invite, state and destination across the reload", async () => {
		const f = browserFixture();
		// The sign-in return keeps its values in this tab's storage and takes them off the address.
		const tab = { getItem: (k: string) => f.saved.get(k) ?? null, setItem: (k: string, v: string) => { f.saved.set(k, v); }, removeItem: (k: string) => { f.saved.delete(k); } };
		const open = (href: string) => {
			const next = new URL(href, f.location.href);
			Object.assign(f.location, { href: next.href, pathname: next.pathname, search: next.search, hash: next.hash });
		};
		Object.assign(window, { sessionStorage: tab });
		window.history.replaceState = (_state: unknown, _title: string, next?: string | URL | null) => { if (next) open(String(next)); };
		open("/notorganic/callback?code=one-time-code&invite=INV-123&confirmed=1&state=attempt-state&returnTo=%2Fchat%3Flesson%3Dprivate");
		captureSignInReturn();
		expect(f.location.href).toBe("https://keating.test/notorganic/callback");

		expect(await recoverFromStaleBuild(missingModule)).toBe(true);
		// The recovered page loads in the same tab: module memory is gone, tab storage is not.
		Object.assign(window, { sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
		finishSignInReturn();
		Object.assign(window, { sessionStorage: tab });
		open(f.location.replace.mock.calls[0]![0]);
		captureSignInReturn();

		expect(f.location.href).toBe("https://keating.test/notorganic/callback");
		const values = signInReturnSearch();
		expect(new URL(f.location.replace.mock.calls[0]![0]).searchParams.has("keating-refresh")).toBe(true);
		expect(values.has("keating-refresh")).toBe(false);
		expect(values.get("code")).toBe("one-time-code");
		expect(values.get("invite")).toBe("INV-123");
		expect(values.get("state")).toBe("attempt-state");
		expect(values.get("returnTo")).toBe("/chat?lesson=private");
		finishSignInReturn();
	});

	it("keeps the lesson when a chunk inside the page is missing and recovery declines", async () => {
		const missing = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://keating.test/assets/StudyGameDialog.js"));
		const f = browserFixture();
		f.state.online = false;
		expect(await loadChunkOr(missing)).toEqual({ default: ChunkUnavailable });
		f.state.online = true;
		f.state.composer = "my unsent question";
		expect(await loadChunkOr(missing, PlainCode)).toEqual({ default: PlainCode });
		expect(f.location.replace).not.toHaveBeenCalled();
		expect(f.unregister).not.toHaveBeenCalled();
		expect(f.deleteCache).not.toHaveBeenCalled();
		const unrelated = new Error("Dialog failed to initialise");
		await expect(loadChunkOr(() => Promise.reject(unrelated))).rejects.toBe(unrelated);

		f.state.composer = "";
		const pendingNavigation = Symbol("pending");
		const outcome = await Promise.race([loadChunkOr(missing), new Promise(resolve => setTimeout(resolve, 50, pendingNavigation))]);
		expect(outcome).toBe(pendingNavigation);
		expect(f.location.replace).toHaveBeenCalledTimes(1);
	});
});

