/** Which reader can tell the past of a repository. */
import type { RepoIdentity } from "../types.js";
import { createGitHubHistoryReader, type GitHubHistoryOptions } from "./github.js";
import type { HistoryReader } from "./history.js";

/**
 * Reads the past of a repository up to its indexed commit, from the forge it is
 * on. Null for a repository whose past nobody can ask for yet: GitHub is the
 * only forge so far that tells a visitor enough in a few requests.
 */
export function createHistoryReader({ kind, owner, name, sha }: Pick<RepoIdentity, "kind" | "owner" | "name" | "sha">, options: GitHubHistoryOptions = {}): HistoryReader | null {
  return kind === "github" && owner !== null ? createGitHubHistoryReader({ owner, repo: name, sha }, options) : null;
}
