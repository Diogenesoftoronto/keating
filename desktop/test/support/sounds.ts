/** What Keating's sounds are made of, for the desktop apps: the tables of the web app's catalogue as data, and its rules. */
import { join } from "node:path";
import { CUES, RECORDINGS, resolveCue, transpose } from "../../../web/src/keating/sound/catalogue";
import { onsetOf } from "../../../web/src/keating/sound/onset";
import { MIX } from "../../../web/src/keating/sound/player";
import { categoryGain, masterGain, normalizeSoundSettings, SOUND_CATEGORIES } from "../../../web/src/keating/sound/settings";
import { contractDirectory } from "./contract.js";

export const soundsPath = join(contractDirectory, "sounds.json");

/** One cue to a line, so that a change can be read. */
export function writeSounds(): string {
  const cues = Object.entries(CUES).map(([id, cue]) => `    ${JSON.stringify(id)}: ${JSON.stringify(cue)}`);
  return `{\n  "recordings": ${JSON.stringify(RECORDINGS)},\n  "mix": ${JSON.stringify(MIX)},\n  "cues": {\n${cues.join(",\n")}\n  }\n}\n`;
}

export const resolves = (ids: string[]) => ids.map((id) => resolveCue(id)?.id ?? null);
export const transposes = (moves: [number, number][]) => moves.map(([note, semitones]) => transpose(note, semitones));

/** The learner's choices as they are read, and the gain of everything and of each category. */
export function gains(stored: unknown, flashcards?: unknown) {
  const settings = normalizeSoundSettings(stored, flashcards ?? undefined);
  return { settings, master: masterGain(settings), levels: SOUND_CATEGORIES.map((category) => categoryGain(settings, category)) };
}

/** Where a recording begins that is so loud for so many samples, to the microsecond: `[[240, 0.03], [40, 0.9]]`. */
export function begins(parts: [number, number][], sampleRate: number): number {
  const samples = Float32Array.from(parts.flatMap(([length, level]) => Array<number>(length).fill(level)));
  return Math.round(onsetOf({ sampleRate, getChannelData: () => samples }) * 1e6) / 1e6;
}
