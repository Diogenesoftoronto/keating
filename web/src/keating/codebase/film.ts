import type { CodeExplainerSpec } from "@keating/learner-contracts";
import { changeOutline, outlineToSpec } from "../../../../shared/code-explainer/index.js";
import type { Atlas, ChangeWalkthrough, IndexDiff, RepoDiffFile } from "../../../../shared/codebase/index.js";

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
