import { passMark, type CheckedActivity, type CodebaseCourse, type CourseLesson, type CourseUnit } from "../../../../../shared/codebase/index.js";
import { isRecalled, lessonsToRevisit, resultOf, type CourseRecord, type CourseStanding, type Sitting, type UnitStanding } from "../../../keating/codebase/course-progress";
import { ago, plural } from "../labels";
import type { CourseTarget } from "./study";
import { capital, inWords, scoreWords, whenOpens } from "./words";

/** What the web app and the desktop app both say about a checkpoint and at the end of a lesson. */

/** The rules of the course, for someone who starts it. */
export const HOW_IT_DECIDES = [
	"Reading and watching are for you. They are never counted as knowing.",
	"A unit is shown when you answer most of its checkpoint without help. Its questions are new to you, and some are about code the lessons did not open.",
	"Twelve hours later or more, the unit is asked again. That is how you find out what stayed.",
	"You may open the code, the map or Keating while a question waits. The answer then counts as answered with help.",
	"If you know a part already, take its checkpoint first and skip its lessons.",
] as const;

/** How the last try went, without a word on what the learner "is". */
function lastTime(standing: UnitStanding): string | undefined {
	const { latest } = standing;
	if (!latest) return undefined;
	const score = scoreWords(latest.credits);
	return latest.helped ? `Last time you looked something up on the way, so your ${score} counted as practice.` : `Last time you had ${score}, and it takes ${resultOf(latest).needed}.`;
}

export interface PanelWords {
	title: string;
	text: string;
	/** Absent while there is nothing to begin. */
	label?: string;
	/** Lessons worth another look first. */
	revisit: CourseLesson[];
	/** Said beside the button to someone who has not been through the lessons. */
	aside?: string;
}

/** What the checkpoint of a unit asks, what it would show, and when it may be taken. */
export function panelWords(standing: UnitStanding, record: CourseRecord, now: number): PanelWords {
	const { unit, lessons, open, latest, shownAt, recalledAt, misses, next } = standing;
	const { set, from } = next;
	const asked = set.activities.length;
	const again = record.sittings[unit.id]?.some((sitting) => set.activities.some((one) => Object.hasOwn(sitting.credits, one.id)));
	const isReady = from <= now;
	const rules = "Opening or searching the code, or asking Keating in between, turns it into practice.";
	const opens = `The next one opens ${whenOpens(from, now)}, so that it asks what you know and not what you just saw.`;
	const [title, text, label] = open
		? ["You have begun the checkpoint", `${capital(plural(unit.checkpoint.find((one) => one.id === open.set)!.activities.filter((one) => Object.hasOwn(open.credits, one.id)).length, "answer"))} given, and your place is kept.`, "Go on with it"]
		: recalledAt !== undefined ? ["Shown, and still known later", `You showed this unit ${ago(shownAt!, now)} and again from memory ${ago(recalledAt, now)}.`]
		: shownAt !== undefined && !isRecalled(unit) ? ["Shown", `You planned a change without help ${ago(shownAt, now)}.`]
		: shownAt !== undefined ? isReady
			? ["Is it still there?", `You showed this unit ${ago(shownAt, now)}. ${capital(plural(asked, "question"))} ${again ? "ask" : "you have not seen ask"} what stayed. ${rules}`, "Answer from memory"]
			: ["Shown", `You showed this unit ${ago(shownAt, now)}. It is asked again ${whenOpens(from, now)}, to see what stays. Until then there is nothing to do here.`]
		: misses ? ["Not shown yet", `${lastTime(standing)} ${isReady ? again ? "You have rested from these questions, so they can be asked again." : "The next one asks different questions." : opens}`, isReady ? "Try again" : undefined]
		: ["The checkpoint", `${capital(inWords(asked))} questions you have not seen, some about code the lessons do not open. ${capital(inWords(passMark(asked)))} right, without help, shows this unit. ${rules}`, "Begin"];
	return {
		title: title!, text: text!, ...(label ? { label } : {}), revisit: misses && latest && !open ? lessonsToRevisit(unit, latest) : [],
		...(label && !open && !misses && shownAt === undefined && lessons.some((lesson) => !lesson.isDone) ? { aside: "Know this part already? Take it now and skip the lessons." } : {}),
	};
}

