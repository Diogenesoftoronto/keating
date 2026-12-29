/**
 * What every cue sounds like. A cue is a few layers: recordings from `public/sounds` for the things on the desk, and
 * recipes (`recipes.ts`) for the terminal and the robot. docs/design/sound-identity.md has the reasoning.
 *
 * Notes are semitones from A4 (440 Hz) and stay on the A major pentatonic (A B C♯ E F♯), so cues that overlap still agree.
 * The one exception is the falling step to D that says "not quite". It is the same step Recess uses.
 */
import type { RecipeName } from "./recipes";
import type { SoundCategory } from "./settings";

/** The files in `public/sounds` and how many takes there are of each, so a sound that repeats never repeats exactly. */
export const RECORDINGS = {
	card: 3, page: 2, key: 3, jot: 2,
	tick: 3, knock: 2, stamp: 2, bell: 1, mallet: 1,
	setdown: 2, attach: 2, detach: 1, crate: 2, lock: 1, brush: 2,
	chalk: 3, clock: 2,
	brass: 3, spark: 3, glass: 1, roller: 3, rip: 3, flutter: 3, puff: 3, match: 3, tape: 1,
	win: 1, finale: 1,
} as const;
export type RecordingName = keyof typeof RECORDINGS;

export interface SoundLayer {
	source: { file: RecordingName } | { recipe: RecipeName };
	/** Seconds after the cue starts. */
	at?: number;
	/** Level against the cue's other layers, in dB. */
	gain?: number;
	/** The note it plays. A layer without one is a noise: it follows `pitch` only loosely and drifts a little on each play. */
	note?: number;
	/** The note a glide ends on. */
	to?: number;
}

export interface Cue {
	category: SoundCategory;
	layers: readonly SoundLayer[];
	/** Level of the whole cue in dB, set by measuring it so that every cue of a category lands where it should. */
	level?: number;
	/** Still heard when the learner asks for essential sounds only. */
	essential?: boolean;
	/** Least time between two plays, in ms. */
	cooldown?: number;
	/** How many may sound at once before the oldest gives way. */
	voices?: number;
}

type Placement = Pick<SoundLayer, "at" | "gain">;
const file = (name: RecordingName, placement: Placement = {}): SoundLayer => ({ source: { file: name }, ...placement });
const synth = (recipe: RecipeName, placement: Pick<SoundLayer, "at" | "gain" | "note" | "to"> = {}): SoundLayer => ({ source: { recipe }, ...placement });

/** A run of notes, `every` seconds apart. */
function notes(steps: readonly number[], { at = 0, every = 0.09, gain = 0, on = "mallet" }: Placement & { every?: number; on?: "mallet" | "blip" | "beep" } = {}): SoundLayer[] {
	return steps.map((note, index) => ({ source: on === "mallet" ? { file: on } : { recipe: on }, at: at + index * every, gain, note }));
}

const CHECK_MARK = [file("tick", { gain: -5 }), ...notes([7, 12], { at: 0.09, every: 0.1 })];
const NOT_QUITE = [file("knock", { gain: -3 }), ...notes([-5, -7], { at: 0.05, every: 0.16 })];
/** Everything put away: the last card goes down, a chord walks up, one bell. */
const PUT_AWAY = [file("card", { gain: -4 }), file("knock", { at: 0.13, gain: -8 }), ...notes([0, 4, 7, 12], { at: 0.2, every: 0.085 }), file("bell", { at: 0.46, gain: -7 })];

