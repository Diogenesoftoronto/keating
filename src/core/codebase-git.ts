/**
 * What a repository on this computer knows about its own past, read with the
 * `git` command. Nothing here changes the repository or asks a server, except
 * that git fetches what a partial clone left out, as it always does.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { checkpointPlaces, GIT_LOG_ARGUMENTS, parseGitLog, parseRepoRef, type HistoryCommit, type LineRange, type ReadRecordFile, type RepoRef } from "../../shared/codebase/index.js";

const LARGEST_OUTPUT = 512 * 1024 * 1024;

export interface GitRepository {
  /** The folder that holds it. */
  root: string;
  /** Where the folder it was opened from is in it: "src/", or "" for the top. */
  prefix: string;
  /** The commit that is checked out; null before the first one. */
  head: string | null;
  /** The remote it is fetched from, `origin` when there is one. */
  remote: string | null;
  /** Where that remote is, when it is on a forge Keating knows. */
  home: RepoRef | null;
  /** Runs git at the root and gives back what it prints. Rejects with what git said. */
  run(args: readonly string[], input?: string): Promise<string>;
}

function git(directory: string, args: readonly string[], input = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-C", directory, "--no-pager", "--literal-pathspecs", "-c", "core.quotePath=false", ...args], {
      encoding: "utf8", maxBuffer: LARGEST_OUTPUT, windowsHide: true,
      // Speak one language, wait for no password, and leave the index alone.
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    }, (error, output, said) => {
      if (!error) resolve(output);
      else if ((error as NodeJS.ErrnoException).code === "ENOENT") reject(new Error("Keating reads the history with git, and could not find it. Install git and try again."));
      else reject(new Error(said.trim().split("\n")[0]?.replace(/^(?:fatal|error): /, "") || error.message));
    });
    // Git can end before it has read all of it, and then says why itself.
    child.stdin?.on("error", () => undefined).end(input);
  });
}

/** Opens the repository that a folder is in. */
export async function openRepository(directory: string): Promise<GitRepository> {
  const [root = "", prefix = ""] = (await git(directory, ["rev-parse", "--show-toplevel", "--show-prefix"])).split("\n");
  const run: GitRepository["run"] = (args, input) => git(root, args, input);
  const ask = (...args: string[]) => run(args).then((output) => output.trim() || null, () => null);
  const [head, remotes] = await Promise.all([ask("rev-parse", "--verify", "--quiet", "HEAD^{commit}"), ask("remote")]);
  const names = remotes?.split("\n") ?? [];
  const remote = names.includes("origin") ? "origin" : names[0] ?? null;
  const address = remote && await ask("remote", "get-url", remote);
  // `acme/queue` is a folder here, and not a place on GitHub.
  const known = address?.includes(":") ? parseRepoRef(address) : null;
  return { root, prefix, head, remote, home: known?.ok ? known.ref : null, run };
}

type CommitUrl = (sha: string) => string | null;

/** The changes to one file, newest first and under its earlier names too. `files` holds that file alone, by the name it had. */
export async function changesTo(repository: GitRepository, path: string, commitUrl?: CommitUrl): Promise<HistoryCommit[]> {
  return parseGitLog(await repository.run([...GIT_LOG_ARGUMENTS, "--follow", "--", path]), commitUrl && { commitUrl });
}

/** Some commits, whole, in no order. */
export async function readCommits(repository: GitRepository, commits: readonly string[], commitUrl?: CommitUrl): Promise<HistoryCommit[]> {
  return commits.length ? parseGitLog(await repository.run([...GIT_LOG_ARGUMENTS, "--no-walk=unsorted", "--stdin"], commits.join("\n")), commitUrl && { commitUrl }) : [];
}

/** What one commit wrote of some lines. */
export interface BlamedChange {
  /** Null for what is not committed yet. */
  commit: string | null;
  lines: LineRange[];
  /** What the file was called then. */
  path: string;
  /** The file came with it. */
  isFirst: boolean;
}

/** Commits that a project says only moved code about. */
const IGNORED = ".git-blame-ignore-revs";

