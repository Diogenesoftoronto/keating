/** Captions: which words are on screen together, and for how long. */
import { codeExplainerWords, type CodeExplainerSpec } from "../../packages/learner-contracts/src/code-explainer.js";
import { balanceText, plainText, textWidth, wrapText } from "./text.js";
import { spreadWords, type ExplainerTiming } from "./timing.js";

export const CAPTION_SIZE = 38;
const CAPTION_COLUMNS = 48;
const CAPTION_LINES = 2;
export const CAPTION_WIDTH = textWidth("m".repeat(CAPTION_COLUMNS), "code", CAPTION_SIZE);

export interface ExplainerCaption {
  /** Index of the scene it belongs to. A caption never crosses into the next one. */
  scene: number;
  start: number;
  end: number;
  lines: string[];
}

const JOINS = /^(?:and|but|or|so|because|which|that|when|where|while|if|then|than|as|to|for|with|from|into|before|after|until|without|through|in|on|by|at)$/i;

/** How natural it is to stop reading after a stretch of text; lower is better. */
function breakCost(text: string, next: string): number {
  if (/[.!?。！？…]["'”’)\]]*\s*$/.test(text)) return 0;
  if (/[,;:—–、，]["'”’)\]]*\s*$/.test(text)) return 8;
  return JOINS.test(next.replace(/[^\p{L}]/gu, "")) ? 22 : 50;
}

/** Groups words into captions of up to two lines that break where a reader would breathe. */
function groupWords(text: string): Array<{ from: number; to: number; text: string }> {
  const words = codeExplainerWords(text);
  const slice = (from: number, to: number) => plainText(text.slice(from === 0 ? 0 : words[from]!.start, words[to + 1]?.start ?? text.length)).replace(/\s+/g, " ").trim();
  // best[index] is the cheapest way to caption every word before `index`.
  const best: Array<{ cost: number; from: number }> = [{ cost: 0, from: 0 }];
  for (let end = 1; end <= words.length; end++) {
    let choice = { cost: Infinity, from: end - 1 };
    for (let from = end - 1; from >= 0; from--) {
      const line = slice(from, end - 1);
      const fits = wrapText(line, "code", CAPTION_SIZE, CAPTION_WIDTH).length <= CAPTION_LINES;
      if (!fits && from < end - 1) break;
      const sentences = Math.max(0, (line.match(/[.!?。！？]["'”’)\]]*\s+(?=\S)/g) ?? []).length);
      const slack = (line.length - 64) / 64;
      const cost = best[from]!.cost + breakCost(line, words[end]?.text ?? "") + sentences * 24 + slack * slack * 30;
      if (cost < choice.cost) choice = { cost, from };
    }
    best.push(choice);
  }
  const groups: Array<{ from: number; to: number; text: string }> = [];
  for (let end = words.length; end > 0; end = best[end]!.from) {
    const { from } = best[end]!;
    groups.unshift({ from, to: end - 1, text: slice(from, end - 1) });
  }
  return groups;
}

export function explainerCaptions(spec: Pick<CodeExplainerSpec, "scenes">, timing: ExplainerTiming): ExplainerCaption[] {
  const frame = (seconds: number) => Math.round(seconds * timing.fps) / timing.fps;
  return spec.scenes.flatMap((scene, index) => {
    const planned = timing.scenes[index]!;
    const text = scene.caption ?? scene.narration;
    const words = scene.caption === undefined ? planned.words : spreadWords(text, planned.voStart, planned.voDuration);
    const sceneEnd = frame(planned.start + planned.duration);
    const groups = groupWords(text);
    const starts = groups.map((group) => frame(Math.max(planned.start, (words[group.from]?.s ?? planned.voStart) - 0.1)));
    return groups.map((group, position): ExplainerCaption => {
      const next = starts[position + 1] ?? sceneEnd;
      const spoken = frame((words[group.to]?.e ?? next) + 0.4);
      // Closing a short gap avoids a blink between two captions; a long one is a real pause.
      const end = next - spoken < 0.8 && position < groups.length - 1 ? next : Math.min(next, Math.max(spoken, frame(starts[position]! + 1)));
      return { scene: index, start: starts[position]!, end, lines: balanceText(group.text, "code", CAPTION_SIZE, CAPTION_WIDTH) };
    }).filter((caption) => caption.end > caption.start);
  });
}

function stamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds * 1000));
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(Math.floor(total / 3_600_000))}:${pad(Math.floor(total / 60_000) % 60)}:${pad(Math.floor(total / 1000) % 60)}.${pad(total % 1000, 3)}`;
}

/** The same captions as a WebVTT file, for players that show their own. */
export function explainerVtt(captions: readonly ExplainerCaption[]): string {
  const text = (line: string) => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `WEBVTT\n\n${captions.map((caption) => `${stamp(caption.start)} --> ${stamp(caption.end)}\n${caption.lines.map(text).join("\n")}\n`).join("\n")}`;
}