export const CUES = {
	// Chat: the terminal at work.
	"chat.send": { category: "interface", level: 0.5, layers: [file("key")], cooldown: 120 },
	"chat.reply.start": { category: "interface", level: -4, layers: [synth("relay"), synth("blip", { at: 0.03, gain: -4, note: -5 })], cooldown: 400 },
	"chat.reply.complete": { category: "interface", level: -2, essential: true, layers: notes([0, 7], { on: "blip", every: 0.08 }), cooldown: 400 },
	"chat.tool.complete": { category: "interface", level: -3.5, layers: [synth("relay")], cooldown: 900 },
	"chat.error": { category: "interface", level: -1.5, essential: true, layers: [synth("relay"), ...notes([-5, -7], { on: "blip", at: 0.04, every: 0.14 })], cooldown: 1500 },

	// How an answer went. "question.correct" and any other family's "correct" come here too.
	"quiz.correct": { category: "learning", level: -4, essential: true, layers: CHECK_MARK },
	"quiz.partial": { category: "learning", level: -3.5, essential: true, layers: [file("jot", { gain: -5 }), ...notes([0, 2], { at: 0.12, every: 0.13 })] },
	"quiz.wrong": { category: "learning", level: -6.5, essential: true, layers: NOT_QUITE },
	"quiz.complete": { category: "learning", level: -5.5, essential: true, layers: PUT_AWAY, cooldown: 800, voices: 1 },

	// Flashcards: the four grades are four rungs of one chord.
	"flashcard.flip": { category: "interface", level: 0.5, layers: [file("card")], cooldown: 80 },
	"flashcard.grade.again": { category: "learning", level: -5, essential: true, layers: [file("card", { gain: -6 }), ...notes([-5], { at: 0.04 })] },
	"flashcard.grade.hard": { category: "learning", level: -3, essential: true, layers: notes([0]) },
	"flashcard.grade.good": { category: "learning", level: -2.5, essential: true, layers: notes([4]) },
	"flashcard.grade.easy": { category: "learning", level: -2, essential: true, layers: notes([7]) },
	"flashcard.complete": { category: "learning", level: -5.5, essential: true, layers: PUT_AWAY, cooldown: 800, voices: 1 },

	// Courses and the paper reader.
	"course.start": { category: "learning", level: -5, layers: [file("page"), ...notes([0], { at: 0.3, gain: -2 })], voices: 1 },
	"course.activity.complete": { category: "learning", level: -4.5, essential: true, layers: [file("stamp", { gain: -2 }), ...notes([0, 7], { at: 0.15, every: 0.11 })], cooldown: 400 },
	"course.complete": { category: "music", level: -5, essential: true, layers: [file("finale")], cooldown: 2000, voices: 1 },
	"reader.passage.save": { category: "interface", level: 2.5, layers: [file("jot")], cooldown: 150 },
	"reader.section.complete": { category: "learning", level: -4.5, essential: true, layers: [file("page", { gain: -3 }), ...notes([4, 7], { at: 0.26, every: 0.11 })], cooldown: 400 },

	// Study games: "arcade.<game>.<event>" resolves to the event.
	arcade: { category: "games", level: -3.5, layers: [file("chalk")], cooldown: 60 },
	"arcade.start": { category: "games", level: -4, layers: [synth("relay"), ...notes([0, 4, 7], { on: "blip", at: 0.05, every: 0.08 })], cooldown: 400, voices: 1 },
	"arcade.move": { category: "games", level: -4.5, layers: [synth("relay")], cooldown: 45, voices: 2 },
	"arcade.select": { category: "games", level: -4, layers: [file("chalk")], cooldown: 60 },
	"arcade.correct": { category: "games", level: -4, essential: true, layers: [file("chalk", { gain: -3 }), ...notes([7, 12], { at: 0.05, every: 0.09 })] },
	"arcade.wrong": { category: "games", level: -6.5, essential: true, layers: NOT_QUITE },
	"arcade.combo": { category: "games", level: -4, layers: notes([0]), cooldown: 50, voices: 4 },
	"arcade.streak": { category: "games", level: -5.5, layers: notes([0, 4, 7], { every: 0.065 }), cooldown: 200 },
	"arcade.warning": { category: "games", level: -1, essential: true, layers: notes([-5, -5], { on: "blip", every: 0.17 }), cooldown: 900, voices: 1 },
	"arcade.tick": { category: "games", level: -4.5, layers: [file("clock")], cooldown: 180, voices: 2 },
	"arcade.win": { category: "music", level: -6.5, essential: true, layers: [file("win")], cooldown: 1500, voices: 1 },
	// Steps down to a low, open chord and rests there: the round is over, and that is all it says.
	"arcade.lose": { category: "music", level: -10, essential: true, layers: [...notes([7, 4, 2], { every: 0.19 }), ...notes([0, -5, -12], { at: 0.6, every: 0.012 })], cooldown: 1500, voices: 1 },
	"arcade.complete": { category: "games", level: -5.5, essential: true, layers: PUT_AWAY, cooldown: 800, voices: 1 },
	// The counting beat brings in just this board's recordings before its first move.
	"arcade.trace.tick": { category: "games", level: -5, layers: [file("brass")], cooldown: 160 },
	"arcade.trace.wire": { category: "games", level: -4.5, essential: true, layers: [file("brass"), file("spark", { gain: -10, at: .012 }), ...notes([0], { on: "blip", at: .035 })], voices: 3 },
	"arcade.trace.pulse": { category: "games", level: -4, layers: [synth("blip", { note: -5 }), file("brass", { gain: -9 })], voices: 2 },
	"arcade.trace.fuse": { category: "games", level: -6, essential: true, layers: [file("spark"), file("brass", { gain: -4 }), ...notes([-5, -7], { on: "blip", at: .05, every: .16 })] },
	"arcade.trace.warning": { category: "games", level: -4, essential: true, layers: [file("spark", { gain: -3 }), ...notes([-5, -5], { on: "blip", every: .17 })], cooldown: 900 },
	"arcade.trace.lamp": { category: "games", level: -7.5, essential: true, layers: [file("brass"), file("glass", { at: .02 }), ...notes([-12, -5, 0], { at: .025, every: .07 })], cooldown: 800 },

	// Paper starts travelling before the slug hits. The stamp follows the tear by one swing of the handle.
	"arcade.misprint.tick": { category: "games", level: -2.5, layers: [file("key")], cooldown: 160 },
	"arcade.misprint.move": { category: "games", level: -2, layers: [file("roller"), file("card", { at: .04, gain: -6 })], cooldown: 55, voices: 2 },
	"arcade.misprint.type": { category: "games", level: -4, layers: [file("key", { at: .06 }), file("stamp", { at: .065, gain: -6 })], voices: 2 },
	"arcade.misprint.correct": { category: "games", level: -5, essential: true, layers: [file("tick"), ...notes([0, 7], { at: .05, every: .08 })] },
	"arcade.misprint.wrong": { category: "games", level: -6.5, essential: true, layers: [file("stamp"), ...notes([-5, -7], { at: .05, every: .16 })] },
	"arcade.misprint.warning": { category: "games", level: -4, essential: true, layers: [file("roller"), file("key", { at: .16, gain: -4 })], cooldown: 750 },
	"arcade.misprint.stamp": { category: "games", level: -5, essential: true, layers: [file("rip", { gain: -4 }), file("stamp", { at: .14 }), ...notes([-5], { at: .14, gain: -4 })], cooldown: 800 },

	// The moth carries the rustle of a whole book. The learner holds one slip.
	"arcade.bookmoth.tick": { category: "games", level: -2.5, layers: [file("card")], cooldown: 160 },
	"arcade.bookmoth.move": { category: "games", level: -2.5, layers: [file("card")], cooldown: 70, voices: 2 },
	"arcade.bookmoth.select": { category: "games", level: -2, layers: [file("card"), file("key", { gain: -6 })], cooldown: 70 },
	"arcade.bookmoth.correct": { category: "games", level: -5.5, essential: true, layers: [file("card"), file("flutter", { gain: -4 }), ...notes([0, 4], { at: .055, every: .092 })] },
	"arcade.bookmoth.daze": { category: "games", level: -5, layers: [file("puff"), ...notes([7, 12], { at: .19, every: .08 })], cooldown: 300 },
	"arcade.bookmoth.wrong": { category: "games", level: -6, essential: true, layers: [file("flutter"), ...notes([-5, -7], { at: .05, every: .16 })] },
	"arcade.bookmoth.land": { category: "games", level: -6, essential: true, layers: [file("rip"), file("flutter", { gain: -5 }), ...notes([-5, -7], { at: .05, every: .16 })] },
	"arcade.bookmoth.warning": { category: "games", level: -3, essential: true, layers: [file("flutter"), ...notes([-5], { gain: -5, at: .1 })], cooldown: 900 },
	"arcade.bookmoth.lamp": { category: "games", level: -3, layers: [file("match"), file("glass", { at: .22, gain: -5 })] },
	"arcade.bookmoth.smoke": { category: "games", level: -3, layers: [file("puff"), file("flutter", { at: .09, gain: -4 })] },
	"arcade.bookmoth.tape": { category: "games", level: -3, layers: [file("tape"), file("card", { at: .28, gain: -4 })] },


	// The robot: rigid, so it latches, glides at one speed and stops. It never bends or bounces, and it speaks an octave up.
	companion: { category: "companion", level: -2, layers: notes([16], { on: "beep" }), cooldown: 200, voices: 1 },
	"companion.pickup": { category: "companion", level: -2, layers: [synth("latch"), synth("servo", { at: 0.03, gain: -2, note: -12, to: -5 })], cooldown: 150, voices: 1 },
	"companion.drop": { category: "companion", level: -2, layers: [synth("latch"), synth("servo", { at: 0.03, gain: -2, note: -5, to: -12 })], cooldown: 150, voices: 1 },
	"companion.land": { category: "companion", level: -2, layers: [file("setdown"), synth("latch", { at: 0.06, gain: -8 })], cooldown: 120, voices: 2 },
	"companion.happy": { category: "companion", level: -4.5, layers: notes([12, 16, 19], { on: "beep", every: 0.085 }), cooldown: 400, voices: 1 },
	"companion.curious": { category: "companion", level: -3, layers: notes([14, 19], { on: "beep", every: 0.12 }), cooldown: 400, voices: 1 },
	"companion.sleepy": { category: "companion", level: -4.5, layers: [...notes([19, 14, 7], { on: "beep", every: 0.2 }), synth("servo", { at: 0.62, gain: -4, note: -8, to: -17 })], cooldown: 1000, voices: 1 },

	// Parts for the robot. A rarer crate gets one or two more notes and a bell, never a longer wait.
	kit: { category: "companion", layers: [file("attach")], cooldown: 80 },
	"kit.equip": { category: "companion", level: -1.5, layers: [file("attach"), ...notes([19], { on: "beep", at: 0.09, gain: -5 })], cooldown: 80 },
	"kit.unequip": { category: "companion", level: -2.5, layers: [file("detach"), ...notes([12], { on: "beep", at: 0.09, gain: -5 })], cooldown: 80 },
	"kit.crate.open": { category: "companion", level: -4.5, layers: [file("crate"), ...notes([0, 7], { at: 0.35, every: 0.12 })], cooldown: 500, voices: 1 },
	"kit.crate.open.uncommon": { category: "companion", level: -4.5, layers: [file("crate"), ...notes([0, 4, 7], { at: 0.35, every: 0.11 })], cooldown: 500, voices: 1 },
	"kit.crate.open.rare": { category: "companion", level: -5, layers: [file("crate"), ...notes([0, 4, 7, 12], { at: 0.35, every: 0.1 }), file("bell", { at: 0.68, gain: -9 })], cooldown: 500, voices: 1 },
	"kit.crate.open.masterwork": { category: "companion", level: -6, layers: [file("crate"), ...notes([-12, 0, 4, 7, 12, 16], { at: 0.35, every: 0.1 }), file("bell", { at: 0.88, gain: -6 })], cooldown: 500, voices: 1 },
	"kit.unlock": { category: "companion", level: -4, layers: [file("lock"), ...notes([7, 12], { at: 0.32, every: 0.1 })], cooldown: 300 },
	"kit.paint": { category: "companion", level: 0.5, layers: [file("brush")], cooldown: 200, voices: 2 },
} satisfies Record<string, Cue>;
export type CueId = keyof typeof CUES;

