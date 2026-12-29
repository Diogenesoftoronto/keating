/**
 * A GitHub repository pinned to one commit, read over the public API with no
 * token required. Finding the commit takes two API calls and listing the tree
 * a third; file text comes from the raw file host, which the API quota does not
 * count.
 */
import { compareText } from "./hash.js";
import { isGitHubOwner, isGitHubRepoName, isGitRefName } from "./ref.js";
import {
  isSafeRepoPath, isUnderSubpath, RepoSourceError,
  type RepoChange, type RepoCommit, type RepoDescription, type RepoDiffFile, type RepoFileEntry, type RepoSource,
} from "./source.js";

const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
/** GitHub lists at most this many changed files in one commit or comparison. */
const MAX_DIFF_FILES = 300;
const RETRY_DELAYS_MS = [250, 1000];

/** The part of a `fetch` response a source reads. */
export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** The part of `fetch` a source uses. Any runtime's own `fetch` fits. */
export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<FetchResponse>;

/** Which repository to open. The `ref` of a successful `parseRepoRef` fits as it is. */
export interface GitHubTarget {
  owner: string;
  repo: string;
  /** Branch, tag or SHA; omitted or null for the default branch. A full SHA lets `readText` skip the API. */
  ref?: string | null;
  /** Limit the source to one directory. */
  subpath?: string;
  /** `RepoRef.refPath`: lets a branch name containing slashes be told apart from the path after it. */
  refPath?: string | null;
}

export interface GitHubSourceOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
  /** Raises the API quota and opens private repositories. Sent to api.github.com only. */
  token?: string;
}

type Json = Record<string, unknown>;

interface Pinned {
  sha: string;
  subpath: string;
  /** The branch, tag or SHA that was found; null for the default branch. */
  ref: string | null;
  committedAt: string | null;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

type Missing = "repository" | "ref" | "path";

const invalidResponse = (what: string) => new RepoSourceError({ code: "invalid_response" }, `GitHub sent ${what} in a form this version does not understand.`);

/** Waits, or rejects as soon as `signal` aborts. */
function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, milliseconds);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

function parseCommit(value: unknown): RepoCommit {
  if (!isObject(value) || !isSha(value.sha) || !isObject(value.commit)) throw invalidResponse("a commit");
  const { message, author, committer } = value.commit;
  const person = isObject(author) ? author : {};
  return {
    sha: value.sha,
    subject: (typeof message === "string" ? message : "").split("\n")[0]!.trim(),
    author: textOf(person.name),
    date: (isObject(committer) ? textOf(committer.date) : null) ?? textOf(person.date),
  };
}

const DIFF_STATUS: Readonly<Record<string, RepoDiffFile["status"]>> = {
  added: "added", copied: "added", removed: "removed", renamed: "renamed", modified: "modified", changed: "modified",
};

/** The changed files in a commit or comparison reply, and whether GitHub left some out. */
function parseDiffFiles(value: Json, subpath: string): Pick<RepoChange, "files" | "incomplete"> {
  const listed = Array.isArray(value.files) ? value.files : [];
  const files = listed.flatMap((file): RepoDiffFile[] => {
    if (!isObject(file) || !isSafeRepoPath(file.filename) || !isUnderSubpath(file.filename, subpath)) return [];
    const status = typeof file.status === "string" && Object.hasOwn(DIFF_STATUS, file.status) ? DIFF_STATUS[file.status]! : null;
    if (!status) return [];
    return [{
      path: file.filename,
      ...(status === "renamed" && isSafeRepoPath(file.previous_filename) ? { previousPath: file.previous_filename } : {}),
      status,
      additions: Number(file.additions) || 0,
      deletions: Number(file.deletions) || 0,
      ...(typeof file.patch === "string" ? { patch: file.patch } : {}),
    }];
  });
  return { files, ...(listed.length >= MAX_DIFF_FILES ? { incomplete: true as const } : {}) };
}

function shaOf(value: unknown): string | null {
  return isObject(value) && isSha(value.sha) ? value.sha : null;
}

/**
 * Open a GitHub repository. Nothing is requested until the first method call,
 * and the commit found then is the one every later call reads.
 */
