import { useCallback, useEffect, useRef, useState } from "react";
import type { CodebaseStory } from "../../../../shared/codebase/index.js";
import { explainFailure, openStory, type OpenFailure } from "../../keating/codebase/library";
import type { SavedCodebase } from "../../keating/codebase/store";

/** Where reading the history of a repository stands. `read` starts it, or does it again; absent when there is nothing to read it from. */
export type History = { read?: () => void } & (
	| { status: "looking" | "reading" }
	| { status: "unread"; why?: string }
	| { status: "failed"; failure: OpenFailure }
	| { status: "ready"; story: CodebaseStory }
);

/** The story of the repository on screen: the one kept with it, or one read when somebody asks. */
export function useStoryOf(codebase: SavedCodebase): History {
	const [state, setState] = useState<Exclude<History, { read: never }>>({ status: "looking" });
	const reading = useRef<AbortController>(undefined);
	const { key, repo: { sha, owner, name } } = codebase;
	const start = useCallback((fresh: boolean) => {
		reading.current?.abort();
		const controller = reading.current = new AbortController();
		const { signal } = controller;
		const settle = (next: typeof state) => { if (!signal.aborted) setState(next); };
		openStory(codebase, { signal, fresh, onReading: () => settle({ status: "reading" }) }).then(
			(story) => settle(story ? { status: "ready", story } : { status: "unread" }),
			(error: unknown) => settle({ status: "failed", failure: explainFailure(error, { owner: owner ?? "", repo: name }) }),
		);
		// The key and the commit name everything about it that decides what its story is.
	}, [key, sha]);
	useEffect(() => {
		setState({ status: "looking" });
		start(false);
		return () => reading.current?.abort();
	}, [start]);
	return state;
}
