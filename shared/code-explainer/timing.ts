/**
 * When everything happens. Scene lengths follow the rule the film scripts use:
 * the longer of a scene's minimum and lead + voice + tail, on whole frames.
 */
import {
  codeExplainerWords, findCodeExplainerCue, type CodeExplainerScene, type CodeExplainerSpec,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { round } from "./text.js";
import { speakable, spokenWordCounts } from "./speech.js";

/** A word as it is written, with when it starts and ends. */
export interface ExplainerTimedWord { w: string; s: number; e: number }

/** The shape the film scripts write to `timing.json`, so their tools read ours. Times count from the start of the video. */
export interface ExplainerSceneTiming {
  id: string;
  text: string;
  start: number;
  duration: number;
  voStart: number;
  voDuration: number;
  words: ExplainerTimedWord[];
}

export interface ExplainerTiming { total: number; fps: number; scenes: ExplainerSceneTiming[] }

/** Seconds of recorded speech, with its words when they are known. Their times count from the start of the recording. */
export type MeasuredNarration = number | { duration: number; words?: readonly ExplainerTimedWord[] };

export interface TimingOptions {
  fps?: number;
  /** Seconds before the voice starts in each scene. */
  lead?: number;
  /** Seconds after it ends. */
  tail?: number;
  /** Used for scenes without a recording. */
  wordsPerMinute?: number;
}

export const TIMING_DEFAULTS = { fps: 30, lead: 0.5, tail: 0.7, wordsPerMinute: 150 } as const;

const SENTENCE_END = /[.!?。！？…]["'”’)\]]*\s*$/;
const CLAUSE_END = /[,;:—–、，]["'”’)\]]*\s*$/;

/** Shares a stretch of speech among the words of a text: long words take longer, and a breath follows punctuation. */
export function spreadWords(text: string, start: number, duration: number): ExplainerTimedWord[] {
  const words = codeExplainerWords(text);
  const weights = words.map((word, index) => {
    const letters = speakable(word.text).replace(/[^\p{L}\p{N}]/gu, "").length;
    const gap = text.slice(word.start, words[index + 1]?.start ?? text.length);
    const rest = index === words.length - 1 ? 0 : SENTENCE_END.test(gap) ? 5 : CLAUSE_END.test(gap) ? 2.5 : 0;
    return { said: 2 + letters, rest };
  });
  const unit = duration / Math.max(1, weights.reduce((sum, weight) => sum + weight.said + weight.rest, 0));
  let at = start;
  return words.map((word, index) => {
    const { said, rest } = weights[index]!;
    const timed = { w: word.text, s: round(at, 3), e: round(at + said * unit, 3) };
    at += (said + rest) * unit;
    return timed;
  });
}

/** Seconds a voice needs for a text at a given rate. */
export function estimateNarration(text: string, wordsPerMinute: number = TIMING_DEFAULTS.wordsPerMinute): number {
  return spokenWordCounts(text).reduce((sum, count) => sum + count, 0) * 60 / wordsPerMinute;
}

/**
 * Plans the whole explainer. `narration` holds measured recordings by scene id;
 * a scene without one is paced by its words, so a silent, captioned explainer
 * still gives everyone time to read.
 */
export function planTiming(
  spec: Pick<CodeExplainerSpec, "scenes">, narration: Readonly<Record<string, MeasuredNarration>> = {}, options: TimingOptions = {},
): ExplainerTiming {
  const { fps, lead, tail, wordsPerMinute } = { ...TIMING_DEFAULTS, ...options };
  const frame = (seconds: number) => Math.round(seconds * fps) / fps;
  let cursor = 0;
  const scenes = spec.scenes.map((scene): ExplainerSceneTiming => {
    const recorded = Object.hasOwn(narration, scene.id) ? narration[scene.id] : undefined;
    const measured = typeof recorded === "number" ? { duration: recorded } : recorded;
    const voice = measured?.duration ?? estimateNarration(scene.narration, wordsPerMinute);
    const duration = frame(Math.max(scene.minSeconds ?? 0, lead + voice + tail));
    const start = frame(cursor);
    const voStart = frame(cursor + lead);
    const words = codeExplainerWords(scene.narration);
    const heard = measured?.words?.length === words.length ? measured.words : undefined;
    cursor = frame(cursor + duration);
    return {
      id: scene.id, text: scene.narration, start, duration, voStart, voDuration: round(voice, 3),
      words: heard
        ? heard.map((word, index) => ({ w: words[index]!.text, s: round(voStart + word.s, 3), e: round(voStart + word.e, 3) }))
        : spreadWords(scene.narration, voStart, voice),
    };
  });
  return { total: cursor, fps, scenes };
}

/** True when a timing was planned for this spec, so a stored one is not laid over a script that has changed since. */
export function timingMatches(spec: Pick<CodeExplainerSpec, "scenes">, timing: ExplainerTiming): boolean {
  return timing.scenes.length === spec.scenes.length && spec.scenes.every((scene, index) => {
    const planned = timing.scenes[index]!;
    return planned.id === scene.id && planned.text === scene.narration && planned.words.length === codeExplainerWords(scene.narration).length;
  });
}

/** What a voice says at one go, when nobody knows beforehand how long it will take. */
export interface SpokenSentence {
  /** As it is written. `speakable` turns it into what a voice says. */
  text: string;
  start: number;
  end: number;
  /** Where the film can wait for a voice that is not done yet: its caption is still there, and nothing that follows has begun. */
  until: number;
}

/** What is left of the sentence that is being said at a moment, or the next one when nothing is. */
export function sentenceAt(timing: ExplainerTiming, at: number): SpokenSentence | undefined {
  for (const { text, start, duration, words: times } of timing.scenes) {
    const from = times.findIndex((time) => time.e > at);
    if (from < 0) continue;
    const words = codeExplainerWords(text);
    let to = from;
    while (words[to + 1] && !SENTENCE_END.test(text.slice(words[to]!.start, words[to + 1]!.start))) to++;
    const end = times[to]!.e;
    return {
      text: text.slice(words[from]!.start, words[to + 1]?.start).trim(), start: times[from]!.s, end,
      until: Math.min(end + 0.2, (times[to + 1]?.s ?? start + duration) - 0.3),
    };
  }
  return undefined;
}

/** The highlight settles as the words are said, so it starts moving a little earlier. */
const ANTICIPATION = 0.25;
/** Time to take in a scene before its first focus, and to follow one step before the next. */
const SETTLE = 0.75;
const STEP = 0.8;

/** The cue of every step or point a scene moves through; empty for a layout that only appears. */
export function sceneCues(scene: CodeExplainerScene): Array<string | undefined> {
  const { layout } = scene;
  if (layout.type === "title") return [];
  return (layout.type === "recap" ? layout.points : layout.steps).map((step) => step.cue);
}

/** Seconds after the scene starts at which each step begins. They always increase, and leave the eye time between them. */
export function planSteps(scene: CodeExplainerScene, timing: ExplainerSceneTiming): number[] {
  const cues = sceneCues(scene);
  const words = codeExplainerWords(scene.narration);
  const opensSentence = words.map((word, index) => index === 0 || SENTENCE_END.test(scene.narration.slice(words[index - 1]!.start, word.start)));
  // A step with a cue starts at its words. The first one without starts with the scene.
  let from = 0;
  const anchors = cues.map((cue, index) => {
    const found = cue === undefined ? -1 : findCodeExplainerCue(scene.narration, cue, from);
    if (found >= 0) from = found + 1;
    return found >= 0 ? found : index === 0 ? 0 : undefined;
  });
  // The rest share the words between their neighbours, moving to the start of a sentence when one is near.
  for (let index = 0; index < anchors.length; index++) {
    if (anchors[index] !== undefined) continue;
    const previous = anchors[index - 1]!;
    const next = anchors.findIndex((anchor, position) => position > index && anchor !== undefined);
    const steps = (next < 0 ? anchors.length : next) - index + 1;
    const share = ((next < 0 ? words.length : anchors[next]!) - previous) / steps;
    const target = previous + share;
    const sentence = words.map((_, word) => word)
      .filter((word) => opensSentence[word] && word > previous && Math.abs(word - target) <= share / 2)
      .sort((left, right) => Math.abs(left - target) - Math.abs(right - target))[0];
    anchors[index] = sentence ?? Math.max(previous, Math.round(target));
  }
  const room = Math.max(0, Math.min(STEP, (timing.duration - SETTLE) / Math.max(1, anchors.length)));
  let earliest = Math.min(SETTLE, timing.duration);
  return anchors.map((anchor, index) => {
    const word = timing.words[Math.min(anchor!, timing.words.length - 1)];
    const wanted = index === 0 && cues[0] === undefined ? 0 : (word?.s ?? timing.voStart) - timing.start - ANTICIPATION;
    // Later steps keep their room even when the first ones crowd the end of the scene.
    const at = round(Math.max(earliest, Math.min(wanted, timing.duration - (anchors.length - index) * room)), 3);
    earliest = at + room;
    return at;
  });
}
