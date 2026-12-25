/** Where repository content comes from. The indexer performs no I/O of its own. */
import { compareText, normaliseNewlines, sha256Hex, utf8Length } from "./hash.js";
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

export interface RepoDiff extends RepoCommit {
  /** The parent the diff is taken against; null for a root commit. */
  parent: string | null;
  files: RepoDiffFile[];
}

/**
 * A repository pinned to one commit. Every method reads that commit, so an
 * index and the file text fetched later always agree. Failures reject with a
 * `RepoSourceError`; an aborted `signal` rejects with the signal's own reason.
 */
export interface RepoSource {
  /** Which repository and commit this source is pinned to. */
  describe(signal?: AbortSignal): Promise<RepoDescription>;
  /** Every file at the pinned commit, limited to the subpath when one is set. */
  listFiles(signal?: AbortSignal): Promise<RepoFileEntry[]>;
  /** The text of one file at the pinned commit. Works on its own, without listing or indexing first. */
  readText(path: string, signal?: AbortSignal): Promise<string>;
  /** Recent commits ending at the pinned one, newest first. */
  listCommits?(limit: number, signal?: AbortSignal): Promise<RepoCommit[]>;
  /** One commit's changes against its first parent. Defaults to the pinned commit. */
  readDiff?(sha?: string, signal?: AbortSignal): Promise<RepoDiff>;
}

export type RepoSourceErrorDetail =
  | { code: "not_found"; what: "repository" | "ref" | "path" }
  /** `resetAt` is epoch milliseconds, when the host said when the quota returns. */
  | { code: "rate_limited"; resetAt: number | null; authenticated: boolean }
  /** The host could not list the whole tree. Any of `directories` can be indexed on its own as a subpath. */
  | { code: "tree_truncated"; directories: string[] }
  | { code: "forbidden" }
  | { code: "network"; status: number | null }
  | { code: "invalid_response" };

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
  diffs?: Readonly<Record<string, RepoDiff>>;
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
  const { commits, diffs } = input;
  return {
    async describe() {
      return {
        kind: "memory", owner: null, name: input.name ?? "snippet", sha, subpath, committedAt: input.committedAt ?? null,
        ref: null, defaultBranch: null, description: null, homepage: null, license: null,
      };
    },
    async listFiles() {
      return [...files].filter(([path]) => isUnderSubpath(path, subpath))
        .map(([path, text]) => ({ path, size: utf8Length(text) }));
    },
    async readText(path) {
      const text = files.get(path);
      if (text === undefined) throw new RepoSourceError({ code: "not_found", what: "path" }, `No file at ${path}.`);
      return text;
    },
    ...(commits ? { listCommits: async (limit: number) => commits.slice(0, Math.max(0, limit)) } : {}),
    ...(diffs ? {
      readDiff: async (commit: string = sha) => {
        const diff = Object.hasOwn(diffs, commit) ? diffs[commit] : undefined;
        if (!diff) throw new RepoSourceError({ code: "not_found", what: "ref" }, `No diff recorded for ${commit}.`);
        return diff;
      },
    } : {}),
  };
}
