/**
 * Measuring and breaking text. The compiled document has to be the same in Node
 * and in every browser, so nothing here asks the platform how wide a letter is.
 */
import { EXPLAINER_FONTS, MEASURED_CHARACTERS } from "./assets.js";

export type FontKey = keyof typeof EXPLAINER_FONTS;

const places = new Map(Array.from(MEASURED_CHARACTERS, (character, index) => [character, index]));
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Emoji_Presentation}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6]/u;
const CLUSTER = /\P{M}(?:[\p{M}\u{1f3fb}-\u{1f3ff}]|\u200d\P{M})*|\p{M}+/gu;
// Control, zero-width and bidirectional characters can make source read differently from what it does.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]|\p{Surrogate}/gu;

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** Rounds away differences no viewer can see, so equal layouts print equal numbers. */
export const round = (value: number, digits = 2): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale + 0;
};

/** Words meant for reading, without the backticks an author may put around code. */
export const plainText = (text: string): string => text.replaceAll("`", "");

/** Shows a stand-in for characters that hide or reorder their neighbours. */
export const revealHidden = (text: string): string => text.replace(HIDDEN, "\ufffd");

/** What a reader would call one character: a letter with its accents, or a joined emoji. */
export const splitCharacters = (text: string): string[] => text.match(CLUSTER) ?? [];

/** The start of a text that keeps to `maximum` without cutting a character in two. */
export function startOf(text: string, maximum: number): string {
  if (text.length <= maximum) return text;
  let kept = "";
  for (const character of splitCharacters(text)) {
    if (kept.length + character.length > maximum) break;
    kept += character;
  }
  return kept;
}

/** Columns one character takes in a monospaced pane. */
export const columnsOf = (character: string): number => WIDE.test(character) ? 2 : 1;

function advanceOf(character: string, font: FontKey): number {
  const { widths } = EXPLAINER_FONTS[font];
  const place = places.get(character) ?? places.get(character.normalize("NFD")[0]!);
  return (place === undefined ? 0 : widths[place]!) || 600 * columnsOf(character);
}

export function textWidth(text: string, font: FontKey, size: number): number {
  let width = 0;
  for (const character of splitCharacters(text)) width += advanceOf(character, font);
  return width * size / 1000;
}

const SEPARATOR = /[/._:=,-]/;

/** Cuts a word where it may break: after a separator, before a capital inside a name, and around wide characters. */
export function wordParts(word: string): string[] {
  const parts: string[] = [];
  let previous = "";
  for (const character of splitCharacters(word)) {
    const opens = !previous || WIDE.test(character) || WIDE.test(previous) || (/[a-z0-9]/.test(previous) && /[A-Z]/.test(character))
      || (SEPARATOR.test(previous) && !SEPARATOR.test(character));
    if (opens) parts.push(character);
    else parts[parts.length - 1] += character;
    previous = character;
  }
  return parts;
}

/** Breaks a word that is wider than its line, at one of its natural places when it can. */
function breakWord(word: string, font: FontKey, size: number, width: number): string[] {
  if (textWidth(word, font, size) <= width) return [word];
  const pieces: string[] = [];
  let piece = "";
  for (const part of wordParts(word)) {
    if (textWidth(piece + part, font, size) <= width) {
      piece += part;
      continue;
    }
    if (piece) pieces.push(piece);
    piece = "";
    for (const character of splitCharacters(part)) {
      if (piece && textWidth(piece + character, font, size) > width) {
        pieces.push(piece);
        piece = "";
      }
      piece += character;
    }
  }
  if (piece) pieces.push(piece);
  return pieces;
}

export function wrapText(text: string, font: FontKey, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const joined = line ? `${line} ${word}` : word;
    if (textWidth(joined, font, size) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    const pieces = breakWord(word, font, size, width);
    lines.push(...pieces.slice(0, -1));
    line = pieces.at(-1) ?? "";
  }
  if (line) lines.push(line);
  return lines;
}

/** Wraps to the same number of lines as `wrapText`, with the lines as even as they can be. */
export function balanceText(text: string, font: FontKey, size: number, width: number): string[] {
  const count = wrapText(text, font, size, width).length;
  if (count < 2) return wrapText(text, font, size, width);
  let narrow = width / 2;
  let wide = width;
  for (let step = 0; step < 12; step++) {
    const middle = (narrow + wide) / 2;
    if (wrapText(text, font, size, middle).length > count) narrow = middle;
    else wide = middle;
  }
  return wrapText(text, font, size, wide);
}

export interface FittedText { size: number; lines: string[] }

/** The largest of `sizes` (listed large to small) at which the text keeps to `maximumLines`. */
export function fitText(text: string, font: FontKey, sizes: readonly number[], width: number, maximumLines: number): FittedText {
  const fits = sizes.find((size) => wrapText(text, font, size, width).length <= maximumLines) ?? sizes.at(-1)!;
  return { size: fits, lines: balanceText(text, font, fits, width) };
}
