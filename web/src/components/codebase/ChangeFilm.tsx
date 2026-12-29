import { Suspense } from "react";
import type { ChangeWalkthrough, RepoDiffFile } from "../../../../shared/codebase/index.js";
import { Button, Loading } from "../../design-system/kit";
import { lazyChunk } from "../../lib/lazy-chunk";
import { CodeSpans } from "../lesson/CodeSpans";

export interface ChangeFilmProps {
	walkthrough: ChangeWalkthrough;
	changed?: readonly RepoDiffFile[];
	opening?: string;
	/** The step the learner is at. The film opens there when it is not the first. */
	position: number;
	/** The film has come to this step, or the learner picked its chapter. */
	onStep(position: number): void;
	leave(): void;
}

const View = lazyChunk(() => import("./ChangeFilmView"));

/** A change as a narrated film, in place of its code. */
export function ChangeFilm({ leave, ...film }: ChangeFilmProps) {
	return <section className="cb-watch" aria-label="Film of this change">
		<header className="cb-file"><Button size="sm" glyph="left" onClick={leave}>Steps</Button><h2><b><CodeSpans text={film.walkthrough.title} /></b></h2></header>
		<div className="cb-stage"><Suspense fallback={<Loading label="Making the film" />}><View {...film} /></Suspense></div>
	</section>;
}
