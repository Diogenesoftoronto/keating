/** Where repository content comes from. The indexer performs no I/O of its own. */
import { compareText, normaliseNewlines, sha256Hex, utf8Length } from "./hash.js";
import type { HistoryCommit } from "./story-types.js";
import type { RepoIdentity } from "./types.js";

/** A repository as its host reports it, including facts that can change without a new commit. */
export interface RepoDescription extends RepoIdentity {
  /** The branch, tag or SHA the caller asked for; null when the default branch was used. */
  ref: string | null;
  defaultBranch: string | null;
  description: string | null;
  homepage: string | null;
  /** SPDX id reported by the host. The index detects its own from the licence file. */
  license: string | null;
  /** The Radicle seed that answered, to ask first next time. Not part of an index: another seed would give the same one. */
  host?: string;
}

export interface RepoFileEntry {
  /** Repository-relative path with forward slashes, even when the source is limited to a subpath. */
  path: string;
  /** Size in bytes. */
  size: number;
  /** Git blob id, when the source knows it. Equal ids mean equal bytes, so it is a safe cache key. */
  blob?: string;
  /** A symbolic link or submodule: listed so it can be reported, never read. */
  link?: true;
  /** Marked as a program that can be run, as git remembers it. That tells a script without an ending from a file of data. */
  runs?: true;
}

export interface RepoCommit {
  sha: string;
  /** First line of the commit message. */
  subject: string;
  author: string | null;
  /** ISO-8601 commit time. */
  date: string | null;
}

export interface RepoDiffFile {
  path: string;
  /** Set for renames. */
  previousPath?: string;
  status: "added" | "removed" | "modified" | "renamed";
  additions: number;
  deletions: number;
  /** Unified diff hunks for this file; absent for binary or oversized changes. */
  patch?: string;
}

/** Names a pull request or patch the way its forge does, as in `RepoRef.pull`, or a commit by its SHA. */
export type RepoChangeRequest = { pull: number | string } | { commit: string };

/** One proposed or finished change: the two commits it compares and the files that differ between them. */
export interface RepoChange {
  kind: "pull" | "commit";
  /** A pull request's number on GitHub and its key on Tangled, or a Radicle patch's id; null for a commit. */
  number: number | string | null;
  /** Pull request title, or the first line of the commit message. */
  title: string;
  /** Pull request description, or the rest of the commit message. Markdown written by the author: untrusted. */
  body: string | null;
  /** Account name for a pull request, author name for a commit. */
  author: string | null;
  /** ISO-8601: when a pull request was merged, or opened if it has not been; the commit time for a commit. */
  date: string | null;
  url: string;
  /** Null for a commit. */
  state: "open" | "merged" | "closed" | null;
  /** The older commit: a pull request's merge base, or a commit's first parent. Null for a root commit. */
  from: string | null;
  /** The newer commit. Both commits can be opened through the repository the change was asked of, forks included. */
  to: string;
  files: RepoDiffFile[];
  /** Present when the host listed only some of the changed files. */
  incomplete?: true;
  /** The commits it is made of with their whole messages, oldest first, when the host gives them. */
  commits?: HistoryCommit[];
  /**
   * Which version of the pull request or patch this is, counting from 1, when it
   * was sent more than once: the one that was merged, or else the latest. `author`
   * is set when someone other than the change's own author sent it.
   */
  revision?: { number: number; of: number; author: string | null };
}

/**
 * A repository pinned to one commit. Every method reads that commit, so an
 * index and the file text fetched later always agree. Failures reject with a
 * `RepoSourceError`; an aborted `signal` rejects with the signal's own reason.
 */
export interface RepoSource {
  /** Set when listing the files downloads their text as well. Whoever needs many of them should then list first. */
  readonly bringsText?: true;
  /** Which repository and commit this source is pinned to. */
  describe(signal?: AbortSignal): Promise<RepoDescription>;
  /** Every file at the pinned commit, limited to the subpath when one is set. */
  listFiles(signal?: AbortSignal): Promise<RepoFileEntry[]>;
  /** The text of one file at the pinned commit. Works on its own, without listing or indexing first. */
  readText(path: string, signal?: AbortSignal): Promise<string>;
  /** Recent commits ending at the pinned one, newest first. */
  listCommits?(limit: number, signal?: AbortSignal): Promise<RepoCommit[]>;
  /** A pull request or commit of this repository, whichever commit the source is pinned to. */
  readChange?(change: RepoChangeRequest, signal?: AbortSignal): Promise<RepoChange>;
}

