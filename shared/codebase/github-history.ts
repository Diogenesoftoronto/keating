/**
 * What GitHub knows about a repository's past, in the shapes a story and a note
 * are made from: commits, issues and pull requests. Text and names are cleaned
 * here, so that no e-mail address or key travels any further.
 */
import { ask, isObject, isoTime, readBytes, readRefusal, textOf, type FetchLike, type FetchResponse } from "./http.js";
import { cleanWords } from "./plain.js";
import { commitId } from "./servers.js";
import { RepoSourceError } from "./source.js";
import { agentAt } from "./story/accounts.js";
import type { HistoryCommit, HistoryDiscussion } from "./story-types.js";
import { MAX_READ, plainLine, plainName, webAddress } from "./story/text.js";

const API = "https://api.github.com";
export const GITHUB = { who: "GitHub", host: "api.github.com" };
export const RETRY_DELAYS_MS = [250, 1000];
/** A hundred commits with their signatures take about half a megabyte. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024;

export interface GitHubAskOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
  /** Raises the limit of sixty questions an hour. Sent to api.github.com only. */
  token?: string;
}

export interface GitHubReply {
  /** The parsed reply, or its text when a patch was asked for. */
  value: unknown;
  /** How many pages the whole list has. */
  pages: number;
}

export interface GitHubWant {
  /** Ask for a commit or a comparison as a series of patches: the message and the changes of every commit in it. */
  patch?: true;
  /** Most bytes to take, for a reply that is known to be long. */
  limit?: number;
}

/**
 * Asks GitHub's API one question, such as `repos/pallets/click/issues/12`.
 * Resolves with null when GitHub has nothing there, and rejects with a
 * `RepoSourceError` that says when to ask again once the limit is used up.
 */
export type GitHubAsk = (path: string, signal?: AbortSignal, want?: GitHubWant) => Promise<GitHubReply | null>;

/** The error for a limit that is used up, from the headers that say when it returns; null for any other answer. */
async function usedUp(response: FetchResponse, authenticated: boolean, signal?: AbortSignal): Promise<RepoSourceError | null> {
  const { status, headers } = response;
  if (status !== 429 && status !== 403) return null;
  const wait = headers.get("retry-after");
  if (wait === null && headers.get("x-ratelimit-remaining") !== "0") {
    // Too many questions at once, which GitHub may say in its words alone. The hour is not used up then: it asks for a minute's rest.
    if (status === 403 && !/rate limit|abuse detection/i.test(await readRefusal(response, { ...GITHUB, ...(signal ? { signal } : {}) }))) return null;
    return new RepoSourceError({ code: "rate_limited", resetAt: Date.now() + 60_000, authenticated }, "GitHub is asking visitors to slow down.");
  }
  const reset = Number(headers.get("x-ratelimit-reset") ?? NaN);
  const resetAt = wait !== null && Number.isFinite(Number(wait)) ? Date.now() + Number(wait) * 1000 : reset > 0 ? reset * 1000 : null;
  // Searches have a limit of their own, which returns within a minute.
  const what = headers.get("x-ratelimit-resource") === "search" ? "GitHub's limit on searches" : "GitHub's request limit";
  return new RepoSourceError({ code: "rate_limited", resetAt, authenticated }, `${what} for ${authenticated ? "this token" : "visitors without a token"} is used up for now.`);
}

/** A `fetch` for the API: signed, with the kind of answer that is wanted, and with an error for a limit that is used up. */
export function signedFetch(send: FetchLike, token?: string): (accept: string) => FetchLike {
  const key = token?.trim();
  return (accept) => async (url, init) => {
    const response = await send(url, { ...init, headers: { Accept: accept, ...(key ? { Authorization: `Bearer ${key}` } : {}) } });
    const failure = await usedUp(response, Boolean(key), init?.signal);
    if (failure) throw failure;
    return response;
  };
}

export function createGitHubAsk({ fetch: send = (url, init) => fetch(url, init), token }: GitHubAskOptions = {}): GitHubAsk {
  const signed = signedFetch(send, token);
  return async (path, signal, { patch, limit = MAX_REPLY_BYTES } = {}) => {
    const response = await ask(signed(patch ? "application/vnd.github.patch" : "application/vnd.github+json"), `${API}/${path}`, { ...GITHUB, retries: RETRY_DELAYS_MS, ...(signal ? { signal } : {}) });
    const { status } = response;
    if (status === 404 || status === 410 || status === 422) return null;
    if (status === 401) throw new RepoSourceError({ code: "forbidden" }, "GitHub did not accept the access token.");
    if (status === 403 || status === 451) throw new RepoSourceError({ code: "forbidden" }, "GitHub does not allow reading this.");
    if (!response.ok) throw new RepoSourceError({ code: "network", status }, `GitHub answered with an unexpected status (${status}).`);
    const body = new TextDecoder().decode(await readBytes(response, { ...GITHUB, limit, ...(signal ? { signal } : {}) }));
    if (patch) return { value: body, pages: 1 };
    try { return { value: JSON.parse(body) as unknown, pages: pagesIn(response.headers.get("link")) }; } catch { throw notUnderstood("a reply"); }
  };
}

