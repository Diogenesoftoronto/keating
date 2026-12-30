/**
 * The jobs that take long, each in a thread of its own: reading a repository, telling its story, comparing two
 * commits. The rules of the web app start them with the browser's `Worker`, so there is one here that does the same.
 */
import { fileURLToPath } from "node:url";
import { parentPort, Worker as Thread } from "node:worker_threads";
import { RepoSourceError } from "../../../shared/codebase/index.js";
import { runIndexer, type IndexerOptions } from "../../../web/src/keating/codebase/indexer.js";
import type { IndexerReply, IndexerRequest } from "../../../web/src/keating/codebase/indexer.worker.js";
import { doInFolder, type FolderJob, type FolderResults } from "./folder.js";

type Listener = (event: { data: unknown; message: string }) => void;

/** A browser's worker, as far as `runIndexer` uses one. The program is one file, and that file knows when it runs in a thread. */
class ReaderWorker {
	private readonly thread = new Thread(fileURLToPath(import.meta.url));
	addEventListener(type: "message" | "error", listener: Listener) {
		if (type === "message") this.thread.on("message", (data) => listener({ data, message: "" }));
		else this.thread.on("error", (error: Error) => listener({ data: undefined, message: error.message }));
	}
	postMessage(message: unknown) { this.thread.postMessage(message); }
	terminate() { void this.thread.terminate(); }
}

/** Called once by the program, before anything starts a job. */
export function installWorkers() {
	Object.assign(globalThis, { Worker: ReaderWorker });
}

export const runInFolder = <Kind extends FolderJob["kind"]>(job: Extract<FolderJob, { kind: Kind }>, options: IndexerOptions = {}) =>
	runIndexer(job as never, options) as unknown as Promise<FolderResults[Kind]>;

/** What the program does when it is a thread of itself. */
export async function doJobs() {
	const port = parentPort!;
	const listeners: Array<(event: { data: IndexerRequest }) => void> = [];
	const reply = (message: Exclude<IndexerReply, { kind: "done" }> | { kind: "done"; result: unknown }) => port.postMessage(message);
	// The web app's worker listens and answers through `self`.
	Object.assign(globalThis, { self: { addEventListener: (_: string, listener: (typeof listeners)[number]) => listeners.push(listener), postMessage: reply } });
	const web = import("../../../web/src/keating/codebase/indexer.worker.js");
	port.on("message", async (request: IndexerRequest | FolderJob) => {
		if ("directory" in request) {
			doInFolder(request, (progress) => reply({ kind: "progress", progress })).then((result) => reply({ kind: "done", result }), (error: unknown) => reply({
				kind: "failed", message: error instanceof Error ? error.message : String(error), ...(error instanceof RepoSourceError ? { detail: error.detail } : {}),
			}));
			return;
		}
		await web;
		for (const listener of listeners) listener({ data: request });
	});
}
