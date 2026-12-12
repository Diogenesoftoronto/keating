import { hasOcrConsent } from "./ocr-consent";
import { ingestDocument, type IngestedDocument } from "./ingest-document";
import type { ReadProgress } from "./types";

/**
 * Reading starts the moment a PDF is attached, not when the message is sent,
 * so the composer can show how far it has got. One entry per attachment id.
 */

export interface AttachmentRead {
	progress?: ReadProgress;
	/** Pages read from scans, once reading has finished. */
	scannedPages?: number;
	pendingPages?: number;
	done?: boolean;
	error?: string;
}

interface Entry {
	promise: Promise<IngestedDocument>;
	controller: AbortController;
	consented: boolean;
	state: AttachmentRead;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const NOTHING: AttachmentRead = {};

function publish(entry: Entry, state: AttachmentRead) {
	entry.state = state;
	for (const listener of listeners) listener();
}

export function subscribeAttachmentReads(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function attachmentReadOf(id: string): AttachmentRead {
	return entries.get(id)?.state ?? NOTHING;
}

/** Starts reading `file`, or returns the read already under way for this attachment. */
export function readAttachment(id: string, file: Blob & { name: string }): Promise<IngestedDocument> {
	const current = entries.get(id);
	if (current && !(current.state.pendingPages && !current.consented && hasOcrConsent())) return current.promise;
	const controller = new AbortController();
	const entry: Entry = { controller, consented: hasOcrConsent(), state: { progress: { stage: "opening" } }, promise: undefined as unknown as Promise<IngestedDocument> };
	entry.promise = ingestDocument(file, {
		preview: false,
		signal: controller.signal,
		onProgress: (progress) => publish(entry, { progress }),
	}).then(
		(document) => {
			publish(entry, { done: true, pendingPages: document.pages.filter(page => page.source === "pending").length, scannedPages: document.pages.filter((page) => page.source === "ocr").length });
			return document;
		},
		(error: unknown) => {
			publish(entry, { error: error instanceof Error ? error.message : "This document could not be read." });
			throw error;
		},
	);
	// The composer awaits this at send time; an attachment removed first must not leave an unhandled rejection.
	entry.promise.catch(() => {});
	entries.set(id, entry);
	for (const listener of listeners) listener();
	return entry.promise;
}

/** Stops and forgets a read: the attachment was removed, or its message was sent. */
export function forgetAttachmentRead(id: string) {
	const entry = entries.get(id);
	if (!entry) return;
	entry.controller.abort();
	entries.delete(id);
	for (const listener of listeners) listener();
}
