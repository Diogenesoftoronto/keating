/**
 * Reads what a forge knows about one place in a repository: the changes to one
 * file, what was said about one of them, and what was asked for in the sessions
 * recorded behind them. A visitor may ask GitHub's API only sixty questions an
 * hour, so each method says what it costs, and nothing is asked before a method
 * is called.
 */
import { checkpointIds, ENTIRE_SETTINGS, readSessions, recordsHome, type AskedSession, type CheckpointPlace, type ReadRecordFile } from "../entire.js";
import type { LocatedRepo } from "../forge.js";
import { createGitHubAsk, gitHubCommit, gitHubDiscussion, notUnderstood, type GitHubCommit } from "../github-history.js";
import { createGitHubSource } from "../github.js";
import { ask, encodePath, isObject, once, readBytes, type FetchLike, type FetchResponse } from "../http.js";
import { isMissing } from "../servers.js";
import { isSafeRepoPath, RepoSourceError, type RepoChange } from "../source.js";
import { homeOf, numbersIn, readMessage } from "../story/messages.js";
import type { HistoryCommit, HistoryDiscussion } from "../story-types.js";
import { createRadicleWhyReader } from "./radicle.js";
import { createTangledWhyReader } from "./tangled.js";

/** A commit, with the one it was made on top of. */
export type WhyCommit = GitHubCommit;

export interface FileCommits {
  /** Newest first. GitHub sends a hundred at a time. */
  commits: WhyCommit[];
  /**
   * How many pages of them there are. The last one holds the first change to the file. A forge that does not say
   * how many answers with one more than the page that was asked for, as long as there may be more.
   */
  pages: number;
}

/** What was said about a change. */
export interface Discussion {
  /** The pull request that brought it in. */
  pull: HistoryDiscussion | null;
  /** The issues it settles, as far as they were read. */
  issues: HistoryDiscussion[];
}

/** Every method rejects with a `RepoSourceError`, or with the signal's own reason. */
export interface WhyReader {
  /** Whom it asks: "GitHub". */
  forge: string;
  /** How many questions that answers in an hour. Absent where there is no such limit. */
  hourly?: number;
  /** The most versions of a file to read for one question about some of its lines, where the usual sixty would be too much for a small server. */
  versions?: number;
  /** The commits that changed one file, up to `sha`. One question. `known` are those on the pages before, newest first: a forge that does not number its pages goes on from there. */
  commits(path: string, sha: string, options?: { page?: number; known?: readonly WhyCommit[]; signal?: AbortSignal }): Promise<FileCommits>;
  /**
   * The commit that gave a file its name, for a forge whose lists have to be walked from one change to the one before. It is looked for by halves,
   * so that nobody waits for everything in between. `known` as in `commits`. Null when a sensible number of questions did not find it.
   */
  first?(path: string, sha: string, options?: { known?: readonly WhyCommit[]; signal?: AbortSignal }): Promise<WhyCommit | null>;
  /** What a file was called before a commit gave it its name, or null when it was new then. One question, and more only for a commit that changed over 300 files. */
  nameBefore(path: string, sha: string, signal?: AbortSignal): Promise<string | null>;
  /** The file as a commit left it; null when it was not there. Not counted against any limit. */
  text(path: string, sha: string, signal?: AbortSignal): Promise<string | null>;
  /** The pull request that brought a commit in, and the first issue it settles. At most two questions, and often one. */
  discussion(commit: Pick<HistoryCommit, "sha" | "message">, signal?: AbortSignal): Promise<Discussion>;
  /** The issues that a text says it settles, the first one or two. One question each. */
  issues(text: string, signal?: AbortSignal): Promise<HistoryDiscussion[]>;
  /** What was asked for behind some commits. Not counted against any limit, and nothing is read when no commit names a record. */
  sessions(commits: ReadonlyArray<Pick<HistoryCommit, "sha" | "message" | "date">>, signal?: AbortSignal): Promise<AskedSession[]>;
}

export interface WhyReaderOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchFile;
  /** Raises GitHub's limit. Sent to api.github.com only. */
  token?: string;
}

/** `FetchLike` that can also ask for the size of a file alone. */
export type FetchFile = FetchLike;

/** A reader for a repository, or null when it is on no forge that could be asked. */
export function createWhyReader({ kind, owner, name, id, host }: Pick<LocatedRepo, "kind" | "owner" | "name" | "id" | "host">, { token, ...options }: WhyReaderOptions = {}): WhyReader | null {
  if (kind === "github" && owner !== null) return createGitHubWhyReader({ owner, repo: name }, { ...options, ...(token ? { token } : {}) });
  // The token is GitHub's and goes nowhere else.
  if (kind === "tangled" && id !== undefined) return createTangledWhyReader({ id, name: owner === null ? name : `${owner}/${name}` }, options);
  if (kind === "radicle" && id !== undefined) return createRadicleWhyReader({ id, name, ...(host ? { host } : {}) }, options);
  return null;
}

/** Commits of one change whose records are looked at. Each takes a few small files. */
const MOST_COMMITS = 12;

