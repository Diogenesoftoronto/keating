import { createContext, useContext } from "react";
import type { PaperQuestion } from "../../../../shared/papers/index.js";
import type { HelpLog } from "../../keating/codebase/help";
import type { OpenPaper } from "../../keating/papers/library";
import type { PaperProgress } from "../../keating/papers/progress";
import type { PassageQuote } from "../../keating/passage-quote";

export const PAPER_VIEWS = ["about", "read", "check"] as const;
export type PaperView = typeof PAPER_VIEWS[number];

/** A place in the paper, with the words to mark there. */
export interface PaperTarget { page: number; block?: number; quote?: string }

/** Something to put to the tutor. */
export interface PaperRequest {
	/** Sent at once; without it the quote waits beside an empty question. */
	text?: string;
	quote?: PassageQuote;
	/** The section whose explanation the tutor is asked to check. */
	check?: string;
}

/** Questions the learner is answering now, one after the other. */
export interface PaperRound {
	title: string;
	questions: PaperQuestion[];
	position: number;
	/** What each answer was worth. */
	credits: Record<string, number>;
	/** Where they go when it is over. */
	back: string;
}

/** One open paper, and everything the views of it can do. */
export interface PaperDesk {
	paper: OpenPaper;
	progress: PaperProgress;
	/** Everything there is to ask, the tutor's own questions included. */
	questions: readonly PaperQuestion[];
	/** Time the page opened. Fixed, so what is due does not change under the learner. */
	now: number;
	/** Whether there is a tutor to talk to. Undefined until that is known. */
	tutor: boolean | undefined;
	change(next: (progress: PaperProgress) => PaperProgress, later?: boolean): void;
	/** Shows a place in the text. `trail` offers the way back to where they were. */
	goTo(target: PaperTarget, trail?: boolean): void;
	openSection(index: number): void;
	show(view: PaperView): void;
	ask(request: PaperRequest): void;
	practise(title: string, questions: readonly PaperQuestion[], back: string): void;
	/** What was in view while each question waited. */
	help: HelpLog;
	/** When the paper opened, or a section was last read to its end. */
	pace: { since: number };
}

const Desk = createContext<PaperDesk | undefined>(undefined);
export const PaperDeskProvider = Desk.Provider;

export function usePaperDesk(): PaperDesk {
	const desk = useContext(Desk);
	if (!desk) throw new Error("usePaperDesk must be used inside a paper.");
	return desk;
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