export type RepoSourceErrorDetail =
  /** `asked` lists the servers that were asked for a repository, on forges where any of many could hold it. */
  | { code: "not_found"; what: "repository" | "ref" | "path"; asked?: string[] }
  /** `resetAt` is epoch milliseconds, when the host said when the quota returns. */
  | { code: "rate_limited"; resetAt: number | null; authenticated: boolean; host?: string }
  /** The host could not list the whole tree. Any of `directories` can be indexed on its own as a subpath. */
  | { code: "tree_truncated"; directories: string[] }
  /** More than a page should download: a whole repository, or one file or reply. */
  | { code: "too_large" }
  | { code: "forbidden" }
  /** `host` names the server that failed on forges that have many. */
  | { code: "network"; status: number | null; host?: string }
  | { code: "invalid_response"; host?: string };

export class RepoSourceError extends Error {
  readonly detail: RepoSourceErrorDetail;
  constructor(detail: RepoSourceErrorDetail, message: string) {
    super(message);
    this.name = "RepoSourceError";
    this.detail = detail;
  }
}

/** True for paths a source may hand out: relative, forward slashes, no dot segments or control characters. */
export function isSafeRepoPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 1024
    && !path.includes("\\") && !/[\u0000-\u001f\u007f]/.test(path)
    && path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** True when `path` lies inside `subpath`; every path lies inside "". */
export function isUnderSubpath(path: string, subpath: string): boolean {
  return !subpath || path === subpath || path.startsWith(`${subpath}/`);
}

export interface MemorySourceInput {
  files: Readonly<Record<string, string>>;
  name?: string;
  /** Defaults to an id derived from the file contents. */
  sha?: string;
  subpath?: string;
  committedAt?: string | null;
  commits?: RepoCommit[];
  changes?: RepoChange[];
}

/** A 40-digit id for content with no commit: the hash of every path and its text. */
export function contentId(files: Iterable<readonly [path: string, text: string]>): string {
  const lines = [...files].sort((a, b) => compareText(a[0], b[0]))
    .map(([path, text]) => `${path}\0${sha256Hex(normaliseNewlines(text))}`);
  return sha256Hex(lines.join("\n")).slice(0, 40);
}

/** A source over files held in memory, for tests, fixtures and pasted snippets. */
export function createMemorySource(input: MemorySourceInput): RepoSource {
  const subpath = (input.subpath ?? "").replace(/^\/+|\/+$/g, "");
  const files = new Map(Object.entries(input.files).filter(([path]) => isSafeRepoPath(path)));
  const sha = input.sha ?? contentId(files);
  const { commits, changes } = input;
  return {
    async describe() {
      return {
        kind: "memory", owner: null, name: input.name ?? "snippet", sha, subpath, committedAt: input.committedAt ?? null,
        ref: null, defaultBranch: null, description: null, homepage: null, license: null,
      };
    },
    async listFiles() {
      return [...files].filter(([path]) => isUnderSubpath(path, subpath))
        .map(([path, text]) => ({ path, size: utf8Length(text), ...(text.startsWith("#!") ? { runs: true as const } : {}) }));
    },
    async readText(path) {
      const text = files.get(path);
      if (text === undefined) throw new RepoSourceError({ code: "not_found", what: "path" }, `No file at ${path}.`);
      return text;
    },
    ...(commits ? { listCommits: async (limit: number) => commits.slice(0, Math.max(0, limit)) } : {}),
    ...(changes ? {
      readChange: async (wanted: RepoChangeRequest) => {
        const change = changes.find((one) => "pull" in wanted ? one.number === wanted.pull : one.kind === "commit" && one.to === wanted.commit);
        if (!change) throw new RepoSourceError({ code: "not_found", what: "ref" }, "No such change is recorded.");
        return change;
      },
    } : {}),
  };
}