/**
 * Reads what else tells why a change under review was made, beside the words of its author: the pull request behind a commit, the issue it
 * settles, and what was asked for. At most two questions, and none for what is `known`. One can fail without the other, and `failure` says why
 * there is no discussion.
 */
export async function readEvidence(
  { kind, title, body, to, commits = [] }: RepoChange, reader: Pick<WhyReader, "discussion" | "issues" | "sessions">, known: { sessions?: AskedSession[]; discussion?: Discussion } = {}, signal?: AbortSignal,
): Promise<{ sessions?: AskedSession[]; discussion?: Discussion; failure?: unknown }> {
  const said = [title, body ?? "", ...commits.map(({ message }) => message)].join("\n\n");
  const [discussion, sessions] = await Promise.allSettled([
    known.discussion ?? (kind === "commit" ? reader.discussion({ sha: to, message: commits[0]?.message ?? said }, signal) : reader.issues(said, signal).then((issues) => ({ pull: null, issues }))),
    known.sessions ?? reader.sessions(commits.slice(-MOST_COMMITS), signal),
  ]);
  return { ...(discussion.status === "fulfilled" ? { discussion: discussion.value } : { failure: discussion.reason }), ...(sessions.status === "fulfilled" ? { sessions: sessions.value } : {}) };
}

interface GitHubPlace {
  owner: string;
  repo: string;
}

/** How many lists of 300 files are gone through for one name. A commit that changed more than that says little about any of them. */
const MOST_LISTS = 4;

/** What GitHub answers in an hour, to a visitor and to somebody who has signed in. */
const HOURLY = { visitor: 60, known: 5_000 };

const RAW = "https://raw.githubusercontent.com";
const RAW_HOST = { who: "GitHub", host: "raw.githubusercontent.com" };

export function createGitHubWhyReader({ owner, repo }: GitHubPlace, { fetch: send = (url, init) => fetch(url, init), token }: WhyReaderOptions = {}): WhyReader {
  const gitHub = createGitHubAsk({ fetch: send, ...(token ? { token } : {}) });
  const repository = `repos/${owner}/${repo}`;
  const home = homeOf({ kind: "github", owner, name: repo });
  const { read, addressOf } = createRecordReader({ owner, repo }, send);

  const discussion = async (number: string, signal?: AbortSignal) => {
    const reply = await gitHub(`${repository}/issues/${number}`, signal);
    return reply && gitHubDiscussion(reply.value);
  };
  /** Merged pull requests that hold a commit, from a search. Searches have a limit of their own, ten a minute, so the sixty questions are left alone. */
  const searched = async (sha: string, signal?: AbortSignal): Promise<HistoryDiscussion[]> => {
    const reply = await gitHub(`search/issues?q=${encodeURIComponent(`repo:${owner}/${repo} type:pr is:merged ${sha}`)}`, signal).catch((error: unknown) => {
      if (error instanceof RepoSourceError && error.detail.code === "rate_limited") return null;
      throw error;
    });
    return isObject(reply?.value) && Array.isArray(reply.value.items) ? reply.value.items.flatMap((item) => gitHubDiscussion(item) ?? []) : [];
  };
  const pullOf = async ({ sha, message }: Pick<HistoryCommit, "sha" | "message">, signal?: AbortSignal): Promise<HistoryDiscussion | null> => {
    const number = readMessage(message).pull;
    if (number !== null) {
      const named = (await searched(sha, signal)).find((one) => String(one.number) === number) ?? await discussion(number, signal);
      return named?.kind === "pull" ? named : null;
    }
    // A search also finds whoever only mentions the commit, so without a number to check it by, this has to be asked exactly.
    const reply = await gitHub(`${repository}/commits/${sha}/pulls?per_page=10`, signal);
    const found = Array.isArray(reply?.value) ? reply.value.flatMap((pull) => gitHubDiscussion(pull) ?? []).filter(({ state }) => state === "merged") : [];
    return found.sort((a, b) => a.closedAt! < b.closedAt! ? -1 : 1)[0] ?? null;
  };
  const issues: WhyReader["issues"] = async (text, signal) => {
    const found = await Promise.all(numbersIn(text, home).closes.slice(0, 2).map((number) => discussion(number, signal)));
    return found.filter((one) => one?.kind === "issue") as HistoryDiscussion[];
  };

  return {
    forge: "GitHub",
    hourly: token ? HOURLY.known : HOURLY.visitor,
    issues,
    async commits(path, sha, { page = 1, signal } = {}) {
      const reply = await gitHub(`${repository}/commits?sha=${encodeURIComponent(sha)}&path=${encodeURIComponent(path)}&per_page=100${page > 1 ? `&page=${page}` : ""}`, signal);
      if (!reply) throw new RepoSourceError({ code: "not_found", what: "ref" }, `${owner}/${repo} has no commit ${sha.slice(0, 7)}.`);
      if (!Array.isArray(reply.value)) throw notUnderstood("the commit list");
      return { commits: reply.value.flatMap((commit) => gitHubCommit(commit) ?? []), pages: reply.pages };
    },
    async nameBefore(path, sha, signal) {
      for (let page = 1, pages = 1; page <= Math.min(pages, MOST_LISTS); page += 1) {
        const reply = await gitHub(`${repository}/commits/${sha}${page > 1 ? `?page=${page}` : ""}`, signal);
        if (!isObject(reply?.value) || !Array.isArray(reply.value.files)) throw notUnderstood("the files of a commit");
        const file: unknown = reply.value.files.find((one) => isObject(one) && one.filename === path);
        if (isObject(file)) return file.status === "renamed" && isSafeRepoPath(file.previous_filename) ? file.previous_filename : null;
        pages = reply.pages;
      }
      return null;
    },
    async text(path, sha, signal) {
      return createGitHubSource({ owner, repo, ref: sha }, { fetch: send }).readText(path, signal).catch((error: unknown) => {
        if (isMissing(error, "path")) return null;
        throw error;
      });
    },
    async discussion(commit, signal) {
      const pull = await pullOf(commit, signal);
      // One issue is enough to say what the trouble was.
      const [first] = numbersIn(`${pull ? `${pull.title}\n${pull.body}\n` : ""}${commit.message}`, home).closes;
      const issue = first ? await discussion(first, signal) : null;
      return { pull, issues: issue?.kind === "issue" ? [issue] : [] };
    },
    sessions: async (commits, signal) => commits.some(({ message }) => checkpointIds(message).length)
      ? readSessions(commits, read, { address: ({ place }, { folder }) => addressOf(place, folder), ...(signal ? { signal } : {}) }) : [],
  };
}

