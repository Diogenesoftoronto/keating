import { useCallback, useEffect, useRef, useState } from "react";
import { paperPath, type PaperRef } from "../../../../shared/papers/index.js";
import { explainFailure, openPaper, openProgress, type OpenFailure, type OpenPaper, type OpenStage } from "../../keating/papers/library";
import type { PaperProgress } from "../../keating/papers/progress";
import { changeProgress } from "../../keating/papers/store";
import { RecordKeeper, type KeptRecord } from "../../keating/record-keeper";

export type Opening =
	| { status: "opening"; stage: OpenStage }
	| { status: "failed"; failure: OpenFailure }
	| { status: "ready"; paper: OpenPaper; opened: PaperProgress };

/** Scrolling changes the place many times a second; it is written down this long after it settles. */
const SETTLE_MS = 500;

export interface OpenedPaper {
	opening: Opening;
	/** What the learner did here. Present once the paper is open. */
	progress: PaperProgress | undefined;
	/** Whether this device holds all of it. */
	isKept: boolean;
	/** Records something. `later` waits for a pause, for changes that come with every scroll. */
	change(next: (progress: PaperProgress) => PaperProgress, later?: boolean): void;
	/** Tries again, after the learner allowed the address or chose a file. */
	retry(options?: { file?: File; allowed?: boolean }): void;
}

/** Opens a paper and keeps what the learner does with it. */
export function usePaper(ref: PaperRef, allowed: boolean): OpenedPaper {
	const address = paperPath(ref);
	const [opening, setOpening] = useState<Opening>({ status: "opening", stage: { kind: "looking" } });
	const [kept, setKept] = useState<KeptRecord<PaperProgress>>();
	const [attempt, setAttempt] = useState<{ count: number; file?: File; allowed?: boolean }>({ count: 0 });
	const keeper = useRef<RecordKeeper<PaperProgress> | undefined>(undefined);
	const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		let file: OpenPaper | undefined;
		setOpening({ status: "opening", stage: { kind: "looking" } });
		openPaper(ref, { signal, allowed: attempt.allowed ?? allowed, file: attempt.file, onStage: (stage) => { if (!signal.aborted) setOpening({ status: "opening", stage }); } }).then(async (paper) => {
			file = paper;
			const known = await openProgress(paper);
			if (signal.aborted) return paper.pdf.close();
			const opened: RecordKeeper<PaperProgress> = new RecordKeeper(known, (change) => changeProgress(known, change), (now) => { if (keeper.current === opened) setKept(now); });
			keeper.current = opened;
			setKept({ progress: known, isKept: true });
			setOpening({ status: "ready", paper, opened: known });
		}).catch((error: unknown) => { if (!signal.aborted) setOpening({ status: "failed", failure: explainFailure(error, ref) }); });
		return () => { controller.abort(); file?.pdf.close(); };
		// The address names everything a reference holds that decides what is opened.
	}, [address, attempt]);

	const write = useCallback(() => {
		clearTimeout(waiting.current);
		waiting.current = undefined;
		void keeper.current?.keep();
	}, []);
	// A page that is put away may never come back, so what is waiting is written now.
	useEffect(() => {
		const flush = () => { if (waiting.current !== undefined) write(); };
		const hidden = () => { if (document.visibilityState === "hidden") flush(); };
		document.addEventListener("visibilitychange", hidden);
		window.addEventListener("pagehide", flush);
		return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", flush); flush(); };
	}, [write]);

	const change = useCallback((next: (progress: PaperProgress) => PaperProgress, later = false) => {
		if (!keeper.current?.note(next)) return;
		if (later) waiting.current ??= setTimeout(write, SETTLE_MS); else write();
	}, [write]);

	const retry = useCallback((options: { file?: File; allowed?: boolean } = {}) => setAttempt(({ count }) => ({ count: count + 1, ...options })), []);
	return { opening, progress: kept?.progress, isKept: kept?.isKept ?? true, change, retry };
}
