/**
 * What the learner decides about sound. Holds no audio code, so the settings store can own these
 * choices and Recess can follow them without either loading the player.
 */
export const SOUND_CATEGORIES = ["interface", "learning", "companion", "games", "music"] as const;
export type SoundCategory = (typeof SOUND_CATEGORIES)[number];

export interface SoundSettings {
	/** The one switch that silences everything Keating plays by itself, Recess included. */
	muted: boolean;
	/** Keeps only the cues that say how an answer went, that a reply is ready or that something failed. */
	essentialOnly: boolean;
	/** Overall volume, 0 to 100. */
	volume: number;
	/** Volume of each category, 0 to 100. */
	levels: Record<SoundCategory, number>;
}

export const DEFAULT_SOUND_SETTINGS: SoundSettings = {
	muted: false,
	essentialOnly: false,
	volume: 70,
	levels: { interface: 80, learning: 80, companion: 80, games: 80, music: 80 },
};

const percent = (value: unknown, fallback: number): number =>
	typeof value === "number" && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : fallback;

/**
 * Reads stored choices, whatever shape they are in. Before the sound system there was one switch, for
 * flashcards, which made the only sounds outside Recess. A learner who turned that off asked Keating to
 * be quiet, so the new sounds start muted for them.
 */
export function normalizeSoundSettings(value: unknown, flashcardSoundEnabled?: unknown): SoundSettings {
	if (!value || typeof value !== "object") return { ...DEFAULT_SOUND_SETTINGS, muted: flashcardSoundEnabled === false };
	const stored = value as Partial<SoundSettings>;
	const levels = (stored.levels && typeof stored.levels === "object" ? stored.levels : {}) as Partial<Record<SoundCategory, unknown>>;
	return {
		muted: stored.muted === true,
		essentialOnly: stored.essentialOnly === true,
		volume: percent(stored.volume, DEFAULT_SOUND_SETTINGS.volume),
		levels: Object.fromEntries(
			SOUND_CATEGORIES.map((category) => [category, percent(levels[category], DEFAULT_SOUND_SETTINGS.levels[category])]),
		) as Record<SoundCategory, number>,
	};
}

/** Loudness follows the square of a slider's travel closely enough, and the default position changes nothing. */
const sliderGain = (position: number, unity: number): number => (position / unity) ** 2;

/** The gain of everything together: 1 at the default volume, 0 while muted. */
export function masterGain(settings: SoundSettings): number {
	return settings.muted ? 0 : sliderGain(settings.volume, DEFAULT_SOUND_SETTINGS.volume);
}

/** The gain of one category under the master: 1 at its default volume. */
export function categoryGain(settings: SoundSettings, category: SoundCategory): number {
	return sliderGain(settings.levels[category], DEFAULT_SOUND_SETTINGS.levels[category]);
}
