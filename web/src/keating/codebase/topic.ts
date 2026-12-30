import { repositoryTopic } from "../../../../shared/codebase/progress.js";
import type { RepoIdentity } from "../../../../shared/codebase/index.js";
import { repositoryKey } from "./address";

export { repositoryTopic, type NamedRepo } from "../../../../shared/codebase/progress.js";

/** The one deck that keeps the cards of a repository. */
export const deckOf = (repo: RepoIdentity) => ({ topic: repositoryTopic(repo), slug: `codebase-${repositoryKey(repo).replace(/[^a-z0-9]+/g, "-")}`, title: `Names in ${repo.name}` });
