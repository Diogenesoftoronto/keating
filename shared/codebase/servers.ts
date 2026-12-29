/**
 * What the Tangled and Radicle sources share. On both forges several servers can
 * hold one repository, and any of them can be slow, behind or gone: a question
 * goes to one after another until one can answer it. Each of them hands over a
 * whole commit as one archive.
 */
import type { RepoArchive } from "./archive.js";
import { once } from "./http.js";
import {
  isSafeRepoPath, RepoSourceError,
  type RepoChange, type RepoChangeRequest, type RepoCommit, type RepoDescription, type RepoSource,
} from "./source.js";

export interface Server {
  /** Its name at the start of a sentence: "The knot knot1.tangled.sh". */
  who: string;
  host: string;
}

/** How much a failure says about the repository, up to a server that has it and says what is not in it. */
const CERTAIN = 4;
function weight({ detail }: RepoSourceError): number {
  if (detail.code === "not_found") return detail.what === "repository" ? 0 : CERTAIN;
  return detail.code === "rate_limited" ? 3 : detail.code === "network" ? 2 : 1;
}

/**
 * Asks servers in turn, the one that answered last first and those that did not
 * answer last time last. When none can answer, rejects with the failure that says
 * most. A repository that is too large is too large everywhere, so that ends the
 * round at once.
 */
export function inTurn<S>(servers: readonly S[]) {
  let order = [...servers];
  const silent = new Set<S>();
  return async <T>(work: (server: S) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    let failure: RepoSourceError | undefined;
    for (const server of [...order.filter((one) => !silent.has(one)), ...order.filter((one) => silent.has(one))]) {
      // Not worth another long wait, when a server that does answer has already said what is missing.
      if (silent.has(server) && failure && weight(failure) === CERTAIN) break;
      try {
        const answer = await work(server);
        silent.delete(server);
        if (order[0] !== server) order = [server, ...order.filter((other) => other !== server)];
        return answer;
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof RepoSourceError) || error.detail.code === "too_large") throw error;
        if (error.detail.code === "network") silent.add(server);
        if (!failure || weight(error) > weight(failure)) failure = error;
      }
    }
    throw failure!;
  };
}

/** Runs at most `most` pieces of work at once. The servers belong to volunteers. */
export function atMost(most: number) {
  const waiting: Array<() => void> = [];
  let running = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    // Whoever finishes hands its place on, so `running` only changes when nobody waits.
    if (running < most) running += 1;
    else await new Promise<void>((resolve) => { waiting.push(resolve); });
    try { return await work(); } finally {
      const next = waiting.shift();
      if (next) next(); else running -= 1;
    }
  };
}

export const FILES_AT_ONCE = 4;

export const notUnderstood = (what: string, { who, host }: Server) => new RepoSourceError({ code: "invalid_response", host }, `${who} sent ${what} in a form this version does not understand.`);

/** A whole commit id, from a reply; git makes them 40 or 64 digits long. */
export function commitId(value: unknown): string | null {
  return typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : null;
}

export function isMissing(error: unknown, what: "repository" | "ref" | "path"): error is RepoSourceError {
  return error instanceof RepoSourceError && error.detail.code === "not_found" && error.detail.what === what;
}

export interface ArchiveSourceParts {
  /** Finds the commit. Runs once; a failure is forgotten. */
  describe(signal?: AbortSignal): Promise<RepoDescription>;
  /** The commit, when the caller named it in full: its files and its history can then be read without finding anything out first. */
  sha: string | null;
  /** The folder that goes with `sha`. Next to the name of a branch only `describe` can tell, because both can contain slashes. */
  subpath: string;
  archive(sha: string, subpath: string, signal?: AbortSignal): Promise<RepoArchive>;
  file(sha: string, path: string, signal?: AbortSignal): Promise<Uint8Array>;
  listCommits(sha: string, subpath: string, limit: number, signal?: AbortSignal): Promise<RepoCommit[]>;
  readChange(change: RepoChangeRequest, signal?: AbortSignal): Promise<RepoChange>;
}

/** A source that lists a repository by downloading it, and reads from that download when there has been one. */
export function createArchiveSource(parts: ArchiveSourceParts): RepoSource {
  const describe = once(parts.describe);
  let listing: Promise<RepoArchive> | null = null;
  const download = once(async (signal) => {
    const { sha, subpath, name } = await describe(signal);
    const archive = await parts.archive(sha, subpath, signal);
    if (!archive.files.length) throw new RepoSourceError({ code: "not_found", what: "path" }, subpath ? `${name} has no folder ${subpath} at this commit.` : `${name} has no files at this commit.`);
    return archive;
  });
  const decoder = new TextDecoder();
  return {
    describe,
    bringsText: true,
    async listFiles(signal) {
      listing = download(signal);
      return (await listing).files;
    },
    async readText(path, signal) {
      if (!isSafeRepoPath(path)) throw new RepoSourceError({ code: "not_found", what: "path" }, "That is not a repository path.");
      const held = (await listing?.catch(() => undefined))?.held.get(path);
      signal?.throwIfAborted();
      return decoder.decode(held ?? await parts.file(parts.sha ?? (await describe(signal)).sha, path, signal));
    },
    async listCommits(limit, signal) {
      const { sha, subpath } = parts.sha ? { sha: parts.sha, subpath: parts.subpath } : await describe(signal);
      return parts.listCommits(sha, subpath, Math.min(100, Math.max(1, Math.floor(limit))), signal);
    },
    readChange: (change, signal) => parts.readChange(change, signal),
  };
}
