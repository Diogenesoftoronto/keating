import { sayWho, type IndexedPaper, type PaperQuestion, type PaperQuestionKind } from "../../../../shared/papers/index.js";
import { dueQuestions, type PaperProgress } from "./progress";

/** What each kind of question is called, and what it asks of the learner. */
export const QUESTION_KINDS: Record<PaperQuestionKind, { name: string; does: string }> = {
	predict: { name: "A guess before reading", does: "Say what you expect, then see what the paper found" },
	passage: { name: "Settled by a passage", does: "Each has its answer in one place of the paper" },
	argument: { name: "The argument in order", does: "Put the steps of the reasoning where they belong" },
	claims: { name: "Claims and evidence", does: "Match what the paper says with what it rests on" },
	limits: { name: "Findings and limitations", does: "Tell what was shown from what was not" },
	place: { name: "Which section said it", does: "Tell which sentence is from which part" },
	order: { name: "How it unfolds", does: "Put the openings of its sections in order" },
	figure: { name: "What the figures show", does: "Match each figure with what it shows" },
};
/** The order they make sense in: single points first, the whole paper last. */
const ORDER: readonly PaperQuestionKind[] = ["passage", "place", "figure", "claims", "limits", "argument", "order"];
export const ROUND_SIZE = 6;

/** Who a question comes from, said with every question. `card` is what the index says about the paper, when the questions are from there. */
export function originOf(question: PaperQuestion, made: readonly PaperQuestion[], card: Pick<IndexedPaper, "writer" | "readers"> | undefined): string {
	if (made.some((one) => one.id === question.id)) return "Written by Keating while you talked. Its passage was checked against the paper.";
	return card ? `${sayWho(card, "question")} A script checked that the passages it quotes are really there.` : "Made from how the paper is built, not from what it means.";
}

/** The next round: what is due again first, then what was never asked. */
export function composeRound(questions: readonly PaperQuestion[], progress: Pick<PaperProgress, "answers">, now: number, size = ROUND_SIZE): PaperQuestion[] {
	const asked = questions.filter((question) => question.kind !== "predict");
	const due = dueQuestions(asked, progress, now);
	const fresh = asked.filter((question) => !progress.answers[question.id]).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.section ?? 0) - (b.section ?? 0));
	return [...due, ...fresh].slice(0, size);
}

export interface KindRow { kind: PaperQuestionKind; all: PaperQuestion[]; answered: number; right: number; due: number }

/** How it stands with each kind of question there is for this paper. */
export function byKind(questions: readonly PaperQuestion[], progress: Pick<PaperProgress, "answers">, now: number): KindRow[] {
	return ORDER.map((kind) => {
		const all = questions.filter((question) => question.kind === kind);
		const answers = all.flatMap((question) => progress.answers[question.id] ?? []);
		return { kind, all, answered: answers.length, right: answers.filter((answer) => answer.credit >= 1 && !answer.helped).length, due: dueQuestions(all, progress, now).length };
	}).filter((row) => row.all.length > 0);
}
