import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createHistoryReader } from "../../../../shared/codebase/index.js";
import type { StorySearch } from "../../keating/codebase/library";
import { snapshotId, type SavedCodebase } from "../../keating/codebase/store";
import { createStoryReading, type Reading } from "../../keating/codebase/story-reading";

/** Where reading the history stands. `read` starts reading; it is absent meanwhile, and when there is nobody to read it from. */
export type History = Reading & { read?: () => void };

/**
 * The story of the repository on screen: the one kept with it, or one read from
 * its forge. Reading takes a good part of what a visitor may ask in an hour, so
 * it only begins by itself once a page that is about it has been open (`wanted`),
 * or when something that cannot do without it calls `ask`.
 */
export function useStoryOf(codebase: SavedCodebase, wanted: boolean): History & { ask(): Promise<StorySearch> } {
	// The commit names everything about the copy that decides what its story is.
	const at = snapshotId(codebase.repo);
	const reading = useMemo(() => createStoryReading(codebase), [at]);
	const state = useSyncExternalStore(reading.subscribe, reading.current, reading.current);
	const [isWanted, setWanted] = useState(wanted);
	if (wanted && !isWanted) setWanted(true);
	useEffect(() => () => reading.stop(), [reading]);
	useEffect(() => reading.look(isWanted), [reading, isWanted]);
	const canRead = useMemo(() => createHistoryReader(codebase.repo) !== null, [at]);
	const isRunning = state.status === "looking" || state.status === "reading";
	return { ...state, ask: reading.ask, ...(canRead && !isRunning ? { read: reading.read } : {}) };
}
