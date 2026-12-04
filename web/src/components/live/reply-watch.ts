/**
 * Noticing that Keating is working out an answer.
 *
 * Providers tell the surface when the learner is heard and when Keating is
 * speaking, but several (GPT Live has no turn-completed event at all) say
 * nothing in between. That gap is the part of a conversation that most needs a
 * signal: a learner who stops talking and sees nothing change cannot tell
 * "thinking" from "dropped".
 *
 * The rule is deliberately small and provider-neutral. Once the learner's
 * transcript has gone quiet and Keating has not started to answer, the session
 * is waiting for a reply. It stops waiting the moment Keating produces any
 * transcript or sound, or after a ceiling so a lost reply never leaves the
 * surface thinking forever.
 */

export interface ReplyWatchTimers {
	setTimeout: (callback: () => void, ms: number) => unknown;
	clearTimeout: (handle: unknown) => void;
	now: () => number;
}

export interface ReplyWatchOptions {
	/** Silence after the learner's last transcript before we say a reply is awaited. */
	quietMs?: number;
	/** Longest we will keep saying so without hearing anything back. */
	ceilingMs?: number;
	/**
	 * Transcription of the learner often finishes after Keating has started to
	 * answer. A learner transcript arriving this soon after Keating's own words
	 * is that lag, not a new question.
	 */
	lagMs?: number;
}

export interface ReplyWatch {
	/** The learner's transcript advanced. */
	learnerSpoke(): void;
	/** Keating produced a transcript or audio. */
	keatingResponded(): void;
	/** Drop everything, for a reconnect or the end of the session. */
	reset(): void;
}

const realTimers: ReplyWatchTimers = {
	setTimeout: (callback, ms) => setTimeout(callback, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	now: () => Date.now(),
};

export function createReplyWatch(
	onChange: (waiting: boolean) => void,
	options: ReplyWatchOptions = {},
	timers: ReplyWatchTimers = realTimers,
): ReplyWatch {
	const quietMs = options.quietMs ?? 700;
	const ceilingMs = options.ceilingMs ?? 30_000;
	const lagMs = options.lagMs ?? 1_500;
	let quiet: unknown;
	let ceiling: unknown;
	let waiting = false;
	let lastKeatingAt = Number.NEGATIVE_INFINITY;

	const set = (next: boolean) => {
		if (waiting === next) return;
		waiting = next;
		onChange(next);
	};
	const clear = () => {
		if (quiet !== undefined) timers.clearTimeout(quiet);
		if (ceiling !== undefined) timers.clearTimeout(ceiling);
		quiet = undefined;
		ceiling = undefined;
	};

	return {
		learnerSpoke() {
			if (timers.now() - lastKeatingAt < lagMs) return;
			clear();
			set(false);
			quiet = timers.setTimeout(() => {
				quiet = undefined;
				set(true);
				ceiling = timers.setTimeout(() => {
					ceiling = undefined;
					set(false);
				}, ceilingMs);
			}, quietMs);
		},
		keatingResponded() {
			lastKeatingAt = timers.now();
			clear();
			set(false);
		},
		reset() {
			clear();
			lastKeatingAt = Number.NEGATIVE_INFINITY;
			set(false);
		},
	};
}
