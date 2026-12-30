/**
 * A Tangled repository pinned to one commit. Accounts live on the AT Protocol: a
 * handle names an account, and the account's record of a repository gives its
 * permanent DID and the server, called a knot, that holds it. Tangled's public
 * API keeps a copy of what is on every knot and is made for programs to read, so
 * it is asked first, and the knot, which can be somebody's own small machine,
 * only when the API cannot answer.
 */
import { readArchive } from "./archive.js";
import { changeCommits, changedFiles, MAX_CHANGE_COMMITS, newFile, readUnifiedDiff, type SentCommit } from "./forge-diff.js";
import { isObject, isoTime, once, readBytes, textOf, type FetchLike, type Json } from "./http.js";
import { cleanWords } from "./plain.js";
import { isCommitName, isDid, isGitHubRepoName, isGitRefName, isPublicHost, isTangledHandle, tangledUrl } from "./ref.js";
import { atMost, commitId, createArchiveSource, FILES_AT_ONCE, inTurn, isMissing, notUnderstood } from "./servers.js";
import { isSafeRepoPath, RepoSourceError, type RepoChange, type RepoDescription, type RepoSource } from "./source.js";
import { plainLine } from "./story/text.js";
import { createTangledServers, knotAt, TANGLED, type GitServer } from "./tangled-servers.js";

/** Which repository to open. The `ref` of a successful `parseRepoRef` fits as it is. */
export interface TangledTarget {
  /** The account's handle or DID; null when `repo` is the repository's own DID. */
  owner: string | null;
  repo: string;
  /** The repository's own DID. With it, a renamed or transferred repository is still found. */
  id?: string;
  /** Branch, tag or commit id; omitted or null for the default branch. */
  ref?: string | null;
  /** Limit the source to one directory. */
  subpath?: string;
  /** `RepoRef.refPath`: lets a branch name containing slashes be told apart from the path after it. */
  refPath?: string | null;
}

export interface TangledSourceOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
}

/** Knots want a folder to put an archive's files in. */
const PREFIX = "r";
/** A longer branch name than this many words between slashes is not looked for. */
const MAX_REF_WORDS = 8;
/** The record keys Tangled gave repositories before it used their names. */
const RECORD_KEY = /^[2-7a-z]{13}$/;
const STATES: Readonly<Record<string, RepoChange["state"]>> = { open: "open", closed: "closed", completed: "merged" };

interface Found {
  id: string;
  /** The account's handle, or its DID when the handle does not resolve. */
  owner: string;
  name: string;
  /** Null when the record names a server a page must not be sent to. */
  knot: string | null;
  defaultBranch: string | null;
  description: string | null;
  homepage: string | null;
}

/**
 * Open a Tangled repository. Nothing is requested until the first method call,
 * and the commit found then is the one every later call reads.
 */
