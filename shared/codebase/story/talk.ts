/** One past from two places: the commits from a clone, and what people said about them from the forge that the clone is of. */
import type { RepositoryHistory } from "../story-types.js";

/** What a clone's own reading says of itself when nobody asked its forge. */
export const NO_TALK = "It was read from a folder, which keeps the commits and not what people said in issues and pull requests.";

/**
 * Put what `forge` heard into the past of a clone. The commits stay as git has
 * them, which is more than any forge hands over; they only learn which account
 * made them. `home` says whose numbers the ones in their messages are.
 */
export function withTalk(clone: RepositoryHistory, forge: RepositoryHistory, home: NonNullable<RepositoryHistory["home"]>): RepositoryHistory {
  const known = new Map([...forge.commits, ...forge.beginnings ?? []].map((commit) => [commit.sha, commit]));
  const joined = (commits: RepositoryHistory["commits"]) => commits.map((commit) => {
    const there = known.get(commit.sha);
    const [handle, appliedBy] = [commit.handle ?? there?.handle ?? null, commit.appliedBy ?? there?.appliedBy];
    return there ? { ...commit, handle, ...(appliedBy ? { appliedBy } : {}) } : commit;
  });
  const tags = new Set(clone.releases.map(({ tag }) => tag));
  const latest = Math.max(...clone.commits.map(({ date }) => Date.parse(date)).filter(Number.isFinite));
  // A clone can have been made without its tags. When it has some, another one there belongs to work that is not here.
  const releases = forge.releases.filter(({ tag, date }) => tags.size ? tags.has(tag) : Date.parse(date) <= latest);
  return {
    ...clone, home, commits: joined(clone.commits), ...(clone.beginnings ? { beginnings: joined(clone.beginnings) } : {}),
    discussions: forge.discussions, releases: [...clone.releases, ...releases],
    ...(forge.accounts ? { accounts: forge.accounts } : {}), ...(forge.keepers ? { keepers: forge.keepers } : {}),
    gaps: [...clone.gaps.filter((gap) => gap !== NO_TALK), ...forge.gaps],
  };
}
