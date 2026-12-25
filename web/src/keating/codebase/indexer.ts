import type { RepoSourceErrorDetail } from "../../../../shared/codebase/index.js";
import type { IndexerProgress, IndexerReply, IndexerRequest, IndexerResults } from "./indexer.worker";

export type { BuiltCodebase, CodebaseCopy, IndexerProgress, RepoTarget, ReviewedChange } from "./indexer.worker";

/** A repository could not be opened. `detail` says why when the host did. */
export class CodebaseOpenError extends Error {
	readonly detail: RepoSourceErrorDetail | undefined;
	constructor(message: string, detail?: RepoSourceErrorDetail) {
		super(message);
		this.name = "CodebaseOpenError";
		this.detail = detail;
	}
}

export interface IndexerOptions {
	signal?: AbortSignal;
	onProgress?: (progress: IndexerProgress) => void;
	/** Test seam. */
	worker?: () => Worker;
}

const startWorker = () => new Worker(new URL("./indexer.worker.ts", import.meta.url), { type: "module", name: "keating-codebase-indexer" });

/** Runs one job in a worker of its own: an index holds megabytes, and ending the worker gives them back at once. */
export function runIndexer<Kind extends IndexerRequest["kind"]>(request: Extract<IndexerRequest, { kind: Kind }>, options: IndexerOptions = {}): Promise<IndexerResults[Kind]> {
	const { signal, onProgress } = options;
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		const worker = (options.worker ?? startWorker)();
		const finish = (settle: () => void) => {
			signal?.removeEventListener("abort", onAbort);
			worker.terminate();
			settle();
		};
		const onAbort = () => finish(() => reject(signal!.reason));
		worker.addEventListener("message", (event: MessageEvent<IndexerReply>) => {
			const reply = event.data;
			if (reply.kind === "progress") onProgress?.(reply.progress);
			else if (reply.kind === "failed") finish(() => reject(new CodebaseOpenError(reply.message, reply.detail)));
			else finish(() => resolve(reply.result as IndexerResults[Kind]));
		});
		worker.addEventListener("error", (event) => finish(() => reject(new CodebaseOpenError(event.message || "The indexer stopped."))));
		signal?.addEventListener("abort", onAbort, { once: true });
		worker.postMessage(request);
	});
}
