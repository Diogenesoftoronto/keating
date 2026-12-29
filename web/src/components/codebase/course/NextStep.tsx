import { passMark } from "../../../../../shared/codebase/index.js";
import { isBegun } from "../../../keating/codebase/course-progress";
import { useDesk } from "../desk";
import { ago, plural } from "../labels";
import { useStudy } from "./study";
import { capital, inWords, stepKind, whenOpens } from "./words";

export interface NextWords {
	/** Why this comes now. */
	eyebrow: string;
	title: string;
	text: string;
	label?: string;
	run?(): void;
}

/** What the learner would do best to do now, in words, with the way there. */
export function useNext(): NextWords {
	const { show } = useDesk();
	const { course, standing: { next, units, recalled }, record, now, go } = useStudy();
	if (next.kind === "finished") return {
		eyebrow: "Finished", title: "You have shown the whole course",
		text: `Every unit without help, ${recalled === units.length ? "all" : plural(recalled, "unit")} of it again from memory, and a change you planned yourself. Practice brings questions back when they are due, and Changes keeps you up to date.`,
		label: "Practise", run: () => show("practice"),
	};
	if (next.kind === "wait") return {
		eyebrow: "Nothing to do just now", title: `The next questions come ${whenOpens(next.from, now)}`,
		text: next.purpose === "recall" ? `They ask what stayed of “${next.unit.title}”. Asked now, they would only show that you had just seen it.` : `They are about “${next.unit.title}”. A rest makes them worth asking again.`,
	};
	const unit = units.find((one) => one.unit === next.unit)!;
	if (next.kind === "check") {
		const open = () => go({ check: next.unit.id });
		if (next.isOpen) return { eyebrow: "You left in the middle of this", title: `The checkpoint of “${next.unit.title}”`, text: "Your answers are kept. Go on where you stopped.", label: "Go on with it", run: open };
		const asked = unit.next.set.activities.length;
		return next.purpose === "recall"
			? { eyebrow: "Is it still there?", title: next.unit.title, text: `You showed this ${ago(unit.shownAt!, now)}. ${capital(plural(asked, "question"))} from memory, before anything new covers it.`, label: "Answer from memory", run: open }
			: { eyebrow: "Time to show it", title: `The checkpoint of “${next.unit.title}”`, text: `${capital(inWords(asked))} questions you have not seen. ${capital(inWords(passMark(asked)))} right, without help, shows the unit.`, label: "To the checkpoint", run: open };
	}
	const { lesson, step } = next;
	const position = lesson.activities.findIndex((activity) => activity.id === step);
	const isOpened = lesson.activities.some((activity) => record.activities[activity.id]);
	const isFirst = !isBegun(record);
	return {
		eyebrow: isFirst ? "Start here" : isOpened ? "Go on where you were" : `Next, in “${next.unit.title}”`, title: lesson.title,
		text: isOpened ? `Step ${position + 1} of ${lesson.activities.length}: ${stepKind(lesson.activities[position]!).toLowerCase()}` : `${lesson.aim} ${capital(plural(lesson.minutes, "minute"))}.`,
		label: isFirst ? `Start with unit ${course.units.indexOf(next.unit) + 1}` : isOpened ? "Go on" : "Open the lesson", run: () => go({ lesson: lesson.id, step }),
	};
}
