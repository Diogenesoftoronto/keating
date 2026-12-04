import { cursorBusy } from "../design-system/cursors/preference";
import { pendingLandingDraftFragment } from "./landing-draft";

const RECOVERY_PREFIX = "keating:stale-build-recovery";
const CONNECTION_NOTICE = "This part needs a connection. Go online and try again.";
const RELOAD_NOTICE = "This part of Keating could not load. Refresh the page to try again.";
const WORK_NOTICE = "Finish your work before reloading this page to update Keating.";
const NOTICE_ID = "keating-build-recovery-notice";
// Fields the learner has typed into in this document. Only connected ones can
// still hold text: an unmounted editor's content is already gone, and the
// composer keeps no draft outside its mounted panel.
const editedFields = new Set<Element>();
let pending: Promise<boolean> | undefined;

function errorMessage(error: unknown): string {
	if (error instanceof Error) return `${error.name} ${error.message}`.trim();
	if (typeof error === "string") return error;
	try {
		return JSON.stringify(error) ?? String(error);
	} catch {
		return String(error);
	}
}

export function isStaleBuildError(error: unknown): boolean {
	const message = errorMessage(error).toLowerCase();
	return (
		message.includes("failed to fetch dynamically imported module") ||
		message.includes("importing a module script failed") ||
		message.includes("error loading dynamically imported module") ||
		// Vite's preload helper rejects with this when a route's stylesheet is gone.
		message.includes("unable to preload css") ||
		message.includes("mime type") ||
		message.includes("text/html") ||
		message.includes("chunkloaderror") ||
		message.includes("loading chunk")
	);
}

function moduleEntry(doc: Document): URL | null {
	const src = doc.querySelector('script[type="module"][src]')?.getAttribute("src");
	if (!src) return null;
	const url = new URL(src, window.location.origin);
	return url.origin === window.location.origin ? url : null;
}

function showNotice(message: string): void {
	if (!document.body) return;
	let notice = document.getElementById(NOTICE_ID);
	if (!notice) {
		notice = document.createElement("div");
		notice.id = NOTICE_ID;
		notice.className = "app-status-recovery-notice";
		notice.setAttribute("role", "status");
		const text = document.createElement("span");
		const dismiss = document.createElement("button");
		dismiss.setAttribute("type", "button");
		dismiss.textContent = "Dismiss";
		dismiss.addEventListener("click", () => notice?.remove());
		notice.append(text, dismiss);
		document.body.append(notice);
	}
	const text = notice.firstElementChild;
	if (text) text.textContent = message;
}

/** Offline: go online. Online: the build could not be confirmed, so refresh. */
function showLoadNotice(): void {
	showNotice(navigator.onLine === false ? CONNECTION_NOTICE : RELOAD_NOTICE);
}

function fieldHasText(field: Element): boolean {
	// A chosen answer counts as work, like typed text.
	if (typeof HTMLInputElement !== "undefined" && field instanceof HTMLInputElement
		&& (field.type === "checkbox" || field.type === "radio")) return true;
	if ("value" in field && typeof field.value === "string") return field.value.trim() !== "";
	return (field.textContent ?? "").trim() !== "";
}

export function hasOpenWork(): boolean {
	// A reply still arriving, unsent composer text or a pending attachment, or any
	// other field the learner has typed into that still holds text.
	if (cursorBusy()) return true;
	// Work held in component state rather than a field: Quick check answers
	// (choice tiles are buttons, and Next unmounts a typed answer) and edited code.
	if (document.querySelector("[data-open-work]")) return true;
	const composer = document.querySelector("[data-composer-field] textarea");
	if (composer && fieldHasText(composer)) return true;
	if (document.querySelector('.composer-root [title="Remove attachment"]')) return true;
	// The voice composer unmounts the textarea (and drops data-composer-field)
	// while it holds the typed draft, attachments and any recorded audio.
	if (document.querySelector(".composer-root:not([data-composer-field])")) return true;
	for (const field of editedFields) {
		if (!field.isConnected) editedFields.delete(field);
		else if (fieldHasText(field)) return true;
	}
	return false;
}

