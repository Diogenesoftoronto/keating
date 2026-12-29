import { createContext, useContext, useEffect, useMemo, useState, type RefObject } from "react";
import type { CodeActivity, CodebaseCourse, CourseUnit } from "../../../../../shared/codebase/index.js";
import type { EvidenceKind } from "../../../../../shared/evidence";
import { promptOf } from "../../../keating/codebase/course-answers";
import type { CoursePlace } from "../../../keating/codebase/course-place";
import { evidenceNow, NO_HELP, withActivity, type ActivityRecord, type CourseRecord, type CourseStanding } from "../../../keating/codebase/course-progress";
import { recordAnswer } from "../../../keating/codebase/course-records";
import { useDesk } from "../desk";

/** Where to go in the course: a unit, a lesson at one of its steps, a unit's checkpoint, or the overview without any. */
export interface CourseTarget {
	unit?: string;
	lesson?: string;
	step?: string;
	check?: string;
}

/** The course of the repository on the desk, and how far this learner has got with it. */
export interface CourseStudy {
	course: CodebaseCourse;
	record: CourseRecord;
	standing: CourseStanding;
	place: CoursePlace;
	/** The time, moving on while the page stays open, so that what has rested long enough opens by itself. */
	now: number;
	/** What the learner last arrived at, so that only moving on takes the keyboard along, and not opening the page. */
	arrived: RefObject<string | undefined>;
	go(to: CourseTarget, replace?: boolean): void;
	change(next: (record: CourseRecord) => CourseRecord): void;
}

const Study = createContext<CourseStudy | undefined>(undefined);
export const StudyProvider = Study.Provider;

export function useStudy(): CourseStudy {
	const study = useContext(Study);
	if (!study) throw new Error("useStudy must be used inside the course of a codebase.");
	return study;
}

const MINUTE = 60_000;

export function useClock(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const tick = () => setNow(Date.now());
		const timer = setInterval(tick, MINUTE);
		// A sleeping laptop wakes up hours later without having ticked.
		document.addEventListener("visibilitychange", tick);
		return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
	}, []);
	return now;
}

export interface Outcome {
	/** From 0 to 1. Left out for what was only read or watched. */
	credit?: number;
	/** What the learner answered, for their record. Left out when there was nothing to answer. */
	words?: string;
	/** Set by an activity that knows better than the general rule what its answer shows. */
	kind?: EvidenceKind;
	/** Who worked out the credit. */
	by?: "auto" | "model" | "learner";
}

export interface Work {
	/** The latest time this was done, if ever. */
	before: ActivityRecord | undefined;
	/** Writes the outcome down and says what it counts as. */
	settle(outcome: Outcome): EvidenceKind;
	hint(): void;
	/** It is done once more, right after its answer was on the screen. */
	again(): void;
}

/** One step of a lesson: what helped with it, what its answer counts as, and where that is written down. */
export function useWork(unit: CourseUnit, activity: CodeActivity): Work {
	const { repo, help } = useDesk();
	const { record, change } = useStudy();
	const before = record.activities[activity.id];
	useEffect(() => { help?.ask(activity.id); }, [help, activity.id]);
	return useMemo(() => ({
		before,
		hint: () => help?.hint(activity.id),
		again: () => help?.reveal(activity.id),
		settle({ credit, words, kind, by = "auto" }) {
			const now = Date.now();
			const evidence = kind ?? evidenceNow(unit, before, help?.since(activity.id) ?? NO_HELP, now);
			change((current) => withActivity(current, activity.id, evidence, credit, now));
			help?.settle(activity.id);
			if (words !== undefined) void recordAnswer(repo, {
				question: promptOf(activity), answer: words, helped: evidence === "assisted", ...(by === "learner" ? {} : { credit, by }),
			}).catch(() => { /* Progress here is kept separately, so nothing is lost. */ });
			return evidence;
		},
	}), [before, help, activity, unit, change, repo]);
}
