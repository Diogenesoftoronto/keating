/**
 * Asking Tangled about one repository. Its source, the reader of its past and
 * the note beside a file all go through here. Tangled's public API keeps a copy
 * of what is on every knot and is made for programs to read. A knot, the server
 * that holds a repository, can be somebody's own small machine.
 */
import type { SentCommit } from "./forge-diff.js";
import { ask, isObject, isoTime, readBytes, readRefusal, textOf, type FetchLike, type FetchResponse, type Json } from "./http.js";
import { cleanWords } from "./plain.js";
import { isDid, isTangledHandle } from "./ref.js";
import { commitId, notUnderstood, type Server } from "./servers.js";
import { RepoSourceError, type RepoCommit } from "./source.js";
import { plainLine, plainName } from "./story/text.js";

/** A server and the names of its methods. A knot has them under `org.tangled.git`. */
export interface GitServer extends Server {
  methods: { commits: string; archive: string; file: string };
  /** What the history method calls the commit to start at. */
  at: "ranges" | "ref";
}

export const TANGLED: GitServer = {
  who: "Tangled", host: "api.tangled.org", at: "ranges",
  methods: { commits: "org.tangled.temp.git.listCommitsByRef", archive: "org.tangled.temp.git.getArchive", file: "org.tangled.temp.git.getBlob" },
};

export const knotAt = (host: string): GitServer => ({
  who: `The knot ${host}`, host, at: "ref",
  methods: { commits: "org.tangled.git.listCommits", archive: "org.tangled.git.getArchive", file: "org.tangled.git.getBlob" },
});

export type Missing = "repository" | "ref" | "path";

const MISSING: Readonly<Record<string, Missing>> = {
  RecordNotFound: "repository", RepoNotFound: "repository", RefNotFound: "ref", RevisionNotFound: "ref", TicketNotFound: "ref",
  FileNotFound: "path", EntryNotFound: "path", PathNotFound: "path",
};

export type TangledCommit = RepoCommit & { body: string | null; sent: SentCommit };

/** A commit from either server. The API writes its id as `oid` and names its parents; a knot writes `hash` and does not. */
function parseCommit(value: unknown, server: Server): TangledCommit {
  const sha = isObject(value) ? commitId(value.oid ?? value.hash) : null;
  if (!isObject(value) || !sha) throw notUnderstood("a commit", server);
  const message = typeof value.message === "string" ? value.message : "";
  const [subject = "", ...rest] = message.split("\n");
  const person = (sent: unknown) => isObject(sent) ? { name: sent.name, email: sent.email, date: sent.when } : {} as Json;
  const [author, committer] = [person(value.author), person(value.committer)];
  return {
    sha, subject: plainLine(subject), body: textOf(cleanWords(rest.join("\n"))), author: plainName(author.name), date: isoTime(committer.date) ?? isoTime(author.date),
    sent: { sha, message, author, committer, parents: (Array.isArray(value.parents) ? value.parents : []).flatMap((parent) => commitId(parent) ?? []) },
  };
}

export const handleOf = (handle: unknown): string | null => typeof handle === "string" && isTangledHandle(handle) ? handle.toLowerCase() : null;

export interface LogRequest {
  /** A commit, or HEAD. */
  at: string;
  limit: number;
  /** Commits to pass over first. */
  skip?: number;
  /** Only commits that changed this file. The API looks for a second and sends what it has found by then, so a short list can have more after it. */
  path?: string;
}

export interface TangledServers {
  /** How to say that there is no such repository. */
  noRepository: string;
  /** One question. `missing` is what an answer of "not found" is about when the server does not say, and `said` how to put it. */
  get(server: Server, method: string, params: Readonly<Record<string, string | number>>, missing: Missing, said: string, signal?: AbortSignal): Promise<FetchResponse>;
  json(...request: Parameters<TangledServers["get"]>): Promise<Json>;
  /**
   * A question to the API together with the accounts in its reply and what
   * people reacted with: one question, where asking for every account by itself
   * would take one for each person. `from` is where such a reply names accounts.
   */
  enriched(method: string, params: Json, from: string, said: string, signal?: AbortSignal): Promise<Enriched>;
  account(identifier: string, signal?: AbortSignal): Promise<{ did: string; handle: string | null; pds: string | null }>;
  /** The record of a repository by its own DID. */
  repository(id: string, signal?: AbortSignal): Promise<Json>;
  /** Commits of the repository `id`, newest first. */
  log(server: GitServer, id: string, request: LogRequest, signal?: AbortSignal): Promise<TangledCommit[]>;
}

export interface Enriched {
  output: Json;
  /** The handle of each account in the reply that has one, by its DID. */
  handles: ReadonlyMap<string, string>;
  /** The reactions to each record in the reply, by its address: how many people chose each. */
  reactions: ReadonlyMap<string, Readonly<Record<string, number>>>;
}

const IDENTITY = "blue.microcosm.identity.resolveMiniDoc";
const REACTIONS = "org.tangled.query.enrichResponse#reactions";

