/** What one step does to the record it finds. */
export type RecordChange<T> = (record: T) => T;

export interface KeptRecord<T> {
	progress: T;
	/** Whether this device holds all of it. */
	isKept: boolean;
}

/**
 * Keeps a learner's record while its page is open. The page shows a change at
 * once. The device gets the change itself and not the page's copy, because
 * another page may have written to the same record in the meantime.
 */
export class RecordKeeper<T> {
	#now: KeptRecord<T>;
	/** Changes this device does not hold yet, oldest first. */
	#waiting: RecordChange<T>[] = [];
	#writing = Promise.resolve();

	/** `write` applies a change to the record as it is stored now, and gives back what is stored then. */
	constructor(record: T, private readonly write: (change: RecordChange<T>, shown: T) => Promise<T>, private readonly show: (now: KeptRecord<T>) => void) {
		this.#now = { progress: record, isKept: true };
		show(this.#now);
	}

	change(next: RecordChange<T>): Promise<void> {
		return this.note(next) ? this.keep() : this.#writing;
	}

	/** Shows a change without storing it yet. False when it changes nothing. */
	note(next: RecordChange<T>): boolean {
		const progress = next(this.#now.progress);
		if (progress === this.#now.progress) return false;
		this.#waiting.push(next);
		this.#set({ progress });
		return true;
	}

	/** Stores what waits. */
	keep(): Promise<void> {
		return this.#writing = this.#writing.then(() => this.#write());
	}

	async #write(): Promise<void> {
		const sent = [...this.#waiting];
		// An earlier turn took this change along.
		if (!sent.length) return;
		try {
			const progress = await this.write((stored) => sent.reduce((current, next) => next(current), stored), this.#now.progress);
			this.#waiting = this.#waiting.slice(sent.length);
			// What other pages did is in there too. What came since is not, so that shows first.
			this.#set(this.#waiting.length ? { isKept: true } : { progress, isKept: true });
		} catch {
			// Storage is full or refused. What waits goes along with the next change.
			this.#set({ isKept: false });
		}
	}

	#set(next: Partial<KeptRecord<T>>): void {
		this.#now = { ...this.#now, ...next };
		this.show(this.#now);
	}
}
