import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RepoRef } from "../../../../shared/codebase/index.js";
import { codePath, repositoryKey } from "../../keating/codebase/address";
import { createTexts, explainFailure, keepProgress, openCodebase, openProgress, updateCodebase, type OpenFailure, type OpenStage } from "../../keating/codebase/library";
import { emptyProgress, type CodebaseProgress } from "../../keating/codebase/progress";
import type { SavedCodebase } from "../../keating/codebase/store";

export type Opening =
	| { status: "opening"; stage: OpenStage }
	| { status: "failed"; failure: OpenFailure; retry(): void }
	| { status: "ready"; codebase: SavedCodebase };

/** Opens a repository and keeps the learner's progress with it. */
export function useCodebase(ref: RepoRef) {
	const address = codePath(ref);
	const [opening, setOpening] = useState<Opening>({ status: "opening", stage: { kind: "looking" } });
	const [progress, setProgress] = useState<CodebaseProgress>();
	const [attempt, setAttempt] = useState(0);
	const latest = useRef(progress);
	latest.current = progress;

	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		setOpening({ status: "opening", stage: { kind: "looking" } });
		const key = repositoryKey({ owner: ref.owner, name: ref.repo, subpath: ref.subpath });
		Promise.all([openCodebase(ref, { signal, onStage: (stage) => { if (!signal.aborted) setOpening({ status: "opening", stage }); } }), openProgress(key)]).then(([codebase, saved]) => {
			if (signal.aborted) return;
			setProgress(saved ?? emptyProgress(key, codebase.repo.sha, Date.now()));
			setOpening({ status: "ready", codebase });
		}, (error: unknown) => {
			if (signal.aborted) return;
			setOpening({ status: "failed", failure: explainFailure(error, ref), retry: () => setAttempt((count) => count + 1) });
		});
		return () => controller.abort();
		// The address names everything a reference holds that decides what is opened.
	}, [address, attempt]);

	const change = useCallback((next: (progress: CodebaseProgress) => CodebaseProgress) => {
		if (!latest.current) return;
		const changed = next(latest.current);
		if (changed === latest.current) return;
		latest.current = changed;
		setProgress(changed);
		void keepProgress(changed);
	}, []);

	const codebase = opening.status === "ready" ? opening.codebase : undefined;
	const [updating, setUpdating] = useState<{ stage: OpenStage; cancel(): void } | { failure: OpenFailure }>();
	const update = useCallback(async () => {
		if (!codebase) return;
		const controller = new AbortController();
		const cancel = () => controller.abort();
		setUpdating({ stage: { kind: "indexing", progress: null }, cancel });
		try {
			const next = await updateCodebase(codebase, latest.current, { signal: controller.signal, onProgress: (step) => setUpdating({ stage: { kind: "indexing", progress: step }, cancel }) });
			if (next.progress) { latest.current = next.progress; setProgress(next.progress); }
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