/** `label` is what to call the repository in a message. Nothing is asked until a method is called. */
export function createTangledServers(label: string, send: FetchLike = (url, init) => fetch(url, init)): TangledServers {
  const noRepository = `Tangled has no repository at ${label}, or it is private.`;
  const nothing: Readonly<Record<Missing, string>> = { repository: noRepository, ref: `${label} has no such branch, tag or commit.`, path: `${label} has no such file or folder at this commit.` };

  const request = async (server: Server, url: string, body: string | undefined, missing: Missing, said: string, signal?: AbortSignal): Promise<FetchResponse> => {
    const response = await ask(send, url, { ...server, signal, ...(server.host === TANGLED.host ? {} : { redirect: "error" }), ...(body === undefined ? {} : { body }) });
    if (response.ok) return response;
    const { status } = response;
    const why = await readRefusal(response, { ...server, signal });
    let error = "";
    try { error = String((JSON.parse(why) as Json).error); } catch { /* Not every refusal comes with a reason. */ }
    if (error.endsWith("TooLarge") || status === 413) throw new RepoSourceError({ code: "too_large" }, `${label} is too large to download into a page.`);
    if (status === 401 || status === 403 || status === 451) throw new RepoSourceError({ code: "forbidden" }, `${server.who} does not allow reading ${label}.`);
    if (status === 404 || status === 400) {
      const what = Object.hasOwn(MISSING, error) ? MISSING[error]! : missing;
      throw new RepoSourceError({ code: "not_found", what }, what === missing ? said : nothing[what]);
    }
    throw new RepoSourceError({ code: "network", status, host: server.host }, `${server.who} answered with an unexpected status (${status}).`);
  };
  const parsed = async (response: FetchResponse, server: Server, signal?: AbortSignal): Promise<Json> => {
    let value: unknown;
    try { value = JSON.parse(new TextDecoder().decode(await readBytes(response, { ...server, signal }))); } catch (error) {
      if (error instanceof RepoSourceError || signal?.aborted) throw error;
    }
    if (!isObject(value)) throw notUnderstood("a reply", server);
    return value;
  };
  const get: TangledServers["get"] = (server, method, params, missing, said, signal) => {
    const query = Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
    return request(server, `https://${server.host}/xrpc/${method}?${query}`, undefined, missing, said, signal);
  };
  const json: TangledServers["json"] = async (...asked) => parsed(await get(...asked), asked[0], asked[5]);

  return {
    noRepository, get, json,
    async enriched(method, params, from, said, signal) {
      const body = JSON.stringify({ xrpc: method, params, enrich: [{ source: from, type: IDENTITY }, { source: "org.tangled.feed.reaction:subject", type: REACTIONS }] });
      const { output, data } = await parsed(await request(TANGLED, `https://${TANGLED.host}/xrpc/org.tangled.query.enrichResponse`, body, "ref", said, signal), TANGLED, signal);
      if (!isObject(output)) throw notUnderstood("a reply", TANGLED);
      const [handles, reactions] = [new Map<string, string>(), new Map<string, Record<string, number>>()];
      for (const [key, sources] of Object.entries(isObject(data) ? data : {})) for (const found of Object.values(isObject(sources) ? sources : {})) {
        if (!isObject(found)) continue;
        const [person, liked] = [found[IDENTITY], found[REACTIONS]];
        const handle = isObject(person) ? handleOf(person.handle) : null;
        if (handle && isDid(key)) handles.set(key, handle);
        if (isObject(liked) && Array.isArray(liked.reactions)) reactions.set(key, Object.fromEntries(liked.reactions.flatMap((one) => isObject(one) && typeof one.reaction === "string" && Number.isSafeInteger(one.count) ? [[one.reaction, one.count as number]] : [])));
      }
      return { output, handles, reactions };
    },
    async account(identifier, signal) {
      const { did, handle, pds } = await json(TANGLED, IDENTITY, { identifier }, "repository", `Nobody on Tangled is called ${identifier}.`, signal);
      if (typeof did !== "string" || !isDid(did)) throw notUnderstood("an account", TANGLED);
      return { did, handle: handleOf(handle), pds: typeof pds === "string" ? pds : null };
    },
    repository: (id, signal) => json(TANGLED, "org.tangled.repo.getRepoByRepoDid", { repoDid: id }, "repository", noRepository, signal),
    async log(server, id, { at, limit, skip = 0, path = "" }, signal) {
      const said = at === "HEAD" ? `${label} has no commits yet.` : `${label} has nothing named ${at}.`;
      const { commits } = await json(server, server.methods.commits, { repo: id, [server.at]: at, limit, ...(skip ? { skip } : {}), ...(path ? { path } : {}) }, "ref", said, signal);
      if (!Array.isArray(commits)) throw notUnderstood("the commit list", server);
      if (!commits.length && !path && !skip) throw new RepoSourceError({ code: "not_found", what: "ref" }, said);
      return commits.map((commit) => parseCommit(commit, server));
    },
  };
}
