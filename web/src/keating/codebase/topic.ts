import type { RepoIdentity } from "../../../../shared/codebase/index.js";

/** A repository's name and its forge. What a tour or a question bank calls its repository is not enough: it leaves the forge out. */
export type NamedRepo = Pick<RepoIdentity, "kind" | "owner" | "name">;

/**
 * What a repository's questions are recorded under in the learner's history. One
 * on Radicle has no owner, which must not make it look like a folder of their own.
 */
export function repositoryTopic({ kind, owner, name }: NamedRepo): string {
	return `${owner ?? (kind === "radicle" ? kind : "local")}/${name}`;
}
