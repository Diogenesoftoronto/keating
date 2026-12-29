/** What a text is about: the words in it that say something, and how far two texts share them. */
const tokens = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);

/** How much of one text is already in another, from 0 to 1. */
export function overlap(part: string, whole: string): number {
  const [small, large] = [tokens(part), tokens(whole)];
  return small.size ? [...small].filter((word) => large.has(word)).length / small.size : 1;
}

const COMMON = /^(?:that|this|with|from|into|when|where|which|what|have|been|were|will|would|could|should|their|there|they|them|then|than|only|also|some|more|most|other|after|before|because|instead|rather|make|makes|made|using|used|does|each|every|over|under|about|same|such|like|just|still|your|fix|fixe[sd]|add|adds|added|adding|support|allow|allows)$/;
/** One word for all its forms: "encodings", "encoder" and "encoded"; "validation" and "validates". */
const stem = (word: string) => word.replace(/ies$/, "y").replace(/(?<=[^s])s$/, "").replace(/(?<=\w{3})(?:ing|ed|er|or|e)$/, "").replace(/(?<=\w{3})(?:ation|at|ion|ment)$/, "");
/** The words of a text that say what it is about. */
export const topics = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []).filter((word) => (word.length > 3 || /\d/.test(word)) && !COMMON.test(word)).map(stem));

/** How many words that say something two texts share. */
export function shared(one: string, other: string): number {
  const known = topics(other);
  return [...topics(one)].filter((word) => known.has(word)).length;
}

/** How far two titles speak of the same thing, from 0 to 1. */
export function likeness(one: string, other: string): number {
  const least = Math.min(topics(one).size, topics(other).size);
  return least ? Math.min(1, shared(one, other) / least) : 0;
}