/** Said above the questions of a checkpoint from the moment something was looked up. */
export const LOOKED_UP = "You looked something up, so this one is practice now. Finish it to see what to work on. The next one counts again.";

export interface ResultWords {
	title: string;
	text: string;
	passed: boolean;
	/** The questions that were asked and are still there. */
	asked: CheckedActivity[];
	/** What an update took away since. */
	gone?: string;
	revisit: CourseLesson[];
}

/** How a sitting went. */
export function resultWords(state: UnitStanding, sitting: Sitting, now: number): ResultWords {
	const { unit, next } = state;
	const { needed, passed } = resultOf(sitting);
	const score = scoreWords(sitting.credits);
	// An update can have given the set other questions since. What was never asked was not missed either.
	const asked = unit.checkpoint.find((one) => one.id === sitting.set)?.activities.filter((one) => Object.hasOwn(sitting.credits, one.id)) ?? [];
	const gone = Object.keys(sitting.credits).length - asked.length;
	const opens = next.from <= now ? "The next one asks different questions." : `The next one opens ${whenOpens(next.from, now)}, so that it asks what you know and not what you just saw.`;
	const [title, text] = sitting.helped ? [`Practice: ${score}`, `You looked something up on the way, so this shows nothing yet. It does tell you what to work on. ${opens}`]
		: !passed ? [`${score}, and it takes ${needed}`, `This unit is not shown yet, and nothing is lost: every question below comes with the lines that settle it. ${opens}`]
		: sitting.purpose === "recall" ? [`Still there: ${score}`, `You answered this from memory, after showing it ${ago(state.shownAt!, sitting.endedAt!)}.`]
		: isRecalled(unit) ? [`Shown: ${score}`, `You answered these without help, and you had not seen them before. More questions about this unit come ${next.from > now ? whenOpens(next.from, now) : "later"}, to see what stays.`]
		: [`Shown: ${score}`, "You worked out what a change needs, without help, in code nobody walked you through."];
	return {
		title: title!, text: text!, passed, asked, revisit: passed ? [] : lessonsToRevisit(unit, sitting),
		...(gone > 0 ? { gone: `This code has changed since, and ${plural(gone, "question")} went with it.` } : {}),
	};
}

/** What a finished lesson says about its steps. */
export function endWords(record: CourseRecord, lesson: CourseLesson): string {
	const missed = lesson.activities.filter((activity) => (record.activities[activity.id]?.credit ?? 1) < 1).length;
	return missed ? `${missed === 1 ? "One step" : `${missed} steps`} did not come out right. Doing ${missed === 1 ? "it" : "them"} again is worth more than reading on.` : "A lesson is practice, so none of this is held against you or for you. The checkpoint decides.";
}

/** What to do after a lesson: the next one with something left, then the checkpoint, then the next unit. */
export function afterLesson(course: CodebaseCourse, standing: Pick<CourseStanding, "units">, unit: CourseUnit, lesson: CourseLesson): { label: string; why: string; at: CourseTarget } {
	const { lessons, shownAt } = standing.units.find((one) => one.unit === unit)!;
	const at = lessons.findIndex((one) => one.lesson === lesson);
	const left = [...lessons.slice(at + 1), ...lessons.slice(0, at)].find((one) => !one.isDone);
	if (left) return { label: "Next lesson", why: left.lesson.title, at: { lesson: left.lesson.id } };
	if (shownAt === undefined) return { label: "Go to the checkpoint", why: "You have been through every lesson of this unit. The checkpoint asks what you can do without them.", at: { check: unit.id } };
	const following = course.units[course.units.indexOf(unit) + 1];
	return following ? { label: "Next unit", why: following.title, at: { unit: following.id } } : { label: "Back to the course", why: "That was the last lesson of the course.", at: {} };
}
