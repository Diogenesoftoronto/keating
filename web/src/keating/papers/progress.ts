import type { PaperQuestion, PaperQuestionKind, PaperSection } from "../../../../shared/papers/index.js";
import type { CardSrsState } from "../flashcard-types";
import type { PassageQuote } from "../passage-quote";
import { applyReview, initialSrsState } from "../srs";

/**
 * What one learner has done with one paper. Where they have been, what they
 * said in their own words and what they answered are kept apart: having a page
 * on screen is no evidence that it was understood.
 */
export interface PaperProgress {
	/** The key the paper was first opened under. */
	key: string;
	/** Every key it is known by, so that it keeps one record however it is reached. */
	keys: string[];
	title: string;
	/** How many sections there are to read, without references. 0 until it has been opened. */
	sections: number;
	startedAt: number;
	studiedAt: number;
	/** Where reading stopped. */
	place?: Place;
	/** Sections whose end came on screen, with when. */
	read: Record<string, number>;
	marks: Record<string, Mark>;
	passages: SavedPassage[];
	notes: string;
	intent: "learn" | "use";
	/** The learner asked for no questions between sections. */
	quiet?: true;
	/** The question the tutor asked last, and the section it was about. */
	open?: { question: string; section: string };
	/** What they expected before reading. `seen` once they compared it with what the paper found. */
	expected?: Written & { seen?: true };
	/** The paper said back in their own words. */
	retold?: Written;
	answers: Record<string, PaperAnswer>;
	/** Questions the tutor wrote for this paper, each settled by a passage that is really in it. */
	made: PaperQuestion[];
}

export interface Place { section: string; page: number; block: number }
export interface Written { text: string; at: number }

export interface SavedPassage {
	quote: PassageQuote;
	/** `sectionId` of the section it is in. */
	section: string;
	kind: "lost" | "highlight" | "explained";
	/** What the learner said it means. */
	answer?: string;
}

export interface PaperAnswer {
	kind: PaperQuestionKind;
	attempts: number;
	/** From 0 to 1, of the latest answer. */
	credit: number;
	/** The paper or the tutor was in view while they answered it. */
	helped?: true;
	answeredAt: number;
	srs: CardSrsState;
}

/** What was said or done about a section, with the sign the contents list shows. Scrolling gives none of them. */
export const MARKS = {
	unstarted: ["○", "not started"], lost: ["?", "lost"], explained: ["◧", "in your words"],
	checked: ["■", "checked"], told: ["", "told by Keating"], skipped: ["–", "skipped"],
} as const;
export type Mark = keyof typeof MARKS;

/** A section keeps its name in the record even when a later version of Keating divides the paper differently. */
export function sectionId({ page, title }: Pick<PaperSection, "page" | "title">): string {
	return `${page}-${title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60)}`;
}

export function emptyProgress(key: string, keys: readonly string[], title: string, now: number): PaperProgress {
	return { key, keys: [...new Set([key, ...keys])], title, sections: 0, startedAt: now, studiedAt: now, read: {}, marks: {}, passages: [], notes: "", intent: "learn", answers: {}, made: [] };
}

/** One record out of two of the same paper, for example one begun from a file and one from its address. The later one decides, and of each question the later answer. */
export function mergeProgress(one: PaperProgress, other: PaperProgress): PaperProgress {
	const [late, early] = one.studiedAt >= other.studiedAt ? [one, other] : [other, one];
	const later = Object.entries(early.answers).filter(([id, { answeredAt }]) => answeredAt > (late.answers[id]?.answeredAt ?? 0));
	const same = (a: SavedPassage) => (b: SavedPassage) => a.kind === b.kind && a.quote.exact === b.quote.exact && a.answer === b.answer;
	return {
		...early, ...late, keys: [...new Set([...late.keys, ...early.keys])], startedAt: Math.min(late.startedAt, early.startedAt),
		read: { ...early.read, ...late.read }, marks: { ...early.marks, ...late.marks }, answers: { ...late.answers, ...Object.fromEntries(later) },
		passages: [...early.passages.filter((passage) => !late.passages.some(same(passage))), ...late.passages],
		notes: late.notes.includes(early.notes) ? late.notes : [early.notes, late.notes].filter(Boolean).join("\n\n"),
		made: [...late.made, ...early.made.filter((question) => !late.made.some((kept) => kept.id === question.id))],
	};
}

