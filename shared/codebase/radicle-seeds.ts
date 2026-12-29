/**
 * Asking Radicle's public seeds about one repository. Its source, the reader of
 * its past and the note beside a file all go through here, so that each of them
 * moves on to the next seed when one is behind, busy or gone.
 */
import type { SentCommit } from "./forge-diff.js";
import { ask, isObject, isoTime, readBytes, textOf, type FetchLike, type FetchResponse, type Json } from "./http.js";
import { cleanWords } from "./plain.js";
import { commitId, inTurn, isMissing, notUnderstood, type Server } from "./servers.js";
import { RepoSourceError, type RepoCommit } from "./source.js";
import { plainLine, plainName } from "./story/text.js";

/** Public seeds that hold most public repositories. Two operators, so that one of them being down is not the end. */
export const RADICLE_SEEDS = ["oak.radicle.garden", "seed.radicle.xyz"] as const;

const seedNamed = (host: string): Server => ({ who: `The Radicle seed ${host}`, host });

export type SeedCommit = RepoCommit & { body: string | null; sent: SentCommit };

export function parseCommit(value: unknown, seed: Server): SeedCommit {
  const sha = isObject(value) ? commitId(value.id) : null;
  if (!isObject(value) || !sha) throw notUnderstood("a commit", seed);
  const person = (sent: unknown) => isObject(sent) ? { name: sent.name, email: sent.email, date: sent.time } : {} as Json;
  const [author, committer] = [person(value.author), person(value.committer)];
  const subject = textOf(value.summary) ?? "";
  const { message, body } = joined(subject, textOf(value.description));
  return {
    sha, subject: plainLine(subject), body: textOf(cleanWords(body ?? "")), author: plainName(author.name), date: isoTime(committer.date),
    sent: { sha, message, author, committer, parents: (Array.isArray(value.parents) ? value.parents : []).flatMap((parent) => commitId(parent) ?? []) },
  };
}

/** A commit message from the two parts a seed makes of it. The summary is the first paragraph on one line; when that had several, the description is the whole message. */
function joined(summary: string, description: string | null): { message: string; body: string | null } {
  const [opening = "", ...rest] = (description ?? "").split(/\n[^\S\n]*\n/);
  const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  if (description && opening.includes("\n") && onOneLine(opening) === onOneLine(summary)) return { message: description, body: textOf(rest.join("\n\n")) };
  return { message: [summary, description].filter(Boolean).join("\n\n"), body: description };
}

/** The key someone signs with, which is all that Radicle knows them by for certain. */
export function keyOf(person: unknown): string | null {
  return isObject(person) && typeof person.id === "string" ? /^did:key:(z[1-9A-HJ-NP-Za-km-z]{20,100})$/.exec(person.id)?.[1] ?? null : null;
}

/** What to call someone: the alias they chose or, without one, the start of their key, said to be an id. An alias has no spaces in it, so nobody can take such a name. */
export function nameOf(person: unknown): string | null {
  const alias = isObject(person) && typeof person.alias === "string" ? plainLine(person.alias, 60) : "";
  const key = keyOf(person);
  return alias || (key && shortId(key));
}

export const shortId = (key: string) => `id ${key.slice(0, 12)}`;

export interface SeedProject {
  name: string;
  description: string | null;
  defaultBranch: string | null;
  head: string;
  /** Its branches and tags by their full names, as the seed sent them. */
  branches: Json;
  tags: Json;
  /** The people who decide together what the repository is, as the seed sent them. */
  delegates: Json[];
  /** How many there are, open or not; null when the seed does not count them. */
  issues: number | null;
  patches: number | null;
}

type Missing = "repository" | "ref" | "path";

