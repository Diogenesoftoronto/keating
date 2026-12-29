import type { StoryPulse } from "./story-types.js";

/** Counting time in the steps of a repository's record: weeks from Monday or calendar months, in UTC. */

type Clock = Pick<StoryPulse, "step" | "start">;

const DAY = 86_400_000;
/** A longer record is counted in months. */
const MOST_WEEKS = 80;

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The steps that fit a record from its oldest to its newest commit, both ISO-8601. */
export function storyClock(from: string, to: string): Clock {
  const first = new Date(from);
  const midnight = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
  const monday = midnight - ((first.getUTCDay() + 6) % 7) * DAY;
  return Date.parse(to) - monday < MOST_WEEKS * 7 * DAY
    ? { step: "week", start: day(monday) }
    : { step: "month", start: day(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1)) };
}

/** The step a moment falls in, counted from 0; negative before the record begins. */
export function stepAt({ step, start }: Clock, time: string | number): number {
  const at = new Date(time);
  const origin = new Date(start);
  return step === "week"
    ? Math.floor((at.getTime() - origin.getTime()) / (7 * DAY))
    : (at.getUTCFullYear() - origin.getUTCFullYear()) * 12 + at.getUTCMonth() - origin.getUTCMonth();
}

/** When a step begins, in milliseconds. */
export function stepStart({ step, start }: Clock, position: number): number {
  const origin = new Date(start);
  return step === "week" ? origin.getTime() + position * 7 * DAY : Date.UTC(origin.getUTCFullYear(), origin.getUTCMonth() + position, 1);
}
