/** Where in today's code a change of the past belongs: renames followed, and folders matched to modules. */
import { directoryOf } from "../classify.js";
import type { HistoryCommit } from "../story-types.js";
import type { CodebaseIndex } from "../types.js";

/** For each commit, by position, what each of its files is called today; null for a file that is gone. */
export type FollowedFiles = Array<Array<string | null>>;

/**
 * Follow every file through its renames, from the newest commit back. `isSure`
 * leaves out what is only likely: where `present` is a part of the repository,
 * a name that a file of it once had can belong to another file by now.
 */
export function followFiles(commits: readonly HistoryCommit[], present: ReadonlySet<string>, isSure = false): FollowedFiles {
  /** What a name of the time being read is called today; null once the file that had it is known to be another. */
  const today = new Map<string, string | null>();
  /** Every name a file ever had. Work on a side branch can show up under an old name after the rename has been passed. */
  const ever = new Map<string, string>();
  const lost: Array<[commit: number, file: number, path: string]> = [];
  const followed = commits.map(({ files = [] }, at) => {
    const names = files.map(({ path }, position) => {
      const known = today.get(path);
      if (known !== undefined) return known;
      if (present.has(path)) return path;
      lost.push([at, position, path]);
      return null;
    });
    files.forEach(({ path, previousPath }, position) => {
      if (previousPath === undefined) return;
      const name = names[position]!;
      if (name === null) return;
      // Before this commit the file went by its old name, and whatever had the new name was another file.
      today.set(previousPath, name);
      if (!today.has(path) || today.get(path) === name) today.set(path, null);
      if (!ever.has(previousPath)) ever.set(previousPath, name);
    });
    return names;
  });
  if (!isSure) for (const [commit, file, path] of lost) followed[commit]![file] = ever.get(path) ?? null;
  return followed;
}

/** A path as it is seen from the folder that an index is limited to. */
export const seenFrom = (subpath: string, path: string): string => subpath && path.startsWith(`${subpath}/`) ? path.slice(subpath.length + 1) : path;

/** The module of what lies at the top. In an index of one folder that is the folder itself, and says as little about where the work went. */
export const isTop = ({ repo }: Pick<CodebaseIndex, "repo">, module: string): boolean => module === "." || module === repo.subpath;

/** Which module of the index a path belongs to, for files that are gone as well. Null when its folder is gone too. */
export function createPlaces(index: CodebaseIndex): (path: string) => number | null {
  const files = new Map(index.files.map((file) => [file.path, file.module]));
  const votes = new Map<string, Map<number, number>>();
  for (const { path, module } of index.files) {
    const directory = directoryOf(path);
    const counts = votes.get(directory) ?? new Map<number, number>();
    counts.set(module, (counts.get(module) ?? 0) + 1);
    votes.set(directory, counts);
  }
  const folders = new Map([...votes].map(([directory, counts]) => [directory, [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0]]));
  const modules = new Map(index.modules.map(({ path }, at) => [path === "." ? "" : path, at]));
  const known = new Map<string, number | null>();
  return (path) => {
    const own = files.get(path);
    if (own !== undefined) return own;
    const start = directoryOf(path);
    const answer = known.get(start);
    if (answer !== undefined) return answer;
    let found: number | null = null;
    for (let directory = start; ; directory = directoryOf(directory)) {
      const module = folders.get(directory) ?? modules.get(directory);
      // The top of the repository takes in only what lies there itself, not every folder that has gone.
      if (module !== undefined && (directory !== "" || start === "")) { found = module; break; }
      if (!directory) break;
    }
    known.set(start, found);
    return found;
  };
}
