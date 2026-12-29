/**
 * The seam between surfaces that have something to announce and the sound system that
 * decides what, if anything, it sounds like. A surface calls `playCue` with a dotted id
 * ("quiz.correct", "arcade.trace.combo") and never touches audio itself. With no player
 * registered a cue does nothing, so tests and server renders stay silent.
 */
export interface SoundCueOptions {
	/** Scales the cue's own level, 0 to 1. */
	intensity?: number;
	/** Stereo position, -1 (left) to 1 (right). */
	pan?: number;
	/** Semitones above or below the cue's own pitch, for rising runs and combos. */
	pitch?: number;
}

export type SoundCuePlayer = (id: string, options?: SoundCueOptions) => void;

let player: SoundCuePlayer | null = null;

/** Installs the player and returns a function that removes it again. */
export function registerCuePlayer(next: SoundCuePlayer): () => void {
	player = next;
	return () => {
		if (player === next) player = null;
	};
}

export function playCue(id: string, options?: SoundCueOptions): void {
	try {
		player?.(id, options);
	} catch {
		/* A sound must never break the surface that asked for it. */
	}
}
