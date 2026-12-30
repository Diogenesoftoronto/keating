import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import type { CodebaseQuestion, CodebaseStory, CodebaseTour, LocatedRepo, QuestionBank, StoryChange } from "../../../../shared/codebase/index.js";
import type { CodebaseView } from "../../keating/codebase/address";
import type { AskedFilm } from "../../keating/codebase/films";
import type { CodeTexts, StorySearch } from "../../keating/codebase/library";
import type { HelpLog } from "../../keating/codebase/help";
import type { CodebaseNavigator, CodeLocation } from "../../keating/codebase/navigate";
import type { RoundOptions } from "../../keating/codebase/practice";
import type { CodebaseProgress } from "../../keating/codebase/progress";
import type { CodeRange } from "./code-text";

/** Something to put to the tutor. The lines travel with it, so the answer starts from what the learner is looking at. */
export interface AskRequest {
	/** Sent at once when set; otherwise the lines wait beside an empty question. */
	text?: string;
	lines?: CodeLocation;
}

/** What a practice round is limited to. Empty means the whole repository. */
export type PracticeAbout = Pick<RoundOptions, "module" | "stopId" | "path" | "kinds"> & { only?: readonly string[] };

/** One repository at one commit, and everything the views beside it can do. */
export interface CodebaseDesk {
	repo: LocatedRepo;
	navigator: CodebaseNavigator;
	texts: CodeTexts;
	tour: CodebaseTour;
	/** The stops of the tour that a lesson reads, in the order of the course. None until there is a course. */
	taught: Pick<CodebaseTour, "stops">;
	questions: QuestionBank;
	progress: CodebaseProgress;
	/** Who made this code, why, and where it is going. Absent until its history has been read. */
	story?: CodebaseStory;
	/** The story, read first when that has not been done, or what keeps Keating from reading it. Absent where nothing keeps one. */
	readStory?(): Promise<StorySearch>;
	/** Where the learner is inside the view on screen, in sentences for the tutor. Views fill it in with `useSight`. */
	inside?: { current: readonly string[] };
	/** Time the page opened. Fixed, so what is due does not change under the learner. */
	now: number;
	/** Shows lines in the code pane, keeping whatever is beside it. */
	open(location: { path: string } & Partial<CodeRange>): void;
	openStop(id: string): void;
	openModule(path: string): void;
	show(view: CodebaseView): void;
	/** Starts a practice round limited to what is named. */
	practise(about: PracticeAbout): void;
	ask(request: AskRequest): void;
	/** Opens a turning point of the story. */
	openMoment?(id: string): void;
	/** Opens a film by its id. The films are absent on a page that has no shelf for them. */
	watch?(id: string): void;
	/** Keeps a film the tutor made and puts it on screen, unless a question is waiting for an answer there. Answers which it was. */
	keepFilm?(film: AskedFilm): boolean;
	/** What a film that was asked for is called. */
	filmTitle?(id: string): string | undefined;
	/** A film came to its end. */
	watched?(id: string): void;
	/** Walks through one commit or pull request; absent when there is nowhere to read it from. */
	review?(change: StoryChange): void;
	markRead(stopId: string): void;
	/** `helped` says that a hint, the code or the tutor was in view while the question was open, or its answer not long before. */
	answered(question: CodebaseQuestion, credit: number, helped?: boolean): void;
	/** What was in view while each question waited. Absent where nothing keeps track of it. */
	help?: HelpLog;
}

const Desk = createContext<CodebaseDesk | undefined>(undefined);
export const DeskProvider = Desk.Provider;

export function useDesk(): CodebaseDesk {
	const desk = useContext(Desk);
	if (!desk) throw new Error("useDesk must be used inside a codebase page.");
	return desk;
}

const Files = createContext<CodeTexts | undefined>(undefined);
/** For a page that shows code of a repository without being about it alone. */
export const FilesProvider = Files.Provider;

/** The files that the code on this page was cut from. Undefined where they are not at hand. */
export function useFiles(): CodeTexts | undefined {
	const files = useContext(Files);
	const desk = useContext(Desk);
	return files ?? desk?.texts;
}

/** Tells the tutor where the learner is inside a view, for as long as that view is on screen. */
export function useSight(...says: ReadonlyArray<string | false | undefined>): void {
	const { inside } = useDesk();
	useLayoutEffect(() => {
		if (!inside) return;
		inside.current = says.filter((sentence): sentence is string => Boolean(sentence));
		return () => { inside.current = []; };
	});
}

export type FileText = { status: "loading" } | { status: "ready"; text: string } | { status: "failed"; message: string; retry(): void };

/** The text of a file, at once when it is in memory. */
export function useFileText(texts: CodeTexts | undefined, path: string | undefined): FileText {
	const [attempt, setAttempt] = useState(0);
	const [loaded, setLoaded] = useState<{ path: string; state: FileText }>();
	const held = path ? texts?.peek(path) : undefined;
	useEffect(() => {
		if (!path || !texts || texts.peek(path) !== undefined) return;
		const controller = new AbortController();
		texts.read(path, controller.signal).then(
			(text) => setLoaded({ path, state: { status: "ready", text } }),
			(error: unknown) => {
				if (controller.signal.aborted) return;
				setLoaded({ path, state: { status: "failed", message: error instanceof Error ? error.message : "The file could not be read.", retry: () => { setLoaded(undefined); setAttempt((count) => count + 1); } } });
			},
		);
		return () => controller.abort();
	}, [texts, path, attempt]);
	if (held !== undefined) return { status: "ready", text: held };
	return loaded && loaded.path === path ? loaded.state : { status: "loading" };
}