/** The key every note is in, as semitones above any A. */
const KEY = [0, 2, 4, 7, 9];
const inKey = (note: number): boolean => KEY.includes(((note % 12) + 12) % 12);

/**
 * Moves a note by some semitones and on to the nearest note of the key, the upper one of two. A game that raises its pitch
 * by one for every right answer in a row then climbs a scale instead of drifting away from every other sound. The step that
 * says "not quite" is outside the key on purpose, so it moves exactly.
 */
export function transpose(note: number, semitones: number): number {
	const moved = note + semitones;
	if (!semitones || !inKey(note)) return moved;
	for (let away = 0; ; away++) {
		if (inKey(Math.round(moved) + away)) return Math.round(moved) + away;
		if (inKey(Math.round(moved) - away)) return Math.round(moved) - away;
	}
}

const has = (id: string): id is CueId => Object.hasOwn(CUES, id);

/** Other words surfaces use for an event the catalogue already names. */
const SAME_EVENT: Record<string, string> = {
	incorrect: "wrong", partly: "partial",
	done: "complete", finish: "complete", finished: "complete", completed: "complete",
	failed: "error", failure: "error",
};
/** Where to look for an event whose own family has no sound for it, in this order. */
const FAMILIES = ["quiz", "arcade", "kit", "companion", "chat"] as const;

