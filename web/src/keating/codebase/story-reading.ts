import { targetOf, type CodebaseStory } from "../../../../shared/codebase/index.js";
import { explainFailure, openStory, type OpenFailure, type StoryOptions, type StorySearch } from "./library";
import type { SavedCodebase } from "./store";

type Standing =
	| { status: "looking" | "reading" | "ready" }
	| { status: "unread"; why?: string }
	| { status: "failed"; failure: OpenFailure };

/** Where reading a history stands. A story that is there stays while it is read again, and when that fails. */
export type Reading = Standing & { story?: CodebaseStory };

interface Job {
	stop: AbortController;
	/** It asks the forge when no story is kept. */
	reads: boolean;
	isDone: boolean;
	/** Never fails: what went wrong is told in `why`. */
	outcome: Promise<StorySearch>;
}

/** The history of one repository while a page is open: what is known of it, and one reading that everyone who needs it can wait for. */
export interface StoryReading {
	current(): Reading;
	subscribe(listener: () => void): () => void;
	/** Finds the story that is kept. With `isWanted` it is read when there is none, if the forge can spare it. */
	look(isWanted: boolean): void;
	/** Reads it now, also in place of the story that is there. */
	read(): void;
	/** The story that is there, or what comes of the reading that is under way, or of a new one. */
	ask(): Promise<StorySearch>;
	stop(): void;
}

export function createStoryReading(codebase: SavedCodebase, options: Pick<StoryOptions, "fetch" | "worker"> = {}): StoryReading {
	let reading: Reading = { status: "looking" };
	let job: Job | undefined;
	const listeners = new Set<() => void>();

	const start = (read: StoryOptions["read"]): Job => {
		job?.stop.abort();
		const stop = new AbortController();
		const { signal } = stop;
		const settle = (standing: Standing, story = reading.story) => {
			if (signal.aborted) return;
			reading = { ...standing, ...(story ? { story } : {}) };
			for (const tell of listeners) tell();
		};
		const next: Job = {
			stop, reads: read !== undefined, isDone: false,
			outcome: openStory(codebase, { ...options, signal, read, onReading: () => settle({ status: "reading" }) }).then(
				(search) => { settle(search.story ? { status: "ready" } : { status: "unread", why: search.why }, search.story); return search; },
				(error: unknown) => {
					const failure = explainFailure(error, targetOf(codebase.repo)!);
					settle({ status: "failed", failure });
					return { why: `${failure.title}. ${failure.message}` };
				},
			).finally(() => { next.isDone = true; }),
		};
		return job = next;
	};

	return {
		current: () => reading,
		subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		look(isWanted) { if (!reading.story && reading.status !== "reading") start(isWanted ? "spare" : undefined); },
		read: () => { start("now"); },
		async ask() {
			if (reading.story) return { story: reading.story };
			let waited = job?.reads && !job.isDone ? job : start("spare");
			for (;;) {
				const search = await waited.outcome;
				if (job === waited) return search;
				// Another took its place, for a page that was opened meanwhile.
				waited = job!;
			}
		},
		stop: () => job?.stop.abort(),
	};
}
