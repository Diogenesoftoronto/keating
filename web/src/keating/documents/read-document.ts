import { hasOcrConsent } from "./ocr-consent";
import type { ReaderReply, ReaderRequest } from "./reader.worker";
import type { ReadPage, ReadProgress } from "./types";

/**
 * Reads a PDF on this device. Pages with a text layer come back at once;
 * scanned pages are shared between a few workers, each running the OCR model
 * on one thread.
 */

/** Scanned pages read when a document is attached. The reader can read the rest when asked. */
export const SCANNED_PAGES_AT_ATTACH = 40;
/** Idle workers hold the model in memory; let them go after this long. */
const IDLE_MS = 120_000;

export interface ReadOptions {
	onProgress?: (progress: ReadProgress) => void;
	signal?: AbortSignal;
	/** How many scanned pages to read now. */
	scannedPageLimit?: number;
}

interface Slot {
	worker: Worker;
	busy: boolean;
}

const slots: Slot[] = [];
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;

/** Set VITE_OCRIA_NANO_BASE_URL to serve the model files yourself; otherwise they come from the pinned Hugging Face release. */
const MODEL_BASE_URL: string | undefined = import.meta.env?.VITE_OCRIA_NANO_BASE_URL || undefined;

function workerCount(): number {
	const cores = navigator.hardwareConcurrency || 2;
	const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
	// Each worker holds its own copy of the model, so phones and small laptops get one.
	return Math.max(1, Math.min(memory >= 8 ? 3 : 1, Math.floor(cores / 2)));
}

function acquire(): Slot {
	clearTimeout(idleTimer);
	let slot = slots.find((candidate) => !candidate.busy);
	if (!slot) {
		slot = { worker: new Worker(new URL("./reader.worker.ts", import.meta.url), { type: "module", name: "keating-document-reader" }), busy: false };
		slots.push(slot);
	}
	slot.busy = true;
	return slot;
}

function release(slot: Slot, discard = false) {
	slot.busy = false;
	if (discard) {
		slot.worker.terminate();
		const index = slots.indexOf(slot);
		if (index >= 0) slots.splice(index, 1);
	}
	clearTimeout(idleTimer);
	if (slots.length && slots.every((candidate) => !candidate.busy)) {
		idleTimer = setTimeout(() => {
			for (const idle of slots.splice(0)) idle.worker.terminate();
		}, IDLE_MS);
	}
}

type Job = ReaderRequest extends infer Request ? (Request extends { id: number } ? Omit<Request, "id"> : never) : never;

function ask(job: Job, signal: AbortSignal | undefined, onEvent?: (reply: ReaderReply) => void): Promise<ReadPage[]> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("Reading was cancelled.", "AbortError"));
			return;
		}
		const slot = acquire();
		const id = nextId++;
		const finish = (discard: boolean) => {
			slot.worker.removeEventListener("message", onMessage);
			slot.worker.removeEventListener("error", onError);
			signal?.removeEventListener("abort", onAbort);
			release(slot, discard);
		};
		const onMessage = (event: MessageEvent<ReaderReply>) => {
			const reply = event.data;
			if (reply.id !== id) return;
			if (reply.kind === "surveyed" || reply.kind === "read") {
				finish(false);
				resolve(reply.pages);
			} else if (reply.kind === "failed") {
				finish(false);
				reject(new Error(reply.message));
			} else onEvent?.(reply);
		};
		const onError = (event: ErrorEvent) => {
			finish(true);
			reject(new Error(event.message || "The document reader stopped."));
		};
		// A worker cannot be interrupted mid-page, so a cancelled job takes its worker with it.
		const onAbort = () => {
			finish(true);
			reject(new DOMException("Reading was cancelled.", "AbortError"));
		};
		slot.worker.addEventListener("message", onMessage);
		slot.worker.addEventListener("error", onError);
		signal?.addEventListener("abort", onAbort, { once: true });
		slot.worker.postMessage({ ...job, id } as ReaderRequest);
	});
}

/** Replaces pages by number, keeping document order. */
export function mergePages(pages: readonly ReadPage[], read: readonly ReadPage[]): ReadPage[] {
	const fresh = new Map(read.map((page) => [page.number, page]));
	return pages.map((page) => fresh.get(page.number) ?? page);
}

/** Deals page numbers out in turn, so every worker's share is spread across the document. */
export function dealPages(pages: readonly number[], hands: number): number[][] {
	const count = Math.max(1, Math.min(hands, pages.length));
	return Array.from({ length: count }, (_, hand) => pages.filter((_, index) => index % count === hand));
}

/** Reads the named scanned pages from their images. */
export async function readScannedPages(bytes: Uint8Array, pages: readonly number[], options: ReadOptions = {}): Promise<ReadPage[]> {
	if (!pages.length) return [];
	if (!hasOcrConsent()) throw new Error("Enable scanned-page reading to read these pages.");
	const { onProgress, signal } = options;
	// One failed share should stop the others instead of leaving them reading for nothing.
	const group = new AbortController();
	const stop = () => group.abort();
	signal?.addEventListener("abort", stop, { once: true });
	let done = 0;
	let modelReady = false;
	onProgress?.({ stage: "model" });
	try {
		const shares = await Promise.all(dealPages(pages, workerCount()).map((share) =>
			ask({ kind: "ocr", bytes, pages: share, modelBaseUrl: MODEL_BASE_URL }, group.signal, (reply) => {
				if (reply.kind === "page") done += 1;
				else if (reply.kind !== "model-ready" || modelReady) return;
				modelReady = true;
				onProgress?.({ stage: "reading", done, of: pages.length });
			})));
		return shares.flat().sort((left, right) => left.number - right.number);
	} catch (error) {
		group.abort();
		throw error;
	} finally {
		signal?.removeEventListener("abort", stop);
	}
}

/** Reads a whole document: text layers first, then up to `scannedPageLimit` scanned pages. Later scans stay "pending". */
export async function readDocument(bytes: Uint8Array, options: ReadOptions = {}): Promise<ReadPage[]> {
	options.onProgress?.({ stage: "opening" });
	const pages = await ask({ kind: "survey", bytes }, options.signal);
	return readAttachedScans(bytes, pages, options);
}

/** Resume scans after consent and respect the per-attachment limit across retries. */
export async function readAttachedScans(bytes: Uint8Array, pages: ReadPage[], options: ReadOptions = {}): Promise<ReadPage[]> {
	if (!hasOcrConsent()) return pages;
	const scanned = pages.filter((page) => page.source === "pending").map((page) => page.number);
	const remaining = (options.scannedPageLimit ?? SCANNED_PAGES_AT_ATTACH) - pages.filter(page => page.source === "ocr").length;
	const now = scanned.slice(0, Math.max(0, remaining));
	if (!now.length) return pages;
	return mergePages(pages, await readScannedPages(bytes, now, options));
}
