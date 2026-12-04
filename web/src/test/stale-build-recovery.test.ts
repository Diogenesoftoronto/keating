import { afterEach, describe, expect, it, mock } from "bun:test";

import { setCursorBusy } from "../design-system/cursors/preference";
import { isStaleBuildError, recoverFromStaleBuild } from "../lib/stale-build-recovery";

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

function browserFixture() {
	const origin = "https://keating.test";
	const location = { origin, href: origin + "/courses?session=lesson-a#current", replace: mock((_url: string) => {}) };
	const state = { online: true, entry: "/assets/v2.js", status: 200, type: "text/javascript", editing: false, composer: "", attachment: false };
	const saved = new Map<string, string>();
	const stored = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) };
	const notice = { textContent: "", setAttribute() {} };
	const moduleTag = (src: string) => ({ getAttribute: () => src });
	const fetchAsset = mock(async (input: URL) => input.pathname === "/index.html"
		? new Response("replacement document", { headers: { "content-type": "text/html" } })
		: new Response("export {};", { status: state.status, headers: { "content-type": state.type } }));
	const unregister = mock(), deleteCache = mock();
	provide("navigator", { get onLine() { return state.online; }, serviceWorker: { getRegistrations: () => [{ unregister }] } });
	provide("window", { location, caches: {} });
	provide("caches", { keys: () => ["installed-shell"], delete: deleteCache });
	provide("sessionStorage", stored);
	provide("document", {
		// A chat page always has a mounted composer; only its contents count as open work.
		querySelector: (selector: string) => selector.startsWith("script") ? moduleTag("/assets/v1.js")
			: selector.endsWith("textarea") ? { value: state.editing ? "an unsent question" : state.composer }
			: selector.includes("Remove attachment") && state.attachment ? {} : null,
		createElement: () => notice, getElementById: () => notice, body: { append() {} },
	});
	provide("DOMParser", class { parseFromString() { return { querySelector: () => moduleTag(state.entry) }; } });
	provide("fetch", fetchAsset);
	return { location, state, saved, notice, fetchAsset, unregister, deleteCache };
}

const missingModule = new TypeError("Failed to fetch dynamically imported module");

describe("stale build navigation", () => {
	it("retains the installation offline and permits a later online recovery", async () => {
		const f = browserFixture();
		f.state.online = false;
		expect(await recoverFromStaleBuild(missingModule)).toBe(false);
		expect(f.notice.textContent).toContain("needs a connection");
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
		expect(f.notice.textContent).toContain("needs a connection");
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
		expect(f.notice.textContent).toContain("Finish your work");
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
		expect(g.notice.textContent).toContain("Finish your work");
		expect(g.fetchAsset).not.toHaveBeenCalled();
		expect(g.location.replace).not.toHaveBeenCalled();
		expect(g.unregister).not.toHaveBeenCalled();
		expect(g.deleteCache).not.toHaveBeenCalled();
	});
});
