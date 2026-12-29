import type { RepoIdentity } from "../../../../shared/codebase/index.js";

/** A repository's name, with its forge where the caller has it. */
export type NamedRepo = Pick<RepoIdentity, "owner" | "name"> & Partial<Pick<RepoIdentity, "kind">>;

/**
 * What a repository's questions are recorded under in the learner's history. One
 * on Radicle has no owner, which must not make it look like a folder of their own.
 */
export function repositoryTopic({ kind, owner, name }: NamedRepo): string {
	return `${owner ?? (kind === "radicle" ? kind : "local")}/${name}`;
}