export function createGitHubSource(target: GitHubTarget, options: GitHubSourceOptions = {}): RepoSource {
  const { owner, repo, ref: wantedRef = null, refPath = null } = target;
  const wantedSubpath = (target.subpath ?? "").replace(/^\/+|\/+$/g, "");
  if (!isGitHubOwner(owner) || !isGitHubRepoName(repo) || (wantedRef !== null && !isGitRefName(wantedRef)) || (wantedSubpath !== "" && !isSafeRepoPath(wantedSubpath))) {
    throw new TypeError("createGitHubSource needs a valid owner, repository, ref and subpath; parseRepoRef checks them.");
  }
  const send: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const token = options.token?.trim();
  const repository = `${API}/repos/${owner}/${repo}`;

  /** One GET, retried when the connection or the server fails. Resolves with any other status. */
  const get = async (url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<FetchResponse> => {
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      let failure: RepoSourceError;
      try {
        const response = await send(url, { headers, ...(signal ? { signal } : {}) });
        if (response.status < 500) return response;
        failure = new RepoSourceError({ code: "network", status: response.status }, `GitHub answered with an error (${response.status}). Try again in a moment.`);
      } catch {
        signal?.throwIfAborted();
        failure = new RepoSourceError({ code: "network", status: null }, "GitHub could not be reached. Check the connection and try again.");
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw failure;
      await pause(delay, signal);
    }
  };

  const rateLimited = (response: FetchResponse, authenticated: boolean): RepoSourceError => {
    const wait = Number(response.headers.get("retry-after") ?? NaN);
    const reset = Number(response.headers.get("x-ratelimit-reset") ?? NaN);
    const resetAt = Number.isFinite(wait) ? Date.now() + wait * 1000 : Number.isFinite(reset) && reset > 0 ? reset * 1000 : null;
    return new RepoSourceError({ code: "rate_limited", resetAt, authenticated }, authenticated
      ? "GitHub's request limit for this token is used up for now."
      : "GitHub's request limit for visitors without a token is used up for now.");
  };

  /** A response body from the API, with failures turned into typed errors. `missing` says what a 404 means here. */
  const api = async (path: string, missing: Missing, signal?: AbortSignal, accept = "application/vnd.github+json", sought = wantedRef ?? "HEAD"): Promise<string> => {
    const response = await get(`${repository}${path}`, { Accept: accept, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal);
    if (response.ok) return response.text();
    if (response.status === 429 || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.get("retry-after") !== null))) {
      throw rateLimited(response, Boolean(token));
    }
    if (response.status === 401) throw new RepoSourceError({ code: "forbidden" }, "GitHub did not accept the access token.");
    if (response.status === 403 || response.status === 451) throw new RepoSourceError({ code: "forbidden" }, `GitHub does not allow reading ${owner}/${repo}.`);
    if (response.status === 409) throw new RepoSourceError({ code: "not_found", what: "ref" }, `${owner}/${repo} has no commits yet.`);
    if (response.status === 404 || response.status === 422) {
      const thing = missing === "repository" ? `${owner}/${repo} does not exist, or is private.`
        : missing === "ref" ? `${owner}/${repo} has nothing named ${sought}.`
          : `${owner}/${repo} has no such folder or file at this commit.`;
      throw new RepoSourceError({ code: "not_found", what: missing }, thing);
    }
    throw new RepoSourceError({ code: "network", status: response.status }, `GitHub answered with an unexpected status (${response.status}).`);
  };
  const apiJson = async (path: string, missing: Missing, signal?: AbortSignal, sought?: string): Promise<unknown> => {
    const body = await api(path, missing, signal, undefined, sought);
    try { return JSON.parse(body); } catch { throw invalidResponse("a reply"); }
  };

  const readCommit = async (ref: string, signal?: AbortSignal): Promise<Json> => {
    const commit = await apiJson(`/commits/${encodePath(ref)}`, "ref", signal, ref);
    if (!isObject(commit) || !isSha(commit.sha)) throw invalidResponse("a commit");
    return commit;
  };

  /** The branch or tag whose slashed name starts `refPath`, for links such as `/tree/feature/login/src`. */
  const slashedRef = async (path: string, signal?: AbortSignal): Promise<{ ref: string; subpath: string } | null> => {
    const segments = path.split("/");
    for (const space of ["heads", "tags"]) {
      const listed = await apiJson(`/git/matching-refs/${space}/${encodeURIComponent(segments[0]!)}/`, "ref", signal);
      if (!Array.isArray(listed)) throw invalidResponse("a list of branches");
      const names = listed.flatMap((entry) => isObject(entry) && typeof entry.ref === "string" ? [entry.ref.slice(`refs/${space}/`.length)] : []);
      const ref = names.filter((name) => path === name || path.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
      if (ref) return { ref, subpath: path.slice(ref.length + 1) };
    }
    return null;
  };

  const pinTo = (commit: Json) => { const { sha, date } = parseCommit(commit); return { sha, committedAt: date }; };
  const pin = async (signal?: AbortSignal): Promise<Pinned> => {
    try {
      const commit = await readCommit(wantedRef ?? "HEAD", signal);
      return { ...pinTo(commit), subpath: wantedSubpath, ref: wantedRef };
    } catch (error) {
      const missing = error instanceof RepoSourceError && error.detail.code === "not_found";
      const found = missing && refPath?.includes("/") ? await slashedRef(refPath, signal) : null;
      if (!found) throw error;
      const commit = await readCommit(found.ref, signal);
      // For a link to a file, what follows the branch is that file, not a folder to limit the index to.
      return { ...pinTo(commit), subpath: wantedSubpath ? found.subpath : "", ref: found.ref };
    }
  };

  /** Runs `work` once and shares the result; a failure is forgotten so the caller can try again. */
  const once = <T>(work: (signal?: AbortSignal) => Promise<T>) => {
    let running: Promise<T> | null = null;
    return (signal?: AbortSignal): Promise<T> => {
      if (!running) {
        const attempt = work(signal);
        running = attempt;
        attempt.catch(() => { if (running === attempt) running = null; });
      }
      return running;
    };
  };
  const pinned = once(pin);

  const describe = once(async (signal?: AbortSignal): Promise<RepoDescription> => {
    const [facts, at] = await Promise.all([apiJson("", "repository", signal), pinned(signal)]).catch(async (error: unknown) => {
      // Both requests fail when the repository is missing; that is the more useful thing to say.
      if (error instanceof RepoSourceError && error.detail.code === "not_found") await apiJson("", "repository", signal);
      throw error;
    });
    if (!isObject(facts)) throw invalidResponse("the repository");
    const license = isObject(facts.license) ? textOf(facts.license.spdx_id) : null;
    const account = isObject(facts.owner) ? textOf(facts.owner.login) : null;
    return {
      kind: "github",
      // GitHub ignores case in links; keep the spelling it uses.
      owner: account && account.toLowerCase() === owner.toLowerCase() ? account : owner,
      name: textOf(facts.name) ?? repo,
      sha: at.sha,
      subpath: at.subpath,
      committedAt: at.committedAt,
      ref: at.ref,
      defaultBranch: textOf(facts.default_branch),
      description: textOf(facts.description),
      homepage: textOf(facts.homepage),
      license: license === "NOASSERTION" ? null : license,
    };
  });

  const listTree = async (treeish: string, recursive: boolean, signal?: AbortSignal): Promise<{ entries: Json[]; truncated: boolean }> => {
    const tree = await apiJson(`/git/trees/${treeish}${recursive ? "?recursive=1" : ""}`, "path", signal);
    if (!isObject(tree) || !Array.isArray(tree.tree)) throw invalidResponse("the file list");
    return { entries: tree.tree.filter(isObject), truncated: tree.truncated === true };
  };

  return {
    describe,

    async listFiles(signal) {
      const { sha, subpath } = await pinned(signal);
      const treeish = subpath ? `${sha}:${encodePath(subpath)}` : sha;
      const full = (path: unknown) => typeof path === "string" ? (subpath ? `${subpath}/${path}` : path) : "";
      const { entries, truncated } = await listTree(treeish, true, signal);
      if (truncated) {
        const top = await listTree(treeish, false, signal);
        const directories = top.entries.filter((entry) => entry.type === "tree").map((entry) => full(entry.path)).filter(isSafeRepoPath).sort(compareText);
        throw new RepoSourceError({ code: "tree_truncated", directories }, `${owner}/${repo} has more files than GitHub lists at once. Pick one folder to learn.`);
      }
      return entries.flatMap((entry): RepoFileEntry[] => {
        const path = full(entry.path);
        if (entry.type === "tree" || !isSafeRepoPath(path)) return [];
        const link = entry.type === "commit" || entry.mode === "120000";
        return [{ path, size: Number(entry.size) || 0, ...(isSha(entry.sha) ? { blob: entry.sha } : {}), ...(link ? { link: true as const } : {}) }];
      });
    },

    async readText(path, signal) {
      if (!isSafeRepoPath(path)) throw new RepoSourceError({ code: "not_found", what: "path" }, "That is not a repository path.");
      const sha = isSha(wantedRef) ? wantedRef : (await pinned(signal)).sha;
      const response = await get(`${RAW}/${owner}/${repo}/${sha}/${encodePath(path)}`, {}, signal);
      if (response.ok) return response.text();
      if (response.status === 429) throw rateLimited(response, false);
      // The raw host only serves public repositories; with a token the API can read the rest.
      if (token) return api(`/contents/${encodePath(path)}?ref=${sha}`, "path", signal, "application/vnd.github.raw+json");
      if (response.status === 404) throw new RepoSourceError({ code: "not_found", what: "path" }, `${owner}/${repo} has no file ${path} at this commit.`);
      throw new RepoSourceError({ code: "forbidden" }, `GitHub did not serve ${path} (${response.status}).`);
    },

    async listCommits(limit, signal) {
      const { sha, subpath } = await pinned(signal);
      const count = Math.min(100, Math.max(1, Math.floor(limit)));
      const listed = await apiJson(`/commits?sha=${sha}&per_page=${count}${subpath ? `&path=${encodeURIComponent(subpath)}` : ""}`, "ref", signal);
      if (!Array.isArray(listed)) throw invalidResponse("the commit list");
      return listed.map(parseCommit);
    },

    async readChange(change, signal) {
      if ("commit" in change) {
        if (!/^[0-9a-f]{7,40}$/i.test(change.commit)) throw new RepoSourceError({ code: "not_found", what: "ref" }, "That is not a commit id.");
        const commit = await readCommit(change.commit, signal);
        const { sha, subject, author, date } = parseCommit(commit);
        const message = isObject(commit.commit) && typeof commit.commit.message === "string" ? commit.commit.message : "";
        return {
          kind: "commit", number: null, title: subject, body: textOf(message.split("\n").slice(1).join("\n")), author, date,
          url: `https://github.com/${owner}/${repo}/commit/${sha}`, state: null,
          from: Array.isArray(commit.parents) ? shaOf(commit.parents[0]) : null, to: sha, ...parseDiffFiles(commit, wantedSubpath),
        };
      }
      const number = change.pull;
      if (!Number.isSafeInteger(number) || number < 1) throw new RepoSourceError({ code: "not_found", what: "ref" }, "That is not a pull request number.");
      const pull = await apiJson(`/pulls/${number}`, "ref", signal, `pull request ${number}`);
      const base = isObject(pull) ? shaOf(pull.base) : null;
      const head = isObject(pull) ? shaOf(pull.head) : null;
      if (!isObject(pull) || !base || !head) throw invalidResponse("a pull request");
      // Three dots: what the pull request adds since it left its base branch, not what that branch gained since.
      const comparison = await apiJson(`/compare/${base}...${head}`, "ref", signal, `pull request ${number}`);
      const from = isObject(comparison) ? shaOf(comparison.merge_base_commit) : null;
      if (!isObject(comparison) || !from) throw invalidResponse("a comparison");
      const mergedAt = textOf(pull.merged_at);
      return {
        kind: "pull", number, title: textOf(pull.title) ?? `Pull request ${number}`, body: textOf(pull.body),
        author: isObject(pull.user) ? textOf(pull.user.login) : null, date: mergedAt ?? textOf(pull.created_at),
        url: `https://github.com/${owner}/${repo}/pull/${number}`, state: mergedAt ? "merged" : pull.state === "closed" ? "closed" : "open",
        from, to: head, ...parseDiffFiles(comparison, wantedSubpath),
      };
    },
  };
}
