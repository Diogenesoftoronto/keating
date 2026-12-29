/** What every reader of a repository's past has in common, whichever forge or tool it reads. */
import type { HistoryCommit, RepositoryHistory } from "../story-types.js";

/** What a source still answers before it makes a visitor wait. */
export interface Allowance {
  /** Questions left, of how many. */
  left: number;
  most: number;
  /** When all of them are there again, in milliseconds since 1970. */
  resetAt: number;
}

/**
 * Reads how one repository came to be. Every reader answers with the same
 * record, as far as its source can tell, and says in `gaps` what it could not
 * read. Failures reject with a `RepoSourceError`; an aborted `signal` rejects
 * with the signal's own reason.
 */
export interface HistoryReader {
  /** What it reads, for messages: "GitHub". */
  name: string;
  /** How many of the questions that its source counts one `read` takes at most; 0 for a source that does not count them. */
  cost: number;
  /** What is left of them. Asking this is free. Null when the source does not say. */
  allowance(signal?: AbortSignal): Promise<Allowance | null>;
  /** Everything it can afford to read in one go. */
  read(signal?: AbortSignal): Promise<RepositoryHistory>;
  /** The latest commits that changed one file or folder, newest first, each with that path in its `files`. */
  readPath?(path: string, signal?: AbortSignal): Promise<HistoryCommit[]>;
}

/** Note on every commit which merge brought it into the main line. `parents` holds the parents of each commit, the main line's first. */
export function markMerges(commits: readonly HistoryCommit[], parents: ReadonlyMap<string, readonly string[]>): void {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const main: string[] = [];
  const isMain = new Set<string>();
  for (let sha: string | undefined = commits[0]?.sha; sha !== undefined && bySha.has(sha) && !isMain.has(sha); sha = parents.get(sha)?.[0]) { main.push(sha); isMain.add(sha); }
  // From the oldest merge on, so that what an earlier one brought in is already spoken for.
  for (const merge of main.reverse()) {
    const [, ...sides] = parents.get(merge) ?? [];
    for (const stack = [...sides]; stack.length;) {
      const sha = stack.pop()!;
      const commit = bySha.get(sha);
      if (!commit || isMain.has(sha) || commit.mergedIn !== undefined) continue;
      commit.mergedIn = merge;
      stack.push(...parents.get(sha) ?? []);
    }
  }
}
