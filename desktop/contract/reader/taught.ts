/** What a repository teaches, as every page about it needs it: its course and its questions with the story in them, and where a learner stands. */
import { asShown, targetOf, stopsTaught, type CodebaseCourse, type CodebaseStory, type CodebaseTour, type QuestionBank, type QuestionQuote, type RepoRef } from "../../../shared/codebase/index.js";
import type { CourseTarget } from "../../../web/src/components/codebase/course/study.js";
import { ago } from "../../../web/src/components/codebase/labels.js";
import { unitsShown } from "../../../web/src/keating/codebase/course-progress.js";
import { bankWithStory, courseWithStory } from "../../../web/src/keating/codebase/course-story.js";
import { practiceBank } from "../../../web/src/keating/codebase/practice.js";
import { dueQuestions, type CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { code, codeAt, link, plain, web, written, type Block } from "./blocks.js";
import { failureOf, Trouble, type Study } from "./desk.js";

export interface Taught { course: CodebaseCourse; bank: QuestionBank; story: CodebaseStory | undefined }

/** So long a page waits to hear whether a story is kept: one can add units and questions. Reading one takes longer, and nobody waits for that. */
const LOOKING_MS = 3_000;
const made = new WeakMap<Study["codebase"], { story: CodebaseStory | undefined; taught: Promise<Taught> }>();
/** The courses that are there already, for what cannot wait. */
const ready = new WeakMap<Study["codebase"], Taught>();
const banks = new WeakMap<Study["codebase"], { story: CodebaseStory | undefined; bank: QuestionBank }>();

/** Every question there is, with those that the story adds. */
export function bankOf({ codebase, story: keeper }: Study): QuestionBank {
	const { story } = keeper.current();
	const before = banks.get(codebase);
	if (before && before.story === story) return before.bank;
	const { documents: { questions, index } } = codebase;
	const bank = bankWithStory(questions, index, story);
	banks.set(codebase, { story, bank });
	return bank;
}

/** The course and the questions. A copy that came without a course gets it the first time somebody asks. */
export async function taughtBy(study: Study): Promise<Taught> {
	for (let waited = 0; study.story.current().status === "looking" && waited < LOOKING_MS; waited += 25) await new Promise((settle) => { setTimeout(settle, 25); });
	const { story } = study.story.current();
	const { codebase, texts, ref } = study;
	const before = made.get(codebase);
	if (before && before.story === story) return before.taught;
	const taught = (async () => {
		const bank = bankOf(study);
		const course = await study.course().catch((error: unknown) => {
			const { message } = failureOf(error, (ref ?? targetOf(codebase.repo)) as RepoRef | null);
			throw new Trouble({ title: "The course could not be made", message, retry: true });
		});
		const guide = story?.takingPart.guide ?? undefined;
		const text = guide === undefined ? undefined : await texts.read(guide, AbortSignal.timeout(LOOKING_MS)).catch(() => undefined);
		return { course: courseWithStory(course, codebase.documents.index, story, bank, text), bank, story };
	})();
	made.set(codebase, { story, taught });
	taught.then((one) => ready.set(codebase, one), () => made.delete(codebase));
	return taught;
}

/** What practice may ask now: everything but what a checkpoint keeps for itself. */
export async function asked(study: Study, progress: CodebaseProgress | undefined): Promise<QuestionBank> {
	const taught = await taughtBy(study).catch(() => undefined);
	return practiceBank(taught?.bank ?? bankOf(study), taught?.course, progress);
}

/** The same at once, and the places that the course reads, as far as there is a course by now. */
export function askedNow(study: Study, progress: CodebaseProgress | undefined): { questions: QuestionBank; taught?: Pick<CodebaseTour, "stops"> } {
	const taught = ready.get(study.codebase);
	return { questions: practiceBank(taught?.bank ?? bankOf(study), taught?.course, progress), ...(taught ? { taught: { stops: stopsTaught(taught.course, study.codebase.documents.tour) } } : {}) };
}

/** What stands behind the names of the views: the answers that are due again, and the units shown. Nobody waits here for a course that is still to be made. */
export async function standing(study: Study, progress: CodebaseProgress | undefined, now: number): Promise<{ due: number; shown: number; units: number }> {
	const taught = study.codebase.documents.course || made.has(study.codebase) ? await taughtBy(study).catch(() => undefined) : undefined;
	const bank = practiceBank(taught?.bank ?? bankOf(study), taught?.course, progress);
	return { due: progress ? dueQuestions(bank, progress, now).length : 0, shown: taught ? unitsShown(progress?.course, taught.course.units.map(({ id }) => id)) : 0, units: taught?.course.units.length ?? 0 };
}

/* Addresses in the course. An id can hold any sign. */

export const courseAt = ({ unit, lesson, step, check }: CourseTarget): string => {
	const parts = check !== undefined ? ["check", check] : lesson !== undefined ? ["lesson", lesson, ...(step === undefined ? [] : [step])] : unit !== undefined ? ["unit", unit] : [];
	return `course:${parts.map(encodeURIComponent).join("/")}`;
};
/** What stands behind `course:` or `stop:`, as the web app reads it from an address. `result` asks for the last sitting of a checkpoint. */
export function targetIn(at: string): CourseTarget & { stop?: string; result?: boolean } {
	const [kind, first, second] = at.split("/").map((part) => { try { return decodeURIComponent(part); } catch { return ""; } });
	switch (kind) {
		case "unit": return { unit: first! };
		case "lesson": return { lesson: first!, ...(second === undefined ? {} : { step: second }) };
		case "check": return { check: first!, ...(second === "result" ? { result: true } : {}) };
		case "stop": return { stop: first! };
		default: return {};
	}
}

/* Words that both the course and practice say */

/** A sentence about code. A span that names a file or a symbol leads there, as in the web app. */
export function prose({ navigator }: Study, text: string, from?: { path: string; startLine: number } | null): string {
	return text.split(/(`[^`]+`)/).map((part) => {
		if (!part.startsWith("`") || part.length < 3) return plain(part);
		const inner = part.slice(1, -1);
		const name = inner.replace(/\(.*\)$/, "");
		const target = navigator.file(name) ? { path: name } : from ? navigator.definition(from.path, name, from.startLine) : undefined;
		return target ? link(code(inner), codeAt(target)) : code(inner);
	}).join("");
}

/** Words that somebody wrote about this code, and where they stand. */
export function wrote(quote: QuestionQuote & { by?: string }, now: number): Block {
	const go = web(quote.url);
	return { t: "quote", md: written(asShown(quote)), title: quote.title, ...(go ? { go } : {}), ...(quote.by ? { by: quote.by } : {}), ...(quote.date ? { date: ago(quote.date, now) } : {}) };
}

export interface Lines { path: string; startLine: number; endLine: number }
export const linesOf = ({ path, startLine, endLine }: Lines): Lines => ({ path, startLine, endLine });
/** The lines that settle something, each a way there. */
export const sources = (citations: readonly Lines[]): Block[] => citations.length ? [{ t: "links", rows: citations.map((lines) => ({ md: code(`${lines.path}:${lines.startLine}${lines.endLine === lines.startLine ? "" : `-${lines.endLine}`}`), go: codeAt(lines) })) }] : [];