/** Reads recorded sessions from GitHub's file host, which serves any ref of a public repository. */
function createRecordReader(code: GitHubPlace, send: FetchFile): { read: ReadRecordFile; addressOf: (place: CheckpointPlace, folder: string) => string | null } {
  const get = (address: string, init: { method?: "HEAD"; range: string }, signal?: AbortSignal) => {
    const { method, range } = init;
    const partly: FetchLike = (url, given) => send(url, { ...given, ...(method ? { method } : {}), headers: { Range: range } });
    return ask(partly, `${RAW}/${address}`, { ...RAW_HOST, retries: [250], ...(signal ? { signal } : {}) });
  };
  /** The end of a file, or all of a short one. A page cannot ask for "the last part" without asking the host for permission first, so a long file is measured. */
  const tail = async (address: string, last: number, signal?: AbortSignal): Promise<{ text: string; cut?: true } | null> => {
    const textIn = async (reply: FetchResponse) => new TextDecoder().decode(await readBytes(reply, { ...RAW_HOST, ...(signal ? { signal } : {}) }));
    const response = await get(address, { range: `bytes=0-${last - 1}` }, signal);
    // An empty file has no first byte to give.
    if (response.status === 416) return { text: "" };
    if (response.status === 404) return null;
    if (!response.ok) throw new RepoSourceError({ code: "network", status: response.status }, `GitHub did not serve a recorded session (${response.status}).`);
    const text = await textIn(response);
    if (new TextEncoder().encode(text).length < last) return { text };
    const size = Number((await get(address, { method: "HEAD", range: "bytes=0-" }, signal)).headers.get("content-length") ?? NaN);
    if (!(size > last)) return { text };
    const end = await get(address, { range: `bytes=${size - last}-` }, signal);
    return end.ok ? { text: await textIn(end), cut: true } : null;
  };

  /** Records can be kept in a repository of their own. The settings that say so are read once, and only after a commit has named a record. */
  const homes = once(async (signal): Promise<GitHubPlace[]> => {
    const settings = await tail(`${code.owner}/${code.repo}/HEAD/${ENTIRE_SETTINGS}`, 64 * 1024, signal);
    const apart = settings && recordsHome(settings.text);
    return apart?.provider === "github" ? [{ owner: apart.owner, repo: apart.repo }, code] : [code];
  });
  const homeOf = new Map<string, GitHubPlace>();
  const fileIn = ({ owner, repo }: GitHubPlace, ref: string, path: string) => `${owner}/${repo}/${ref}/${encodePath(path)}`;
  const keyOf = (ref: string, path: string) => `${ref}:${path.replace(/(?:\d{1,3}\/)?[^/]+$/, "")}`;
  return {
    async read(ref, path, { last, signal }) {
      const known = homeOf.get(keyOf(ref, path));
      for (const home of known ? [known] : await homes(signal)) {
        const file = await tail(fileIn(home, ref, path), last, signal);
        if (file) { homeOf.set(keyOf(ref, path), home); return file; }
      }
      return null;
    },
    addressOf({ ref, folder }, session) {
      const path = `${folder ? `${folder}/` : ""}${session}/prompt.txt`;
      const home = homeOf.get(keyOf(ref, path));
      if (!home) return null;
      const branch = /^refs\/heads\/(.+)$/.exec(ref)?.[1];
      return branch ? `https://github.com/${fileIn(home, `blob/${branch}`, path)}` : `${RAW}/${fileIn(home, ref, path)}`;
    },
  };
}