async function replacementEntryIsReachable(current: URL): Promise<boolean> {
	const signal = AbortSignal.timeout(12_000);
	const options = { cache: "no-store", redirect: "error", signal } as const;
	const token = Date.now().toString(36);
	const documentUrl = new URL("/index.html", window.location.origin);
	// An exact precache match could return the old shell even with no-store.
	documentUrl.searchParams.set("keating-build-check", token);
	const shell = await fetch(documentUrl, options);
	if (!shell.ok || !/^text\/html\b/i.test(shell.headers.get("content-type") ?? "")) return false;
	const next = moduleEntry(new DOMParser().parseFromString(await shell.text(), "text/html"));
	if (!next || next.href === current.href) return false;
	next.searchParams.set("keating-build-check", token);
	const entry = await fetch(next, options);
	if (!entry.ok || !/^(?:text|application)\/(?:javascript|ecmascript)\b/i.test(entry.headers.get("content-type") ?? "")) return false;
	return (await entry.arrayBuffer()).byteLength > 0;
}

async function attemptRecovery(): Promise<boolean> {
	if (!navigator.onLine) {
		showNotice(CONNECTION_NOTICE);
		return false;
	}
	if (hasOpenWork()) {
		showNotice(WORK_NOTICE);
		return false;
	}
	try {
		const current = moduleEntry(document);
		if (!current) {
			showLoadNotice();
			return false;
		}
		const key = `${RECOVERY_PREFIX}:${current.href}`;
		if (sessionStorage.getItem(key)) {
			showLoadNotice();
			return false;
		}
		if (!await replacementEntryIsReachable(current) || !navigator.onLine) {
			showLoadNotice();
			return false;
		}
		if (hasOpenWork()) {
			showNotice(WORK_NOTICE);
			return false;
		}
		const url = new URL(window.location.href);
		url.searchParams.set("keating-refresh", Date.now().toString(36));
		// A landing draft is removed from the address when captured; hand it on.
		const draft = pendingLandingDraftFragment();
		if (draft) url.hash = url.hash.length > 1 ? `${draft}&${url.hash.slice(1)}` : draft;
		// Navigation already uses network-first HTML. Keep the installed worker,
		// offline shell, previously downloaded models and the full session URL.
		sessionStorage.setItem(key, "1");
		window.location.replace(url.href);
		return true;
	} catch {
		showLoadNotice();
		return false;
	}
}

export async function recoverFromStaleBuild(error: unknown): Promise<boolean> {
	if (typeof window === "undefined" || typeof navigator === "undefined" || !isStaleBuildError(error)) return false;
	pending ??= attemptRecovery().finally(() => { pending = undefined; });
	return pending;
}

export async function loadRouteChunk<T>(loader: () => Promise<T>): Promise<T> {
	try {
		return await loader();
	} catch (error) {
		if (await recoverFromStaleBuild(error)) {
			return new Promise<T>(() => {
				// Navigation has started. Keep the router from rendering a missing module.
			});
		}
		// TanStack's lazyRouteComponent reloads the page itself on the browser's
		// own module-fetch messages. Recovery declined (offline, same build or open
		// work), so rename the error: isStaleBuildError still matches it and the
		// route shows its connection screen, but the router does not reload.
		if (isStaleBuildError(error)) throw new Error(`Loading chunk failed: ${errorMessage(error)}`, { cause: error });
		throw error;
	}
}

export function installStaleBuildRecovery(): void {
	if (typeof window === "undefined") return;
	const markEdited = (event: Event) => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const field = target.closest("textarea, input, select, [contenteditable]:not([contenteditable=\"false\"])");
		if (field && !(field instanceof HTMLInputElement && ["button", "submit", "reset", "range", "color"].includes(field.type))) editedFields.add(field);
	};
	for (const type of ["input", "change", "compositionstart"]) {
		window.addEventListener(type, markEdited, { capture: true });
	}
	window.addEventListener("online", () => document.getElementById(NOTICE_ID)?.remove());
	window.addEventListener("vite:preloadError", (event) => {
		const payload = (event as Event & { payload?: unknown }).payload;
		// Vite must reject the import so loadRouteChunk can await this same
		// recovery. Cancelling this event makes the module resolve to undefined.
		void recoverFromStaleBuild(payload);
	});
	window.addEventListener("unhandledrejection", (event) => {
		if (!isStaleBuildError(event.reason)) return;
		event.preventDefault();
		void recoverFromStaleBuild(event.reason);
	});
}
