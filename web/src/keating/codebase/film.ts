import { CODE_EXPLAINER_LIMITS, type CodeExplainerSpec } from "@keating/learner-contracts";
import { changeOutline, outlineToSpec, planTiming, tourOutline, type TourOutlineOptions } from "../../../../shared/code-explainer/index.js";
import { clean, trimSentences } from "../../../../shared/code-explainer/script.js";
import { revealHidden } from "../../../../shared/code-explainer/text.js";
import type { Atlas, ChangeWalkthrough, CodebaseIndex, CodebaseTour, IndexDiff, RepoDiffFile, TourStop } from "../../../../shared/codebase/index.js";
import { MOST_SAID, type AskedFilm, type ShelvedFilm } from "./films";
import { codebaseMap } from "./map";

export interface ChangeFilmOptions {
	/** Every path of the repository, to draw what is around the files that changed. */
	paths?: readonly string[];
	/** The map of the repository. The film then opens on it, and `paths` is not needed. */
	atlas?: Atlas;
	/** What happened to whole files, when the change was read from its host. */
	changed?: readonly RepoDiffFile[];
	/** Said after the title. */
	opening?: string;
}

const pathsOf = (files: readonly RepoDiffFile[], status: RepoDiffFile["status"]) => files.filter((file) => file.status === status).map((file) => file.path);

const wholeFiles = (files: readonly RepoDiffFile[]): IndexDiff["files"] => ({
	added: pathsOf(files, "added"), removed: pathsOf(files, "removed"), modified: pathsOf(files, "modified"),
	moved: files.filter((file) => file.status === "renamed").map((file) => ({ from: file.previousPath ?? file.path, to: file.path })),
});

/** The film of a change and how many of its steps are in it, or undefined when no step has lines to show. Its scenes keep the ids of the steps. */
export function filmOfChange(walkthrough: ChangeWalkthrough, { paths, atlas, changed, opening }: ChangeFilmOptions = {}): { spec: CodeExplainerSpec; steps: number } | undefined {
	const made = changeOutline(walkthrough, { paths, atlas, ...(changed ? { files: wholeFiles(changed) } : {}), ...(opening ? { opening } : {}) });
	if (!made) return undefined;
	const spec = outlineToSpec(made.outline, made.files);
	const ids = new Set(walkthrough.steps.map((step) => step.id));
	return { spec, steps: spec.scenes.filter((scene) => ids.has(scene.id)).length };
}

/** A film through stops of the tour, in the order given, or undefined when none of them has lines to show. */
function filmOfStops(tour: Pick<CodebaseTour, "repo" | "stops">, options: TourOutlineOptions): CodeExplainerSpec | undefined {
	const made = tourOutline(tour, options);
	return made ? outlineToSpec(made.outline, made.files) : undefined;
}

/** Characters a narrator says in a second. */
const PACE = 15;

/** A film through places somebody chose, in their own words, with the ids of those whose words were cut and of those that cannot be shown. */
export function filmOfPlaces({ sha, title, opening, places, check }: AskedFilm, index: CodebaseIndex): { spec: CodeExplainerSpec; seconds: number; cut: string[]; lost: string[] } | undefined {
	const { owner, name } = index.repo;
	const stops = places.map(({ code, ...place }): TourStop => {
		const { path, startLine, endLine } = place;
		return { ...place, kind: "spine", module: "", prerequisites: [], excerpt: code, citation: { path, startLine, endLine, sha, excerptHash: "" } };
	});
	const { question, narration: longest, minSeconds, outlineSeconds } = CODE_EXPLAINER_LIMITS;
	const made = tourOutline({ repo: { owner, name, sha }, stops }, {
		stops: stops.map(({ id }) => id), title, atlas: codebaseMap(index).atlas, ...(opening ? { opening } : {}),
		...(check ? { check: { question: trimSentences(check.question, question), ...(check.answer ? { answer: trimSentences(check.answer, longest) } : {}) } } : {}),
		seconds: Math.min(outlineSeconds, Math.max(minSeconds, Math.round(places.reduce((sum, { why }) => sum + why.length, 0) / PACE))),
	});
	if (!made) return undefined;
	const narration = Object.fromEntries(places.map(({ id, why }) => [id, trimSentences(revealHidden(why), MOST_SAID)]));
	const spec = outlineToSpec(made.outline, made.files, { narration });
	const shown = new Set(made.outline.steps.map(({ id }) => id));
	return {
		spec, seconds: planTiming(spec).total, lost: places.flatMap(({ id }) => shown.has(id) ? [] : [id]),
		cut: places.flatMap(({ id, why }) => shown.has(id) && narration[id]!.length < clean(revealHidden(why)).length ? [id] : []),
	};
}

/** Any film of the shelf, ready to play, with how many seconds it runs. Undefined when none of its code can be shown. */
export function filmOf({ from, title }: Pick<ShelvedFilm, "from" | "title">, tour: CodebaseTour, index: CodebaseIndex): { spec: CodeExplainerSpec; seconds: number } | undefined {
	const { atlas } = codebaseMap(index);
	const spec = "asked" in from ? filmOfPlaces(from.asked, index)?.spec
		: "walkthrough" in from ? filmOfChange(from.walkthrough, { atlas, opening: "Here is what changed since you last looked." })?.spec
		: filmOfStops(tour, { stops: from.stops, title: clean(title), atlas });
	return spec && { spec, seconds: planTiming(spec).total };
}
