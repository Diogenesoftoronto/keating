/** What Chinese and Japanese are written with. They put no space between two words, and end a line at any letter. */
export const UNSPACED = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\u3000-\u303f\u30fb-\u30ff\uff01-\uff9f]/u;
const EVERY = new RegExp(UNSPACED.source, "gu");
const LETTER = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]/gu;

/** The words of a text that are parted by spaces, and how many there are in the rest of it. There, two letters make one, more or less. */
export function wordsOf(text: string): { spaced: string[]; unspaced: number } {
  const letters = text.match(LETTER)?.length ?? 0;
  return { spaced: (letters ? text.replace(EVERY, " ") : text).split(/\s+/).filter(Boolean), unspaced: Math.ceil(letters / 2) };
}
