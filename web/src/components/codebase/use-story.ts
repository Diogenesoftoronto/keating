import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createHistoryReader, targetOf, type CodebaseStory } from "../../../../shared/codebase/index.js";
import { explainFailure, openStory, type OpenFailure, type StoryOptions } from "../../keating/codebase/library";
import { snapshotId, type SavedCodebase } from "../../keating/codebase/store";

type Reading =
	| { status: "looking" | "reading" | "ready" }
	| { status: "unread"; why?: string }
	| { status: "failed"; failure: OpenFailure };

/**
 * Where reading the history of a repository stands. A story that is there stays
 * while it is read again, and when that fails. `read` starts reading; it is
 * absent meanwhile, and when there is nobody to read it from.
 */
export type History = Reading & { story?: CodebaseStory; read?: () => void };

/**
 * The story of the repository on screen: the one kept with it, or one read from
 * its forge. Reading takes a good part of what a visitor may ask in an hour, so
 * it only begins by itself once a page that is about it has been open (`wanted`).
 */
export function useStoryOf(codebase: SavedCodebase, wanted: boolean): History {
	const { repo } = codebase;
	const at = snapshotId(repo);
	const [found, setFound] = useState<{ at: string; state: Reading; story?: CodebaseStory }>();
	const [isWanted, setWanted] = useState(wanted);
	if (wanted && !isWanted) setWanted(true);
	const job = useRef<AbortController>(undefined);
	const { state, story } = found?.at === at ? found : { state: { status: "looking" } satisfies Reading, story: undefined };
	const isRunning = state.status === "looking" || state.status === "reading";

	const open = useCallback((read: StoryOptions["read"]) => {
		job.current?.abort();
		const { signal } = job.current = new AbortController();
		const settle = (state: Reading, story?: CodebaseStory) => {
			if (!signal.aborted) setFound((before) => ({ at, state, story: story ?? (before?.at === at ? before.story : undefined) }));
		};
		openStory(codebase, { signal, read, onReading: () => settle({ status: "reading" }) }).then(
			({ story, why }) => settle(story ? { status: "ready" } : { status: "unread", why }, story),
			(error: unknown) => settle({ status: "failed", failure: explainFailure(error, targetOf(repo)!) }),
		);
		// The commit names everything about the copy that decides what its story is.
	}, [at]);
	useEffect(() => () => job.current?.abort(), [at]);
	useEffect(() => { if (!story && state.status !== "reading") open(isWanted ? "spare" : undefined); }, [open, isWanted]);

	const canRead = useMemo(() => createHistoryReader(repo) !== null, [at]);
	return { ...state, story, ...(canRead && !isRunning ? { read: () => open("now") } : {}) };
}