export function withPlace(progress: PaperProgress, place: Place, now: number): PaperProgress {
	const { place: before } = progress;
	return before && before.section === place.section && before.page === place.page && before.block === place.block ? progress : { ...progress, place, studiedAt: now };
}

export function withRead(progress: PaperProgress, section: string, now: number): PaperProgress {
	return progress.read[section] ? progress : { ...progress, read: { ...progress.read, [section]: now }, studiedAt: now };
}

export function withMark(progress: PaperProgress, section: string, mark: Mark): PaperProgress {
	return progress.marks[section] === mark ? progress : { ...progress, marks: { ...progress.marks, [section]: mark } };
}

/** Saves a passage, and with it what it says about its section. */
export function withPassage(progress: PaperProgress, passage: SavedPassage, now: number): PaperProgress {
	const next = { ...progress, passages: [...progress.passages, passage], studiedAt: now };
	return passage.kind === "highlight" ? next : withMark(next, passage.section, passage.kind);
}

/** Records an answer and says when to ask again. A question answered with the paper in view comes back sooner. */
export function withAnswer(progress: PaperProgress, question: PaperQuestion, credit: number, helped: boolean, now: number): PaperProgress {
	const before = progress.answers[question.id];
	return {
		...progress, studiedAt: now,
		answers: { ...progress.answers, [question.id]: {
			kind: question.kind, attempts: (before?.attempts ?? 0) + 1, credit, ...(helped ? { helped: true as const } : {}), answeredAt: now,
			srs: applyReview(before?.srs ?? initialSrsState(now), credit < 1 ? 0 : helped ? 1 : 2, now).next,
		} },
	};
}

const fromMemory = (answer: PaperAnswer) => answer.credit >= 1 && !answer.helped;

/** A guess made before reading is made once. Everything else is worth asking again. */
export function dueQuestions(questions: readonly PaperQuestion[], progress: Pick<PaperProgress, "answers">, now: number): PaperQuestion[] {
	return questions.filter((question) => question.kind !== "predict" && (progress.answers[question.id]?.srs.dueAt ?? Infinity) <= now)
		.sort((a, b) => progress.answers[a.id]!.srs.dueAt - progress.answers[b.id]!.srs.dueAt);
}

export interface PaperSummary {
	sections: number;
	read: number;
	/** Passages and sections they put in their own words. */
	explained: number;
	answered: number;
	/** Right on the latest try, without the paper or the tutor in view. */
	right: number;
	helped: number;
	due: number;
	/** The guess made before reading, kept out of the other counts. */
	predicted: boolean;
}

/** The counts a card or a page shows. `questions` decides what can still be due; without them, every answer counts. */
export function summarise(progress: PaperProgress | undefined, now: number, questions?: readonly PaperQuestion[]): PaperSummary {
	const known = questions && new Set(questions.map((question) => question.id));
	const answers = Object.entries(progress?.answers ?? {}).filter(([id, answer]) => answer.kind !== "predict" && (!known || known.has(id))).map(([, answer]) => answer);
	return {
		sections: progress?.sections ?? 0, read: Math.min(Object.keys(progress?.read ?? {}).length, progress?.sections || Infinity),
		explained: progress?.passages.filter((passage) => passage.kind === "explained").length ?? 0,
		answered: answers.length, right: answers.filter(fromMemory).length, helped: answers.filter((answer) => answer.helped).length, due: answers.filter((answer) => answer.srs.dueAt <= now).length,
		predicted: progress?.expected !== undefined || Object.values(progress?.answers ?? {}).some((answer) => answer.kind === "predict"),
	};
}