/** Who wrote some lines as they are now, passing over changes of white space alone and, inside a file, moves. */
export async function blameLines(repository: GitRepository, path: string, { startLine, endLine }: LineRange): Promise<BlamedChange[]> {
  const ask = (...more: string[]) => repository.run(["blame", "--incremental", "-w", "-M", "-L", `${startLine},${endLine}`, ...more, "--", path]);
  // The list is written by hand, and git stops at the first mistake in it.
  const output = existsSync(join(repository.root, IGNORED)) ? await ask(`--ignore-revs-file=${IGNORED}`).catch(() => ask()) : await ask();
  const found = new Map<string, BlamedChange>();
  let current: BlamedChange | undefined;
  for (const line of output.split("\n")) {
    const [, commit, start, count] = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+) (\d+)$/.exec(line) ?? [];
    if (commit) {
      const isPending = /^0+$/.test(commit);
      current = found.get(commit) ?? { commit: isPending ? null : commit, lines: [], path, isFirst: !isPending };
      current.lines.push({ startLine: Number(start), endLine: Number(start) + Number(count) - 1 });
      found.set(commit, current);
    } else if (current && line.startsWith("previous ")) current.isFirst = false;
    else if (current && line.startsWith("filename ") && line[9] !== '"') current.path = line.slice(9);
  }
  return [...found.values()].map(({ lines, ...change }) => ({ ...change, lines: joined(lines) }));
}

/** Ranges in order, with those that touch made into one. */
function joined(lines: readonly LineRange[]): LineRange[] {
  const whole: LineRange[] = [];
  for (const range of [...lines].sort((a, b) => a.startLine - b.startLine)) {
    const last = whole.at(-1);
    if (last && range.startLine <= last.endLine + 1) last.endLine = Math.max(last.endLine, range.endLine);
    else whole.push({ ...range });
  }
  return whole;
}

/** The recorded sessions that are on this computer. */
export interface LocalRecords {
  /** Which of some records are here. */
  held(ids: readonly string[]): Promise<Set<string>>;
  /** For `readSessions` and `readCheckpoint`. */
  read: ReadRecordFile;
}

const RECORD_REFS = "refs/entire/checkpoints/";
const RECORD_BRANCH = "entire/checkpoints/v1";

/** Opens the records that Entire keeps in this repository, on refs of their own or on its older branch. */
export async function openRecords(repository: GitRepository): Promise<LocalRecords> {
  const names = (await repository.run(["for-each-ref", "--format=%(refname)", RECORD_REFS, "refs/heads/entire/", "refs/remotes/"])).split("\n");
  // The folder in front of an id can be written in small letters here, so it is found by the id.
  const refs = new Map(names.filter((name) => name.startsWith(RECORD_REFS)).map((name) => [name.slice(name.lastIndexOf("/") + 1), name]));
  const branches = names.filter((name) => name === `refs/heads/${RECORD_BRANCH}` || (name.startsWith("refs/remotes/") && name.endsWith(`/${RECORD_BRANCH}`)));
  const onBranch = async (ids: readonly string[]) => {
    const folders = new Map(ids.flatMap((id) => checkpointPlaces(id).flatMap(({ folder }) => folder ? [[folder, id] as const] : [])));
    if (!folders.size) return [];
    const listed = await Promise.all(branches.map((branch) => repository.run(["ls-tree", "-d", "--name-only", branch, "--", ...folders.keys()]).catch(() => "")));
    return listed.flatMap((output) => output.split("\n").flatMap((folder) => folders.get(folder) ?? []));
  };
  return {
    held: async (ids) => new Set([...ids.filter((id) => refs.has(id)), ...await onBranch(ids.filter((id) => !refs.has(id)))]),
    async read(ref, path, { last }) {
      const places = ref.startsWith(RECORD_REFS) ? [refs.get(ref.slice(ref.lastIndexOf("/") + 1))] : branches;
      for (const place of places) {
        const text = place && await repository.run(["cat-file", "blob", `${place}:${path}`]).catch(() => null);
        if (typeof text === "string") return text.length > last ? { text: text.slice(-last), cut: true } : { text };
      }
      return null;
    },
  };
}
