import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RepoRef } from "../../../../shared/codebase/index.js";
import { codePath, progressKey } from "../../keating/codebase/address";
import { createTexts, explainFailure, openCodebase, openProgress, updateCodebase, type OpenFailure, type OpenStage } from "../../keating/codebase/library";
import { emptyProgress, type CodebaseProgress } from "../../keating/codebase/progress";
import { changeProgress, type SavedCodebase } from "../../keating/codebase/store";

export type Opening =
	| { status: "opening"; stage: OpenStage }
	| { status: "failed"; failure: OpenFailure; retry(): void }
	| { status: "ready"; codebase: SavedCodebase };

/** What a learner has done, as this tab shows it, and a way to change it that leaves in place what another tab wrote. */
export function useKeptProgress(saved?: CodebaseProgress) {
	const [progress, setProgress] = useState(saved);
	const latest = useRef(progress);
	latest.current = progress;
	const show = useCallback((next: CodebaseProgress) => { latest.current = next; setProgress(next); }, []);
	const change = useCallback((next: (progress: CodebaseProgress) => CodebaseProgress) => {
		const before = latest.current;
		if (!before) return;
		const changed = next(before);
		if (changed === before) return;
		show(changed);
		changeProgress(before.key, (stored = before) => next(stored)).then((stored) => { if (latest.current === changed) show(stored); }, () => { /* It is remembered for this visit. */ });
	}, [show]);
	return { progress, latest, show, change };
}

/** Opens a repository and keeps the learner's progress with it. */
export function useCodebase(ref: RepoRef) {
	const address = codePath(ref);
	const [opening, setOpening] = useState<Opening>({ status: "opening", stage: { kind: "looking" } });
	const { progress, latest, show, change } = useKeptProgress();
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		setOpening({ status: "opening", stage: { kind: "looking" } });
		openCodebase(ref, { signal, onStage: (stage) => { if (!signal.aborted) setOpening({ status: "opening", stage }); } }).then(async (codebase) => {
			const key = progressKey(ref, codebase.repo);
			const saved = await openProgress(key);
			if (signal.aborted) return;
			show(saved ?? emptyProgress(key, codebase.repo.sha, Date.now()));
			setOpening({ status: "ready", codebase });
		}).catch((error: unknown) => {
			if (signal.aborted) return;
			setOpening({ status: "failed", failure: explainFailure(error, ref), retry: () => setAttempt((count) => count + 1) });
		});
		return () => controller.abort();
		// The address names everything a reference holds that decides what is opened.
	}, [address, attempt]);

	const codebase = opening.status === "ready" ? opening.codebase : undefined;
	const [updating, setUpdating] = useState<{ stage: OpenStage; cancel(): void } | { failure: OpenFailure }>();
	const update = useCallback(async () => {
		if (!codebase) return;
		const controller = new AbortController();
		const cancel = () => controller.abort();
		setUpdating({ stage: { kind: "indexing", progress: null }, cancel });
		try {
			const next = await updateCodebase(codebase, latest.current, { signal: controller.signal, onProgress: (step) => setUpdating({ stage: { kind: "indexing", progress: step }, cancel }) });
			if (next.progress) show(next.progress);
			setOpening({ status: "ready", codebase: next.codebase });
			setUpdating(undefined);
			return next.codebase;
		} catch (error) {
			setUpdating(controller.signal.aborted ? undefined : { failure: explainFailure(error, ref) });
		}
	}, [codebase]);

	const texts = useMemo(() => codebase && createTexts(codebase.repo), [codebase?.repo.sha, codebase?.key]);
	return { opening, codebase, progress, texts, change, update, updating };
}