export const notUnderstood = (what: string) => new RepoSourceError({ code: "invalid_response" }, `GitHub sent ${what} in a form this version does not understand.`);

/** The number of the last page, from the header that links to it. The last page itself links only to the one before. */
function pagesIn(link: string | null): number {
  const page = (rel: string) => Number(new RegExp(`[?&]page=(\\d{1,6})[^<>]*>;\\s*rel="${rel}"`).exec(link ?? "")?.[1] ?? 0);
  return page("last") || page("prev") + 1;
}

/** A commit as GitHub lists it, with what it was made on top of. */
export interface GitHubCommit extends HistoryCommit {
  /** Id of its first parent; null for the first commit of a repository. */
  parent: string | null;
}

const DAY = 86_400_000;

/** Reads an entry of a commit list. Null for anything else. */
export function gitHubCommit(value: unknown): GitHubCommit | null {
  const sha = isObject(value) ? commitId(value.sha) : null;
  if (!isObject(value) || !sha || !isObject(value.commit)) return null;
  const { message, author, committer } = value.commit;
  const raw = typeof message === "string" ? message.slice(0, MAX_READ) : "";
  const made = personOf(author, value.author);
  const applied = personOf(committer, value.committer);
  const [written, committed] = [author, committer].map((person) => isObject(person) ? isoTime(person.date) : null);
  // The author's time is when the work was done, unless a wrong clock puts it after the commit.
  const date = written && !(committed && Date.parse(written) > Date.parse(committed) + DAY) ? written : committed;
  if (!date) return null;
  const parents = (Array.isArray(value.parents) ? value.parents : []).flatMap((parent) => isObject(parent) ? commitId(parent.sha) ?? [] : []);
  const url = typeof value.html_url === "string" ? webAddress(value.html_url) : null;
  return {
    sha, message: cleanWords(raw).trimEnd(), author: made.name || made.handle || "", handle: made.handle, coAuthors: coAuthorsIn(raw), date, parents: parents.length, parent: parents[0] ?? null,
    ...(url ? { url } : {}),
    // GitHub itself commits what is merged on its pages, which says nothing about a person.
    ...(applied.name && applied.name !== made.name && applied.handle !== "web-flow" && !/^GitHub$/i.test(applied.name) && (applied.handle === null || applied.handle !== made.handle) ? { appliedBy: applied.name } : {}),
  };
}

/** Whoever a commit names, by the name in the commit and the account GitHub knows for its address. */
function personOf(person: unknown, account: unknown): { name: string; handle: string | null } {
  const agent = isObject(person) && typeof person.email === "string" ? agentAt(person.email.trim().toLowerCase()) : null;
  if (agent) return { name: agent, handle: null };
  return { name: (isObject(person) ? plainName(person.name) : null) ?? "", handle: isObject(account) ? handleOf(account.login) : null };
}

const handleOf = (login: unknown): string | null => typeof login === "string" && /^[\w.-]{1,60}(?:\[bot\])?$/.test(login) ? login : null;

function coAuthorsIn(message: string): string[] {
  const found = [...message.matchAll(/^[ \t]*co-authored-by:[ \t]*([^<\n]{0,200})<([^<>\n]{0,320})>/gim)].slice(0, 50);
  return [...new Set(found.map(([, name, address]) => agentAt(address!.trim().toLowerCase()) ?? plainLine(name!, 100)).filter(Boolean))];
}

/** Reads an issue or a pull request, from a list, a search, or its own address. Null for anything else. */
export function gitHubDiscussion(value: unknown): HistoryDiscussion | null {
  if (!isObject(value) || !Number.isSafeInteger(value.number)) return null;
  const pull = isObject(value.pull_request) ? value.pull_request : "merged_at" in value ? value : null;
  const [openedAt, closed, mergedAt] = [isoTime(value.created_at), isoTime(value.closed_at), pull ? isoTime(pull.merged_at) : null];
  const url = typeof value.html_url === "string" ? webAddress(value.html_url) : null;
  if (!openedAt || !url) return null;
  const reactions = isObject(value.reactions) ? value.reactions : {};
  const mergeCommit = mergedAt ? commitId(value.merge_commit_sha) : null;
  return {
    kind: pull ? "pull" : "issue", number: value.number as number, title: plainLine(textOf(value.title) ?? ""), body: cleanWords((textOf(value.body) ?? "").slice(0, MAX_READ)),
    author: isObject(value.user) ? handleOf(value.user.login) : null, url, openedAt, closedAt: mergedAt ?? closed, state: mergedAt ? "merged" : value.state === "open" ? "open" : "closed",
    labels: (Array.isArray(value.labels) ? value.labels : []).flatMap((label) => textOf(isObject(label) ? label.name : label) ?? []).slice(0, 20).map((label) => plainLine(label, 60)),
    comments: Number(value.comments) || 0, support: ["+1", "heart", "hooray", "rocket"].reduce((sum, name) => sum + (Number(reactions[name]) || 0), 0),
    ...(mergeCommit ? { mergeCommit } : {}),
  };
}
