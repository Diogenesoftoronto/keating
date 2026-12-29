import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CodebaseCourse, RepoRef } from "../../../../../shared/codebase/index.js";
import type { CodebaseSearch } from "../../../keating/codebase/address";
import { LESSON_END, placeIn } from "../../../keating/codebase/course-place";
import { courseStanding, emptyCourse, withFinish, withPlace, type CourseRecord } from "../../../keating/codebase/course-progress";
import { explainFailure, makeCourse } from "../../../keating/codebase/library";
import type { CodebaseProgress } from "../../../keating/codebase/progress";
import { snapshotId, type SavedCodebase } from "../../../keating/codebase/store";
import { useClock, type CourseStudy, type CourseTarget } from "./study";

export type CourseState =
	| { status: "ready"; course: CodebaseCourse }
	| { status: "making" }
	| { status: "failed"; message: string; retry(): void };

/** The course of an open repository. A copy that came without one gets it the first time it is wanted. */
export function useCourse(codebase: SavedCodebase, link: RepoRef, wanted: boolean): CourseState {
	const held = codebase.documents.course;
	const at = snapshotId(codebase.repo);
	const [made, setMade] = useState<{ at: string; state: CourseState }>();
	const [isWanted, setWanted] = useState(wanted);
	if (wanted && !isWanted) setWanted(true);
	const isMissing = isWanted && !held && made?.at !== at;
	useEffect(() => {
		if (!isMissing) return;
		const controller = new AbortController();
		const settle = (state: CourseState) => { if (!controller.signal.aborted) setMade({ at, state }); };
		makeCourse(codebase, { signal: controller.signal }).then(
			(course) => settle({ status: "ready", course }),
			(error: unknown) => settle({ status: "failed", message: explainFailure(error, link).message, retry: () => setMade(undefined) }),
		);
		return () => controller.abort();
		// The commit decides which course it is; everything else about the copy may change while it is being made.
	}, [isMissing, at]);
	if (held) return { status: "ready", course: held };
	return made?.at === at ? made.state : { status: "making" };
}

export interface StudySource {
	course: CodebaseCourse | undefined;
	progress: CodebaseProgress;
	change(next: (progress: CodebaseProgress) => CodebaseProgress): void;
	search: CodebaseSearch;
	/** Whether the course is the view on screen. */
	isOpen: boolean;
	go(search: CodebaseSearch, replace?: boolean): void;
}

/** The part of an address that says where in the course one is. */
export function courseAddress({ unit, lesson, step, check }: CourseTarget): CodebaseSearch {
	return { view: "course", ...(unit ? { unit } : {}), ...(lesson ? { lesson } : {}), ...(step ? { step } : {}), ...(check ? { check } : {}) };
}

/** Where the learner is in the course, what they have shown, and how to move on. Undefined until there is a course. */
export function useCourseStudy({ course, progress, change, search, isOpen, go }: StudySource): CourseStudy | undefined {
	const now = useClock();
	const [blank] = useState(() => emptyCourse(Date.now()));
	const record = progress.course ?? blank;
	const latest = useRef(record);
	latest.current = record;
	const arrived = useRef<string | undefined>(undefined);
	const { unit, lesson, step, check, stop } = search;
	const place = useMemo(() => course && placeIn(course, { unit, lesson, step, check, stop }, record), [course, unit, lesson, step, check, stop, record]);
	const standing = useMemo(() => course && courseStanding(course, record, now), [course, record, now]);

	const open = useCallback((to: CourseTarget, replace = false) => {
		const found = course && to.lesson && !to.step ? placeIn(course, { lesson: to.lesson }, latest.current) : undefined;
		// The step is written out: without it, answering one would lead straight on to the next.
		go(courseAddress(found?.at === "lesson" ? { ...to, step: found.step?.id ?? LESSON_END } : to), replace);
	}, [course, go]);
	const changeRecord = useCallback((next: (record: CourseRecord) => CourseRecord) => change((current) => {
		const before = current.course ?? emptyCourse(Date.now());
		const after = next(before);
		if (after === before || !course) return current;
		const at = Date.now();
		return { ...current, studiedAt: at, course: withFinish(after, course, at) };
	}), [change, course]);

	const here = place?.at === "lesson" ? { lesson: place.lesson.id, step: place.step?.id ?? LESSON_END } : undefined;
	useEffect(() => { if (isOpen && here && search.step !== here.step) open(here, true); }, [isOpen, here?.lesson, here?.step, search.step, open]);
	useEffect(() => { if (isOpen && here && here.step !== LESSON_END) changeRecord((current) => withPlace(current, here.lesson, here.step)); }, [isOpen, here?.lesson, here?.step, changeRecord]);

	return useMemo(() => course && standing && place && { course, record, standing, place, now, arrived, go: open, change: changeRecord }, [course, record, standing, place, now, open, changeRecord]);
}
