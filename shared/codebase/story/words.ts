/** Numbers, shares and spans of time in the words a reader can check against a chart. */
import { plainText } from "../plain.js";

export const DAY = 86_400_000;
/** From the first day of a week to its middle, which says which month most of it is in. */
export const MIDWEEK = 3 * DAY;
/** Whether work can have been done then. Some histories are older than git, and any other date is a clock gone wrong. */
export const isPlausible = (time: number) => time > Date.UTC(1980, 0, 1) && time < Date.UTC(2100, 0, 1);

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const inWords = (count: number) => NUMBERS[count] ?? count.toLocaleString("en-GB");
export const counted = (count: number, one: string, many = `${one}s`) => `${inWords(count)} ${count === 1 ? one : many}`;

const TENTHS = ["", "one in ten", "two in ten", "three in ten", "four in ten", "half", "six in ten", "seven in ten", "eight in ten", "nine in ten", "nearly all"];
/** A share in words that can be checked against a chart. */
export const shareInWords = (share: number) => share >= 0.96 ? "nearly all" : share < 0.075 ? "a few" : TENTHS[Math.max(1, Math.min(10, Math.round(share * 10)))]!;

export const upper = (text: string) => text ? text[0]!.toUpperCase() + text.slice(1) : text;

/** The last names of a path, as many as fit. */
export function endOfPath(path: string, most: number): string {
  const names = plainText(path).split("/");
  let end = names.pop()!;
  while (names.length && names.at(-1)!.length + 1 + end.length <= most) end = `${names.pop()}/${end}`;
  // Never from the middle of a character.
  return end.slice(-most).replace(/^[\udc00-\udfff]/, "");
}

/** Longer than this, a path no longer reads as part of a sentence. */
const LONGEST_PATH = 80;
/** A path as code in a sentence. */
export function tick(path: string): string {
  if (path === ".") return "the top level";
  const end = endOfPath(path, LONGEST_PATH);
  return `\`${end.length < plainText(path).length ? "…/" : ""}${end.replaceAll("`", "'")}\``;
}

/** A length of time: "three weeks", "two years and four months". Whole units only when `isRound`. */
export function span(length: number, isRound = false): string {
  const days = Math.max(1, Math.round(length / DAY));
  if (days < 14) return counted(days, "day");
  if (days < 75) return counted(Math.round(days / 7), "week");
  if (days < 700) return counted(Math.round(days / 30.4), "month");
  const years = days / 365.25;
  return isRound || Math.abs(years - Math.round(years)) < 0.17 ? counted(Math.round(years), "year") : `${counted(Math.floor(years), "year")} and ${counted(Math.max(1, Math.min(11, Math.round((years % 1) * 12))), "month")}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "October 2026", in UTC and the same wherever it is worked out. */
export const monthOf = (time: number) => `${MONTHS[new Date(time).getUTCMonth()]} ${new Date(time).getUTCFullYear()}`;
/** "5 October 2026". */
export const dayOf = (time: number) => `${new Date(time).getUTCDate()} ${monthOf(time)}`;
/** How often: "once", "twice", "five times". */
export const times = (count: number) => count === 1 ? "once" : count === 2 ? "twice" : `${inWords(count)} times`;
