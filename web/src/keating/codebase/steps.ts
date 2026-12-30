/** Work that is cut into steps, so that a page can go on drawing and listening between them. */
export type Steps<T> = Generator<void, T>;

/** Does all of it now. */
export function atOnce<T>(steps: Steps<T>): T {
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

/** Longest stretch without letting the page draw. A frame has 16 ms, and the page needs some of them. */
const STRETCH = 8;

const pause = (): Promise<void> => {
	const { scheduler } = globalThis as { scheduler?: { yield?(): Promise<void> } };
	return scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve));
};

/** Does it a few steps at a time. Undefined when `signal` ended it before it was done. */
export async function inTurns<T>(steps: Steps<T>, signal: AbortSignal): Promise<T | undefined> {
	while (!signal.aborted) {
		const until = performance.now() + STRETCH;
		do {
			const step = steps.next();
			if (step.done) return step.value;
		} while (performance.now() < until);
		await pause();
	}
	return undefined;
}