/**
 * Finds the cue for an id. An id the catalogue does not list falls back to its family and event ("arcade.trace.combo" is
 * "arcade.combo"), then to a shorter form of itself ("kit.crate.open.common" is "kit.crate.open"), then to the same event
 * in another family ("question.correct" is "quiz.correct"), then to the family's plain sound. Null means silence, which is
 * what an id nobody planned for should get.
 */
export function resolveCue(id: string): { id: CueId; cue: Cue } | null {
	const [family, ...rest] = id.trim().toLowerCase().split(".");
	const events = rest.map((event) => SAME_EVENT[event] ?? event);
	const candidates: string[] = [];
	for (let end = events.length; end > 0; end--) candidates.push([family, ...events.slice(0, end)].join("."), `${family}.${events[end - 1]}`);
	for (const event of events.reverse()) candidates.push(...FAMILIES.map((other) => `${other}.${event}`));
	const found = [...candidates, family].find(has);
	return found ? { id: found, cue: CUES[found] } : null;
}

/** The files of one recording, as they are named in `public/sounds`. */
export function takesOf(name: RecordingName): string[] {
	const takes = RECORDINGS[name];
	return Array.from({ length: takes }, (_, index) => (takes === 1 ? `${name}.mp3` : `${name}-${index + 1}.mp3`));
}

/** Every recording a category's cues use, which is what gets loaded when the first of them plays. */
export function recordingsOf(category: SoundCategory, game?: string): RecordingName[] {
	// Share the common cues, but keep the other machines off the network until they are played.
	const names = Object.entries(CUES as Record<string, Cue>)
		.filter(([id, cue]) => cue.category === category && (game === undefined || !id.startsWith("arcade.") || id.split(".").length < 3 || id.startsWith(`arcade.${game}.`)))
		.flatMap(([, cue]) => cue.layers.flatMap(({ source }) => ("file" in source ? [source.file] : [])));
	return [...new Set(names)];
}