export function createTangledSource(target: TangledTarget, options: TangledSourceOptions = {}): RepoSource {
  const { owner, repo, ref: wantedRef = null, refPath = null } = target;
  const wantedId = target.id ?? (owner === null ? repo : null);
  const wantedSubpath = (target.subpath ?? "").replace(/^\/+|\/+$/g, "");
  if ((wantedId === null ? owner === null || !(isTangledHandle(owner) || isDid(owner)) || !isGitHubRepoName(repo) : !isDid(wantedId))
    || (wantedRef !== null && !isGitRefName(wantedRef)) || (wantedSubpath !== "" && !isSafeRepoPath(wantedSubpath))) {
    throw new TypeError("createTangledSource needs a valid handle or DID, repository, ref and subpath; parseRepoRef checks them.");
  }
  const label = owner === null ? repo : `${owner}/${repo}`;
  const { noRepository, get, json, account, repository: byId, log } = createTangledServers(label, options.fetch);

  /** What a page can do without: null when it cannot be read. */
  const spare = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T | null> =>
    work.catch((error: unknown) => { signal?.throwIfAborted(); if (error instanceof RepoSourceError) return null; throw error; });

  /** Where an older `at://` address leads: its key is not the repository's name, but the account's record says which one it is. */
  const byRecordKey = async (did: string, key: string, signal?: AbortSignal): Promise<Json | null> => {
    const pds = /^https:\/\/([^/]+)\/?$/.exec((await account(did, signal)).pds ?? "")?.[1];
    if (!pds || !isPublicHost(pds)) return null;
    const { value } = await json({ who: `The server ${pds}`, host: pds }, "com.atproto.repo.getRecord", { repo: did, collection: "sh.tangled.repo", rkey: key }, "repository", noRepository, signal);
    if (!isObject(value)) return null;
    if (typeof value.repoDid === "string" && isDid(value.repoDid)) return byId(value.repoDid, signal);
    return typeof value.name === "string" && isGitHubRepoName(value.name) ? byName(did, value.name, signal) : null;
  };
  const byName = (did: string, name: string, signal?: AbortSignal) => json(TANGLED, "org.tangled.repo.getRepoByName", { owner: did, name }, "repository", noRepository, signal);

  const found = once(async (signal): Promise<Found> => {
    const holder = wantedId === null ? isDid(owner!) ? { did: owner!, handle: null } : await account(owner!, signal) : null;
    const record = wantedId !== null ? await byId(wantedId, signal) : await byName(holder!.did, repo, signal).catch(async (error: unknown) => {
      const renamed = isMissing(error, "repository") && RECORD_KEY.test(repo) ? await byRecordKey(holder!.did, repo, signal) : null;
      if (!renamed) throw error;
      return renamed;
    });
    const { uri, knot, defaultBranch, value } = record;
    const id = typeof uri === "string" ? /^at:\/\/(did:[^/]+)\//.exec(uri)?.[1] : undefined;
    const { declaration, description, website } = isObject(value) ? value : {} as Json;
    const { name, owner: holds } = isObject(declaration) ? declaration : {} as Json;
    if (!id || !isDid(id) || typeof holds !== "string" || !isDid(holds) || typeof name !== "string" || !isGitHubRepoName(name)) throw notUnderstood("the repository", TANGLED);
    // A repository can have moved to another account since the link was made. Without a working handle the DID still says whose it is.
    const known = holds === holder?.did && owner !== null && !isDid(owner) ? owner.toLowerCase() : (await spare(account(holds, signal), signal))?.handle;
    return {
      id, owner: known ?? holds, name, knot: typeof knot === "string" && isPublicHost(knot) ? knot.toLowerCase() : null,
      defaultBranch: textOf(defaultBranch), description: textOf(description), homepage: textOf(website),
    };
  });

  type Holder = (signal?: AbortSignal) => Promise<{ id: string; server: GitServer }>;
  const api: Holder = async (signal) => ({ id: wantedId ?? (await found(signal)).id, server: TANGLED });
  const itsKnot: Holder = async (signal) => {
    const { id, knot } = await found(signal);
    if (!knot) throw new RepoSourceError({ code: "not_found", what: "repository" }, `The record of ${label} names a server that is not on the public internet.`);
    return { id, server: knotAt(knot) };
  };
  const turn = inTurn([api, itsKnot]);
  const oneOfFew = atMost(FILES_AT_ONCE);

  const commitsAt = async (holder: Holder, at: string, limit: number, path: string, signal?: AbortSignal) => {
    const { id, server } = await holder(signal);
    return log(server, id, { at, limit, path }, signal);
  };

  const pin = async (signal?: AbortSignal): Promise<Pick<RepoDescription, "sha" | "committedAt" | "ref" | "subpath">> => {
    const at = async (ref: string | null, subpath: string) => {
      const [commit] = await turn((holder) => commitsAt(holder, ref ?? "HEAD", 1, "", signal), signal);
      return { sha: commit!.sha, committedAt: commit!.date, ref, subpath };
    };
    return at(wantedRef, wantedSubpath).catch(async (error: unknown) => {
      if (!isMissing(error, "ref") || !refPath?.includes("/")) throw error;
      // Git has no branch `a` beside a branch `a/b`, so the first of these that exists is the only one.
      const words = refPath.split("/");
      for (let count = 2; count <= Math.min(words.length, MAX_REF_WORDS); count += 1) {
        const longer = words.slice(0, count).join("/");
        if (!isGitRefName(longer)) break;
        const pinned = await at(longer, wantedSubpath ? words.slice(count).join("/") : "").catch((again: unknown) => { if (!isMissing(again, "ref")) throw again; });
        if (pinned) return pinned;
      }
      throw error;
    });
  };

  const patchOf = async (id: string, from: string, to: string, signal?: AbortSignal) => {
    const response = await get(TANGLED, "org.tangled.temp.git.formatPatch", { repo: id, from, to, combined: "true" }, "ref", `Tangled no longer has the commits of this change to ${label}.`, signal);
    return changedFiles(readUnifiedDiff(new TextDecoder().decode(await readBytes(response, { ...TANGLED, signal }))), wantedSubpath);
  };

  const commitsOf = (id: string, sent: readonly SentCommit[]) => changeCommits(sent, (commit) => tangledUrl(id, { commit }));

  const readCommit = async (id: string, commit: string, signal?: AbortSignal): Promise<RepoChange> => {
    const [read] = await commitsAt(api, commit, 1, "", signal);
    const { sha, subject, body, author, date, sent } = read!;
    const [from = null] = sent.parents;
    const files = from ? await patchOf(id, from, sha, signal) : await firstCommit(sha, signal);
    return { kind: "commit", number: null, title: subject, body, author, date, url: tangledUrl(id, { commit: sha }), state: null, from, to: sha, ...files, ...commitsOf(id, [sent]) };
  };

  /** The commit that began the repository has nothing before it, so everything in it is new. */
  const firstCommit = async (sha: string, signal?: AbortSignal) => {
    const { files, held } = await unpack(sha, wantedSubpath, signal);
    const decoder = new TextDecoder();
    return changedFiles(files.map(({ path }) => newFile(path, held.has(path) ? decoder.decode(held.get(path)) : undefined)), wantedSubpath);
  };

  const readPull = async (id: string, key: string, signal?: AbortSignal): Promise<RepoChange> => {
    const uri = `at://${id}/org.tangled.track.ticket/${key}`;
    const said = `${label} has no pull request ${/^\d+$/.test(key) ? `#${key}` : key}.`;
    const ticket = await json(TANGLED, "org.tangled.track.getTicketView", { uri }, "ref", said, signal);
    // Issues and pull requests share their numbers. Only a pull request has a branch to go to.
    if (!textOf(ticket.targetBranch)) throw new RepoSourceError({ code: "not_found", what: "ref" }, `#${key} in ${label} is an issue, not a pull request.`);
    const { items, total } = await json(TANGLED, "org.tangled.temp.review.listPatches", { ticket: uri, order: "desc", limit: 1 }, "ref", said, signal);
    const latest = Array.isArray(items) && isObject(items[0]) && isObject(items[0].value) ? items[0].value : {};
    const base = isObject(latest.base) ? commitId(latest.base.oid) : null;
    const to = isObject(latest.head) ? commitId(latest.head.oid) : null;
    const state = typeof ticket.state === "string" && Object.hasOwn(STATES, ticket.state) ? STATES[ticket.state]! : null;
    if (!base || !to || !state) throw notUnderstood("a pull request", TANGLED);
    // What the pull request adds since it left its target, not what the target gained since.
    const left = json(TANGLED, "org.tangled.temp.git.getMergeBase", { repos: id, base, head: to }, "ref", said, signal).then(({ commit }) => commitId(commit) ?? base, (error: unknown) => { if (!isMissing(error, "ref")) throw error; return base; });
    const [from, files, mergedAt, commits] = await Promise.all([
      left,
      left.then((commit) => patchOf(id, commit, to, signal)),
      state === "merged" ? mergeTime(uri, signal) : null,
      spare(commitsAt(api, `${base}..${to}`, MAX_CHANGE_COMMITS, "", signal), signal),
    ]);
    const { author, title, body, createdAt } = ticket;
    return {
      kind: "pull", number: key, title: plainLine((isObject(title) ? textOf(title.text) : null) ?? "") || `Pull request ${key}`, body: isObject(body) ? textOf(cleanWords(textOf(body.text) ?? "")) : null,
      author: isObject(author) ? textOf(author.handle) ?? textOf(author.did) : null, date: mergedAt ?? isoTime(createdAt), url: tangledUrl(id, { pull: key }), state,
      from, to, ...files, ...commitsOf(id, (commits ?? []).map(({ sent }) => sent)), ...(typeof total === "number" && total > 1 ? { revision: { number: total, of: total, author: null } } : {}),
    };
  };

  /** When a pull request was merged, from its log. */
  const mergeTime = async (ticket: string, signal?: AbortSignal): Promise<string | null> => {
    const { events } = await spare(json(TANGLED, "org.tangled.temp.track.listTicketEvents", { ticket, limit: 1000 }, "ref", "", signal), signal) ?? {};
    const merges = (Array.isArray(events) ? events : []).filter((event) => isObject(event) && event.state === "completed") as Json[];
    return isoTime(merges.at(-1)?.createdAt);
  };

  const unpack = (sha: string, subpath: string, signal?: AbortSignal) => turn(async (holder) => {
    const { id, server } = await holder(signal);
    const response = await get(server, server.methods.archive, { repo: id, ref: sha, prefix: PREFIX, format: "tar.gz" }, "ref", `${label} has no commit ${sha.slice(0, 7)}.`, signal);
    return readArchive(response, { ...server, prefix: `${PREFIX}/`, subpath, signal });
  }, signal);

  return createArchiveSource({
    sha: commitId(wantedRef),
    subpath: wantedSubpath,
    async describe(signal) {
      const [{ id, owner: account, name, defaultBranch, description, homepage }, pinned] = await Promise.all([found(signal), pin(signal)]).catch(async (error: unknown) => {
        // Both fail when the repository is missing; that is the more useful thing to say.
        await found(signal);
        throw error;
      });
      return { kind: "tangled", id, owner: account, name, ...pinned, defaultBranch, description, homepage, license: null };
    },
    archive: unpack,
    file: (sha, path, signal) => oneOfFew(() => turn(async (holder) => {
      const { id, server } = await holder(signal);
      return readBytes(await get(server, server.methods.file, { repo: id, ref: sha, path }, "path", `${label} has no file ${path} at this commit.`, signal), { ...server, signal });
    }, signal)),
    async listCommits(sha, subpath, limit, signal) {
      return (await turn((holder) => commitsAt(holder, sha, limit, subpath, signal), signal)).map(({ body, sent, ...commit }) => commit);
    },
    async readChange(change, signal) {
      if ("commit" in change ? !isCommitName(change.commit) : !/^[A-Za-z0-9._~-]{1,64}$/.test(String(change.pull))) {
        throw new RepoSourceError({ code: "not_found", what: "ref" }, "commit" in change ? "That is not a commit id." : "That is not a pull request on Tangled.");
      }
      const id = wantedId ?? (await found(signal)).id;
      return "commit" in change ? readCommit(id, change.commit.toLowerCase(), signal) : readPull(id, String(change.pull), signal);
    },
  });
}