export interface Seeds {
  /** Every seed that is asked. */
  hosts: readonly string[];
  /** The repository's name once a seed has told it; until then its id. */
  readonly name: string;
  /** Puts a question to one seed after another until one of them can answer it. */
  ask<T>(work: (seed: Server) => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** One GET. `what` is what a seed that answers "not found" is missing, and `said` how to put it. */
  get(seed: Server, path: string, what: Missing, said: string, signal?: AbortSignal): Promise<FetchResponse>;
  /** The parsed reply of the API about this repository. */
  json(seed: Server, path: string, what: Missing, said: string, signal?: AbortSignal): Promise<unknown>;
  project(seed: Server, signal?: AbortSignal): Promise<SeedProject>;
  /** The commits up to `sha`, newest first, a page at a time. */
  log(seed: Server, sha: string, limit: number, page?: number, signal?: AbortSignal): Promise<SeedCommit[]>;
  /** Seeds give one and the same answer for a file they lack and for a repository they lack. Only the first says anything about the repository. */
  certain<T>(seed: Server, work: Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** Nothing is asked until a method is called. `host` names a seed to ask first, and `name` is what to call the repository until a seed has told it. */
export function createSeeds(id: string, host: string | undefined, send: FetchLike = (url, init) => fetch(url, init), name = id): Seeds {
  const hosts = [...new Set([...(host ? [host.toLowerCase()] : []), ...RADICLE_SEEDS])];
  const turn = inTurn(hosts.map(seedNamed));
  let label = name;

  const get: Seeds["get"] = async (seed, path, what, said, signal) => {
    const response = await ask(send, `https://${seed.host}${path}`, { ...seed, signal, redirect: "error" });
    if (response.ok) return response;
    const { status } = response;
    if (status === 404 || status === 400) throw new RepoSourceError({ code: "not_found", what }, said);
    if (status === 413) throw new RepoSourceError({ code: "too_large" }, `${label} is too large to download into a page.`);
    if (status === 401 || status === 403 || status === 451) throw new RepoSourceError({ code: "forbidden" }, `${seed.who} does not allow reading ${label}.`);
    throw new RepoSourceError({ code: "network", status, host: seed.host }, `${seed.who} answered with an unexpected status (${status}).`);
  };
  const json: Seeds["json"] = async (seed, path, what, said, signal) => {
    const response = await get(seed, `/api/v1/repos/${id}${path}`, what, said, signal);
    const bytes = await readBytes(response, { ...seed, signal });
    try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw notUnderstood("a reply", seed); }
  };
  const project: Seeds["project"] = async (seed, signal) => {
    const reply = await json(seed, "", "repository", `${seed.who} does not hold ${id}.`, signal);
    const { payloads, refs, delegates } = isObject(reply) ? reply : {} as Json;
    const payload = isObject(payloads) ? payloads["xyz.radicle.project"] : null;
    const { data, meta } = isObject(payload) ? payload : {} as Json;
    const head = isObject(meta) ? commitId(meta.head) : null;
    if (!isObject(data) || !textOf(data.name) || !isObject(meta) || !head) throw notUnderstood("the repository", seed);
    label = textOf(data.name)!;
    const all = (counts: unknown) => { const numbers = isObject(counts) ? Object.values(counts).map(Number) : []; return numbers.length && numbers.every(Number.isSafeInteger) ? numbers.reduce((sum, one) => sum + one) : null; };
    return {
      name: label, description: textOf(data.description), defaultBranch: textOf(data.defaultBranch), head,
      branches: isObject(refs) && isObject(refs.refs) ? refs.refs : {}, tags: isObject(refs) && isObject(refs.tags) ? refs.tags : {},
      delegates: (Array.isArray(delegates) ? delegates : []).filter(isObject), issues: all(meta.issues), patches: all(meta.patches),
    };
  };

  return {
    hosts, get, json, project,
    get name() { return label; },
    ask: (work, signal) => turn(work, signal).catch((error: unknown) => {
      // A repository that no seed holds is told apart from one that some seed could not answer for.
      if (isMissing(error, "repository")) throw new RepoSourceError({ code: "not_found", what: "repository", asked: hosts }, `None of the Radicle seeds Keating asked holds ${id}: ${hosts.join(", ")}.`);
      throw error;
    }),
    async log(seed, sha, limit, page = 0, signal) {
      const reply = await json(seed, `/commits?parent=${sha}&perPage=${limit}&page=${page}`, "ref", `${label} has no commit ${sha.slice(0, 7)}.`, signal);
      if (!Array.isArray(reply) || (page === 0 && !reply.length)) throw notUnderstood("the commit list", seed);
      return reply.map((commit) => parseCommit(commit, seed));
    },
    async certain(seed, work, signal) {
      try { return await work; } catch (error) {
        if (isMissing(error, "ref") || isMissing(error, "path")) {
          const { name } = await project(seed, signal);
          // Put into words before the seed had told the repository's name.
          error.message = error.message.replace(id, name);
        }
        throw error;
      }
    },
  };
}
