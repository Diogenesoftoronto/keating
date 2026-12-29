import { Suspense } from "react";
import type { CodeExplainerSpec } from "@keating/learner-contracts";
import type { ExplainerChapter, ExplainerTiming } from "../../../../shared/code-explainer/index.js";
import { Loading } from "../../design-system/kit";
import { lazyChunk } from "../../lib/lazy-chunk";
import "./code-explainer.css";

/** What is on screen, so the page around the film can open the same lines. */
export interface FilmChapter extends Pick<ExplainerChapter, "id" | "title" | "path" | "startLine" | "endLine" | "revision"> {
	index: number;
}

export interface CodeExplainerPlayerProps {
	/** Has to have passed `validateCodeExplainerSpec`. */
	spec: CodeExplainerSpec;
	/** Address of the recorded narration. It plays only together with the timing measured from it. */
	audio?: string;
	/** When every scene and word happens. Left out, or planned for another script, the film is paced by its words. */
	timing?: ExplainerTiming;
	/** Id of the chapter to open at, for someone coming back to the film. It opens at the beginning without one. */
	startAt?: string;
	/** Called when the film starts, and again whenever another chapter comes on screen: while it plays, after a jump, or when the learner picks one. */
	onChapter?(chapter: FilmChapter): void;
	className?: string;
}

/** The compiler and its animation library arrive with the first film, so a page can offer one without loading them. */
const Film = lazyChunk(() => import("./FilmView"));
const Stored = lazyChunk(() => import("./StoredFilm"));
const waiting = <div className="cx cx-waiting"><Loading label="Preparing the film" /></div>;

/** A narrated walkthrough of code that plays, scrubs and shows its captions in any page. */
export function CodeExplainerPlayer(props: CodeExplainerPlayerProps) {
	return <Suspense fallback={waiting}><Film {...props} /></Suspense>;
}

/** The same for a film kept as JSON, in a conversation or the library. It is checked first, and says so when it cannot be played. */
export function StoredCodeExplainer({ source }: { source: string }) {
	return <Suspense fallback={waiting}><Stored source={source} /></Suspense>;
}
