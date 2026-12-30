import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RepoRef } from "../../../../shared/codebase/index.js";
import { codePath, progressKey } from "../../keating/codebase/address";
import { createTexts, explainFailure, openCodebase, openProgress, updateCodebase, type OpenFailure, type OpenStage } from "../../keating/codebase/library";
import { afterUpdate, emptyProgress } from "../../keating/codebase/progress";
import { ProgressKeeper, type KeptProgress, type ProgressChange } from "../../keating/codebase/progress-keeper";
import type { SavedCodebase } from "../../keating/codebase/store";

export type Opening =
	| { status: "opening"; stage: OpenStage }
	| { status: "failed"; failure: OpenFailure; retry(): void }
	| { status: "ready"; codebase: SavedCodebase };

/** Opens a repository and keeps the learner's progress with it. */
export function useCodebase(ref: RepoRef) {
	const address = codePath(ref);
	const [opening, setOpening] = useState<Opening>({ status: "opening", stage: { kind: "looking" } });
	const [kept, setKept] = useState<KeptProgress>();
	const keeper = useRef<ProgressKeeper | undefined>(undefined);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		setOpening({ status: "opening", stage: { kind: "looking" } });
		openCodebase(ref, { signal, onStage: (stage) => { if (!signal.aborted) setOpening({ status: "opening", stage }); } }).then(async (codebase) => {
			const key = progressKey(ref, codebase.repo);
			const saved = await openProgress(key);
			if (signal.aborted) return;
			keeper.current = new ProgressKeeper(saved ?? emptyProgress(key, codebase.repo.sha, Date.now()), setKept);
			setOpening({ status: "ready", codebase });
		}).catch((error: unknown) => {
			if (signal.aborted) return;
			setOpening({ status: "failed", failure: explainFailure(error, ref), retry: () => setAttempt((count) => count + 1) });
		});
		return () => controller.abort();
		// The address names everything a reference holds that decides what is opened.
	}, [address, attempt]);

	const change = useCallback((next: ProgressChange) => { void keeper.current?.change(next); }, []);

	const codebase = opening.status === "ready" ? opening.codebase : undefined;
	const [updating, setUpdating] = useState<{ stage: OpenStage; cancel(): void } | { failure: OpenFailure }>();
	const update = useCallback(async () => {
		if (!codebase) return;
		const controller = new AbortController();
		const cancel = () => controller.abort();
		setUpdating({ stage: { kind: "indexing", progress: null }, cancel });
		try {
			const next = await updateCodebase(codebase, { signal: controller.signal, onProgress: (step) => setUpdating({ stage: { kind: "indexing", progress: step }, cancel }) });
			if (next.repo.sha !== codebase.repo.sha) change((current) => afterUpdate(current, next.documents.updates[0]!, Date.now()));
			setOpening({ status: "ready", codebase: next });
			setUpdating(undefined);
			return next;
		} catch (error) {
			setUpdating(controller.signal.aborted ? undefined : { failure: explainFailure(error, ref) });
		}
	}, [codebase, change]);

	const texts = useMemo(() => codebase && createTexts(codebase.repo), [codebase?.repo.sha, codebase?.key]);
	return { opening, codebase, progress: kept?.progress, isKept: kept?.isKept ?? true, texts, change, update, updating };
}
