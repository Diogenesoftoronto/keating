import { emptyProgress, type CodebaseProgress } from "./progress";
import { changeProgress } from "./store";

/** What one step in learning does to the progress it finds. */
export type ProgressChange = (progress: CodebaseProgress) => CodebaseProgress;

export interface KeptProgress {
	progress: CodebaseProgress;
	/** Whether this device holds all of it. */
	isKept: boolean;
}

/**
 * Keeps the progress of one repository while its page is open. The page shows
 * a change at once. The device gets the change itself and not the page's copy,
 * because another page may have written to the same progress in the meantime.
 */
export class ProgressKeeper {
	#now: KeptProgress;
	/** Changes this device does not hold yet, oldest first. */
	#waiting: ProgressChange[] = [];
	#writing = Promise.resolve();

	constructor(progress: CodebaseProgress, private readonly show: (now: KeptProgress) => void) {
		this.#now = { progress, isKept: true };
		show(this.#now);
	}

	change(next: ProgressChange): Promise<void> {
		const progress = next(this.#now.progress);
		if (progress === this.#now.progress) return this.#writing;
		this.#waiting.push(next);
		this.#set({ progress });
		return this.#writing = this.#writing.then(() => this.#write());
	}

	async #write(): Promise<void> {
		const sent = [...this.#waiting];
		// An earlier turn took this change along.
		if (!sent.length) return;
		try {
			const { key, sha } = this.#now.progress;
			const progress = await changeProgress(key, (stored = emptyProgress(key, sha, Date.now())) => sent.reduce((current, next) => next(current), stored));
			this.#waiting = this.#waiting.slice(sent.length);
			// What other pages did is in there too. What came since is not, so that shows first.
			this.#set(this.#waiting.length ? { isKept: true } : { progress, isKept: true });
		} catch {
			// Storage is full or refused. What waits goes along with the next change.
			this.#set({ isKept: false });
		}
	}

	#set(next: Partial<KeptProgress>): void {
		this.#now = { ...this.#now, ...next };
		this.show(this.#now);
	}
}
