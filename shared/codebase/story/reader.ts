/** Which reader can tell the past of a repository. */
import type { LocatedRepo } from "../forge.js";
import { createGitHubHistoryReader, type GitHubHistoryOptions } from "./github.js";
import type { HistoryReader } from "./history.js";
import { createRadicleHistoryReader } from "./radicle.js";
import { createTangledHistoryReader } from "./tangled.js";

/**
 * Reads the past of a repository up to its indexed commit, from the forge it is
 * on. `host` is a Radicle seed to ask first. Of a folder, those forges that can
 * list only the commits that changed it do so. Null for a repository that is on
 * no forge, whose past nobody can be asked for. With `onlyTalk` a forge is asked
 * for what people said and not for what the commits changed, which whoever has
 * the commits knows already; see `withTalk`.
 */
export function createHistoryReader({ kind, owner, name, id, host, sha, subpath = "", onlyTalk = false }: Pick<LocatedRepo, "kind" | "owner" | "name" | "id" | "host" | "sha"> & Partial<Pick<LocatedRepo, "subpath">> & { onlyTalk?: boolean }, { token, ...options }: GitHubHistoryOptions = {}): HistoryReader | null {
  if (kind === "github" && owner !== null) return createGitHubHistoryReader({ owner, repo: name, sha, subpath, onlyTalk }, { ...options, ...(token ? { token } : {}) });
  // The token is GitHub's and goes nowhere else.
  if (kind === "tangled" && id !== undefined) return createTangledHistoryReader({ id, name: owner === null ? name : `${owner}/${name}`, sha, subpath, onlyTalk }, options);
  if (kind === "radicle" && id !== undefined) return createRadicleHistoryReader({ id, sha, onlyTalk, ...(host ? { host } : {}) }, options);
  return null;
}
