import type { StoryRole, StoryTrend } from "../../../../../shared/codebase/index.js";

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

export const sentence = {
	day: (time: string) => DAY.format(new Date(time)),
	month: (time: string) => MONTH.format(new Date(time)),
	capital: (text: string) => text.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase()),
};

/** "March – June 2026". The end is where the next stretch begins, so it is not part of this one. */
export function stretch(from: string, to: string): string {
	const start = Date.parse(from);
	return MONTH.formatRange(start, Math.max(start, Date.parse(to) - 1));
}

export const ROLES: Record<StoryRole, string> = {
	started: "started it", maintains: "looks after it", reviews: "reviews changes", writes: "writes code", documents: "writes documentation", reports: "reports problems",
};

export const TRENDS: Record<StoryTrend, string> = { new: "New", busy: "Busy", mending: "Being mended", settling: "Settling", settled: "Settled" };
