import { useEffect, useState } from "react";
import { motionReduced } from "../../lib/motion";

/** A whole history plays in about this long, however many steps it has. */
const PLAY = { whole: 13_000, slowest: 280, quickest: 45 };

export interface Playhead {
	/** The step being looked at; undefined while nothing in particular is. */
	at: number | undefined;
	playing: boolean;
	/** Looks at one step, or at none, and stops there. */
	set(step: number | undefined): void;
	/** Plays on from here, or stops. Where motion is not wanted it goes to the beginning, and the handle moves it on. */
	toggle(): void;
}

/** Moves through a record, step by step, from its first to its last. It comes to rest at the end. */
export function usePlayhead(first: number, steps: number): Playhead {
	const [at, setAt] = useState<number>();
	const [playing, setPlaying] = useState(false);
	useEffect(() => {
		if (!playing) return;
		const timer = setInterval(() => setAt((now) => {
			const next = (now ?? first - 1) + 1;
			if (next < steps) return next;
			setPlaying(false);
			return undefined;
		}), Math.min(PLAY.slowest, Math.max(PLAY.quickest, PLAY.whole / (steps - first))));
		return () => clearInterval(timer);
	}, [playing, first, steps]);
	return {
		at, playing,
		set(step) { setPlaying(false); setAt(step); },
		toggle() {
			if (playing) return setPlaying(false);
			setAt((now) => (now === undefined || now >= steps - 1 ? first : now));
			setPlaying(!motionReduced());
		},
	};
}
