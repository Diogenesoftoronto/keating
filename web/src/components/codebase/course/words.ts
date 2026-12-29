import type { CheckpointSet, CodeActivity, CourseUnit, QuestionKind } from "../../../../../shared/codebase/index.js";
import { isRecalled, type UnitStanding } from "../../../keating/codebase/course-progress";
import { withoutCodeSpans } from "../../lesson/CodeSpans";
import { plural } from "../labels";

const QUESTIONS: Record<QuestionKind, string> = {
	locate: "Where is it?", structure: "What is what?", trace: "Where does it go?", read: "Read it", "bug-hunt": "Find the bug", why: "Why is it there?",
};

/** What a step has the learner do, in a few words. */
export function stepKind(activity: CodeActivity): string {
	switch (activity.kind) {
		case "read": return "Read";
		case "question": return QUESTIONS[activity.question.kind];
		case "trace": return "Follow the calls";
		case "arrange": return "Put it back together";
		case "wire": return "Wire it up";
		case "impact": return activity.id.startsWith("covers") ? "What do the tests cover?" : "What would this touch?";
		case "try": return "Try it";
		case "explain": return "Say it back";
		case "cards": return "Keep the names";
		case "change": return "A real change";
		case "account": return "What happened";
	}
}

/** What a step is about, for a list of them. Undefined when its kind says all there is without giving something away. */
export function stepSubject(activity: CodeActivity): string | undefined {
	switch (activity.kind) {
		case "read": case "account": return activity.title;
		case "arrange": case "impact": case "try": return `\`${withoutCodeSpans(activity.symbol)}\``;
		case "trace": return `From \`${activity.steps[0]!.symbol}\``;
		case "cards": return activity.title;
		default: return undefined;
	}
}

/** "today at 21:40", "tomorrow at 09:05" or "on Friday at 09:05". */
export function whenOpens(at: number, now: number): string {
	const day = (time: number) => new Date(time).setHours(0, 0, 0, 0);
	const days = Math.round((day(at) - day(now)) / 86_400_000);
	const time = new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	return `${days <= 0 ? "today" : days === 1 ? "tomorrow" : `on ${new Date(at).toLocaleDateString(undefined, { weekday: "long" })}`} at ${time}`;
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const inWords = (count: number): string => NUMBERS[count] ?? String(count);
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Where a unit stands, in a few words. It says what was observed and nothing about what the learner "knows". */
export function unitWords({ unit, open, shownAt, recalledAt, lessons, next, misses }: UnitStanding, now: number): string {
	if (open) return "Checkpoint begun";
	if (recalledAt !== undefined) return "Shown, and still known later";
	if (shownAt !== undefined) return !isRecalled(unit) ? "Shown" : next.from <= now ? "Shown. Ready to be asked again" : `Shown. Asked again ${whenOpens(next.from, now)}`;
	const done = lessons.filter((lesson) => lesson.isDone).length;
	if (misses) return next.from <= now ? "Not shown yet. Another try is open" : `Not shown yet. Next try ${whenOpens(next.from, now)}`;
	return lessons.some((lesson) => lesson.done > 0) ? `Not shown yet. ${done} of ${lessons.length} lessons done` : "Not shown yet";
}

/** Nothing of the unit has been done, seen or tried. */
export const isUntouched = ({ open, shownAt, misses, lessons }: UnitStanding): boolean => !open && shownAt === undefined && !misses && lessons.every((lesson) => !lesson.done);

export const minutesOf = (...units: readonly CourseUnit[]): number => units.flatMap((unit) => unit.lessons).reduce((sum, lesson) => sum + lesson.minutes, 0);

/** "about 2 hours" for a whole course, "25 minutes" for a unit. */
export function duration(minutes: number): string {
	if (minutes < 60) return plural(minutes, "minute");
	const halves = Math.round(minutes / 30) / 2;
	return halves === 1 ? "about an hour" : `about ${halves % 1 ? `${Math.floor(halves)} and a half` : halves} hours`;
}

/** "5 of 6 right", with half credit told as it is. */
export function scoreWords(credits: Readonly<Record<string, number>>, set?: CheckpointSet): string {
	const all = set ? set.activities.map((activity) => credits[activity.id] ?? 0) : Object.values(credits);
	const right = all.filter((credit) => credit >= 1).length;
	const partly = all.filter((credit) => credit > 0 && credit < 1).length;
	return `${right} of ${all.length} right${partly ? `, ${partly} partly` : ""}`;
}
