/** Reads a change that a forge sends as text, and keeps it to what a review can show. */
import { gitHubCommit, type GitHubCommit } from "./github-history.js";
import { isSafeRepoPath, isUnderSubpath, type RepoChange, type RepoDiffFile } from "./source.js";

/** Files of one change, and characters of one file's patch, before the rest is left out. GitHub's own API stops in about the same places. */
export const MAX_CHANGED_FILES = 300;
const MAX_PATCH_CHARACTERS = 400_000;

export type ChangedFiles = Pick<RepoChange, "files" | "incomplete">;

/** The changed files under `subpath`, as many as a review shows, without the patches that are too long to read. */
export function changedFiles(files: readonly RepoDiffFile[], subpath: string): ChangedFiles {
  const inside = files.filter(({ path }) => isSafeRepoPath(path) && isUnderSubpath(path, subpath));
  return {
    files: inside.slice(0, MAX_CHANGED_FILES).map(({ patch, previousPath, ...file }) => ({
      ...file,
      ...(file.status === "renamed" && isSafeRepoPath(previousPath) ? { previousPath } : {}),
      ...(patch && patch.length <= MAX_PATCH_CHARACTERS ? { patch } : {}),
    })),
    ...(inside.length > MAX_CHANGED_FILES ? { incomplete: true as const } : {}),
  };
}

/** The last commits of a very long change say what it came to. */
export const MAX_CHANGE_COMMITS = 100;

/** A commit as its server sent it, with the whole of its message. */
export interface SentCommit {
  sha: string;
  message: string;
  author: SentPerson;
  committer: SentPerson;
  parents: readonly string[];
}
export interface SentPerson { name?: unknown; email?: unknown; date?: unknown }

/** The commit in the shape that stories, notes and reviews read. It goes through the same reader as GitHub's, which is where addresses and keys are taken out. */
export function commitOf({ sha, parents, ...commit }: SentCommit, pageOf: (sha: string) => string): GitHubCommit | null {
  return gitHubCommit({ sha, commit, parents: parents.map((parent) => ({ sha: parent })), html_url: pageOf(sha) });
}

/** The commits of a change, so that a review can quote the reasons in their messages. `sent` comes newest first, as servers list them. */
export function changeCommits(sent: readonly SentCommit[], pageOf: (sha: string) => string): Pick<RepoChange, "commits"> {
  const commits = sent.slice(0, MAX_CHANGE_COMMITS).reverse().flatMap((commit) => commitOf(commit, pageOf) ?? []);
  return commits.length ? { commits } : {};
}

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** A name as git writes it: in quotes, byte by byte, when it holds anything unusual. */
function unquoted(name: string): string {
  if (!name.startsWith('"')) return name;
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (const [, octal, letter, plain] of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (octal) bytes.push(Number.parseInt(octal, 8));
    else if (letter) bytes.push(ESCAPES[letter] ?? 63);
    else bytes.push(...encoder.encode(plain));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The path on a `---` or `+++` line, or null for the side that does not exist. A tab ends a name with spaces in it. */
function sidePath(line: string): string | null {
  const name = unquoted(line.slice(4).replace(/\t$/, ""));
  return name === "/dev/null" ? null : name.slice(2);
}

/** The one path in `a/<path> b/<path>`. A rename gives its two paths on lines of their own. */
function commonPath(names: string): string | null {
  const quoted = /^"(?:[^"\\]|\\.)*" ("(?:[^"\\]|\\.)*")$/.exec(names);
  if (quoted) return unquoted(quoted[1]!).slice(2);
  const half = (names.length - 1) / 2;
  const path = names.slice(half + 3);
  return Number.isInteger(half) && names.slice(2, half) === path ? path : null;
}

/** The files in git's unified diff, with the hunks of each as its patch. */
export function readUnifiedDiff(text: string): RepoDiffFile[] {
  const files: RepoDiffFile[] = [];
  const lines = text.split("\n");
  let at = 0;
  while (at < lines.length) {
    if (!lines[at]!.startsWith("diff --git ")) { at += 1; continue; }
    let path = commonPath(lines[at]!.slice("diff --git ".length));
    let previousPath: string | undefined;
    let status: RepoDiffFile["status"] = "modified";
    let additions = 0;
    let deletions = 0;
    const patch: string[] = [];
    for (at += 1; at < lines.length && !lines[at]!.startsWith("diff --git ");) {
      const line = lines[at]!;
      at += 1;
      if (line.startsWith("new file mode ") || line.startsWith("copy from ")) status = "added";
      else if (line.startsWith("deleted file mode ")) status = "removed";
      else if (line.startsWith("rename from ")) { status = "renamed"; previousPath = unquoted(line.slice(12)); }
      else if (line.startsWith("rename to ")) path = unquoted(line.slice(10));
      else if (line.startsWith("copy to ")) path = unquoted(line.slice(8));
      else if (line.startsWith("--- ")) path = sidePath(line) ?? path;
      else if (line.startsWith("+++ ")) path = sidePath(line) ?? path;
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!hunk) continue;
      patch.push(line);
      // Counted, because a removed line can look like the start of the next file.
      let [before, after] = [Number(hunk[1] ?? 1), Number(hunk[2] ?? 1)];
      for (; at < lines.length && (before > 0 || after > 0 || lines[at]!.startsWith("\\")); at += 1) {
        const sign = lines[at]![0] ?? " ";
        if (sign === "+") { after -= 1; additions += 1; }
        else if (sign === "-") { before -= 1; deletions += 1; }
        else if (sign === " ") { before -= 1; after -= 1; }
        else if (sign !== "\\") break;
        patch.push(lines[at]!);
      }
    }
    if (path) files.push({ path, ...(previousPath ? { previousPath } : {}), status, additions, deletions, ...(patch.length ? { patch: patch.join("\n") } : {}) });
  }
  return files;
}

/** A file that did not exist before, for a repository's first commit: there is no older one to compare it with. */
export function newFile(path: string, text?: string): RepoDiffFile {
  if (!text) return { path, status: "added", additions: 0, deletions: 0 };
  const lines = text.split("\n");
  const ends = lines.at(-1) === "";
  if (ends) lines.pop();
  const patch = [`@@ -0,0 +1${lines.length === 1 ? "" : `,${lines.length}`} @@`, ...lines.map((line) => `+${line}`), ...(ends ? [] : ["\\ No newline at end of file"])];
  return { path, status: "added", additions: lines.length, deletions: 0, patch: patch.join("\n") };
}
