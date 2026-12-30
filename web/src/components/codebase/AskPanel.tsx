import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { IconButton, Loading } from "../../design-system/kit";
import type { CodebaseView } from "../../keating/codebase/address";
import type { ReviewedChange } from "../../keating/codebase/indexer";
import type { CodeLocation } from "../../keating/codebase/navigate";
import type { TutorSight } from "../../keating/codebase/tutor";
import type { AskRequest } from "./desk";

// The conversation brings the whole chat with it, so it loads when someone first asks.
const CodeTutor = lazy(() => import("./CodeTutor"));

export interface AskPanelProps {
	open: boolean;
	close(): void;
	/** Covers the lower part of a small screen instead of taking a column. */
	sheet: boolean;
	request?: AskRequest;
	/** Goes up with every request, so asking the same thing twice asks twice. */
	count: number;
	view: CodebaseView;
	sight: Omit<TutorSight, "view">;
	looking?: CodeLocation;
	change?: ReviewedChange;
	/** The saved chat to open first, and what is told when the learner turns to another. */
	chat?: string;
	onChat(id: string | undefined): void;
}

/** The tutor, beside whatever is on screen. */
export function AskPanel({ open, close, sheet, ...conversation }: AskPanelProps) {
	const [started, setStarted] = useState(open);
	const [head, setHead] = useState<HTMLElement | null>(null);
	const panel = useRef<HTMLElement>(null);
	const before = useRef<HTMLElement | null>(null);
	useEffect(() => {
		if (!open) return;
		if (!started) return setStarted(true);
		before.current = document.activeElement as HTMLElement | null;
		// The panel and not its text field, so that a phone does not bring up its keyboard before anybody wants to type.
		if (!panel.current!.contains(before.current)) panel.current!.focus({ preventScroll: true });
	}, [open, started]);
	if (!started) return null;
	const leave = () => { close(); before.current?.focus?.(); };
	return <aside ref={panel} tabIndex={-1} className="cb-ask" data-sheet={sheet || undefined} hidden={!open} aria-label="Ask Keating" onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented && !(event.target as HTMLElement).closest("[role=menu],dialog")) leave(); }}>
		<header><b>Ask Keating</b><span ref={setHead} /><IconButton size="sm" label="Close" glyph="x" onClick={leave} /></header>
		<Suspense fallback={<Loading label="Opening the conversation" />}><CodeTutor {...conversation} head={head} /></Suspense>
	</aside>;
}
