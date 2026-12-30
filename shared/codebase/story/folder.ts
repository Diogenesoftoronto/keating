/**
 * The past of one folder. An index can be limited to a folder of a repository,
 * and then only what changed that folder belongs in its story: the commits with
 * what they did there, what was said about them, and the people who had a part
 * in them. A file that was moved in brings its own past with it.
 */
import { baseName, directoryOf } from "../classify.js";
import { isUnderSubpath } from "../source.js";
import type { HistoryCommit, HistoryFile, RepositoryHistory } from "../story-types.js";
import type { CodebaseIndex } from "../types.js";
import { inFigures } from "./history.js";
import { homeOf, numbersIn, readMessage } from "./messages.js";
import { followFiles } from "./places.js";
import { DAY, isPlausible } from "./words.js";

/** What a repository's history says about the folder that the index is limited to; all of it for a whole repository. */
export function pastOfFolder(index: CodebaseIndex, history: RepositoryHistory): RepositoryHistory {
  const { subpath, committedAt } = index.repo;
  if (!subpath) return history;
  const isListed = history.folder === subpath;
  const { commits, unknown } = narrow(index, history.commits, isListed);
  const complete = history.complete && !unknown;
  // The folder begins with the commit that first put something into it. What its files went through elsewhere can be older.
  const first = commits.reduce((found, { parents, files }, at) => parents < 2 && (!files || files.some(({ path }) => isUnderSubpath(path, subpath))) ? at : found, -1);
  if (complete && first >= 0) commits[first] = { ...commits[first]!, parents: 0 };

  const shas = new Set(commits.map(({ sha }) => sha));
  const discussions = behind(index, history, commits, shas);
  const releases = history.releases.filter(({ tag }) => isVersionOf(index, tag));
  const seen = new Set([...commits.flatMap(({ author, handle, appliedBy }) => [author, handle, appliedBy]), ...discussions.flatMap(({ author, replies = [] }) => [author, ...replies.map((reply) => reply.author)])].flatMap((one) => one?.toLowerCase() ?? []));
  // Whoever looks after the repository looks after the folder too, once they had something to do with it.
  const keepers = history.keepers?.filter((account) => seen.has(account.toLowerCase())) ?? [];

  const latest = history.commits.map(({ date }) => Date.parse(date)).filter((time) => isPlausible(time) && time <= Date.parse(history.readAt) + DAY);
  const until = [...latest, Date.parse(committedAt ?? "")].reduce((a, b) => b > a ? b : a, -Infinity);
  const known = history.commits.length - unknown;
  const { beginnings: _began, activity: _counted, keepers: _everywhere, ...rest } = history;
  return {
    ...rest, commits, complete, discussions, releases, sessions: history.sessions.filter(({ commit }) => shas.has(commit)),
    ...(keepers.length ? { keepers } : {}), ...(Number.isFinite(until) ? { until: new Date(until).toISOString() } : {}),
    gaps: [
      ...(!unknown ? [] : [known ? `Which files were changed is known for ${inFigures(known)} of ${inFigures(history.commits.length)} commits. The others are left out, because nobody can tell whether they changed this folder.` : "No commit says here which files it changed, so nobody can tell which of them changed this folder."]),
      ...history.gaps.filter((gap) => !unknown || !/^Which files /.test(gap)),
      ...(discussions.length < history.discussions.length ? ["Of the issues and pull requests, only those are told that a commit to this folder names."] : []),
    ],
  };
}

/** The commits that changed the folder, each with only the files it changed there, and how many do not say what they changed. */
function narrow(index: CodebaseIndex, commits: readonly HistoryCommit[], isListed: boolean): { commits: HistoryCommit[]; unknown: number } {
  const isInside = (path: string | undefined) => path !== undefined && isUnderSubpath(path, index.repo.subpath);
  const today = followFiles(commits, new Set(index.files.map(({ path }) => path)), true);
  let unknown = 0;
  const own = commits.flatMap((commit, at): HistoryCommit[] => {
    if (!commit.files) {
      if (commit.parents < 2 && !isListed) unknown += 1;
      // What a merge did is in the commits it brought, so whether it stays depends on them.
      return commit.parents > 1 || isListed ? [commit] : [];
    }
    const files = commit.files.flatMap((file, position): HistoryFile[] => {
      if (isInside(file.path) || today[at]![position] !== null) return [file];
      // One that was moved out is gone from here, under the name it had here.
      const { previousPath, ...left } = file;
      return isInside(previousPath) ? [{ ...left, path: previousPath! }] : [];
    });
    return files.length || isListed ? [{ ...commit, files }] : [];
  });
  if (isListed) return { commits: own, unknown };
  const brought = new Set(own.flatMap(({ parents, mergedIn }) => parents < 2 && mergedIn !== undefined ? [mergedIn] : []));
  return { commits: own.filter(({ sha, parents }) => parents < 2 || brought.has(sha)), unknown };
}

/** The issues and pull requests that these commits name or came from. Nobody says of any other which folder it is about. */
function behind({ repo: own }: CodebaseIndex, { discussions, home: repo = own }: RepositoryHistory, commits: readonly HistoryCommit[], shas: ReadonlySet<string>): RepositoryHistory["discussions"] {
  const home = homeOf(repo);
  // A number in a message on Tangled or Radicle is often one of another forge.
  const isNumbered = repo.kind !== "tangled" && repo.kind !== "radicle";
  const named = new Set(commits.flatMap(({ message }) => { const { pull, closes, mentions } = readMessage(message, home); return [...(pull && isNumbered ? [pull] : []), ...closes, ...mentions]; }));
  const isNamed = ({ number, mergeCommit }: RepositoryHistory["discussions"][number]) => named.has(String(number)) || (mergeCommit !== undefined && shas.has(mergeCommit));
  for (const one of discussions) if (one.kind === "pull" && isNamed(one)) for (const number of numbersIn(`${one.title}\n${one.body}`, home).closes) named.add(number);
  return discussions.filter(isNamed);
}

/** Whether a tag is a version of what is in the folder, such as `queue-v1.2` or `@acme/queue@1.2.0`, and not of the whole repository. */
function isVersionOf({ repo, packages }: CodebaseIndex, tag: string): boolean {
  const names = [baseName(repo.subpath), ...packages.flatMap(({ path, name }) => name && directoryOf(path) === repo.subpath ? [name.split("/").at(-1)!] : [])];
  return names.some((name) => { const at = tag.toLowerCase().lastIndexOf(name.toLowerCase()); return at >= 0 && (at === 0 || /[/@_-]/.test(tag[at - 1]!)) && /^[-_/@ ]*v?\d/i.test(tag.slice(at + name.length)); });
}
