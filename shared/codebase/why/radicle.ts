/**
 * What Radicle's seeds know about one place in a repository. A seed does not
 * list the commits that changed a file, but together with a file it names the
 * last of them, up to any commit. So the changes are walked, from each to the
 * one before it. The patch that brought a commit in is found by where each
 * merged patch began and ended. Seeds do not count questions, but volunteers run
 * them, so a page of changes is short and the most is made of every answer.
 */
import { commitOf, type SentCommit } from "../forge-diff.js";
import { encodePath, isObject, isoTime, once, readBytes, type FetchLike } from "../http.js";
import { filesIn } from "../radicle.js";
import { createSeeds, parseCommit, RADICLE_SEEDS } from "../radicle-seeds.js";
import { isPublicHost, isRadicleId, radicleUrl } from "../ref.js";
import { atMost, commitId, FILES_AT_ONCE, isMissing, notUnderstood, type Server } from "../servers.js";
import { isSafeRepoPath, RepoSourceError } from "../source.js";
import type { HistoryDiscussion } from "../story-types.js";
import { numbersIn } from "../story/messages.js";
import { broughtIn, createNames, issueOf, MAX_PATCH_COMMITS, patchOf, type SentPatch } from "../story/radicle.js";
import { DAY } from "../story/words.js";
import type { WhyCommit, WhyReader } from "./reader.js";

/** Changes on one page. Each of them takes a question. */
const PAGE = 10;
/** Earlier versions of a file that are compared to answer one question about some of its lines. */
const VERSIONS = 24;
/** Those that came with the changes are kept up to this many characters. */
const MAX_TEXTS = 8_000_000;
/** All commits are listed a thousand at a time, and no further back than this. */
const LIST = 1000;
const MAX_LISTED = 5 * LIST;
/** Merged patches are listed so many at a time, because everything that was said comes with them. */
const PATCHES = 100;
const MOST_PATCHES = 5;
/** Few patches are open for longer than this before somebody adds to them. */
const LONG_OPEN = 180 * DAY;
/** Commits are seldom older than this when a patch is opened with them. */
const MADE_BEFORE = 60 * DAY;
/** Merges that a file is followed through to the change that made it. */
const MOST_SIDES = 5;

export interface RadiclePlace {
  /** The repository's id: `rad:z…`. */
  id: string;
  /** What to call it in a message. */
  name: string;
  /** A seed to ask first. */
  host?: string;
}

export function createRadicleWhyReader({ id, name, host }: RadiclePlace, { fetch: send }: { fetch?: FetchLike } = {}): WhyReader {
  if (!isRadicleId(id) || (host !== undefined && !isPublicHost(host))) throw new TypeError("createRadicleWhyReader needs a valid repository id and seed.");
  const seeds = createSeeds(id, host, send, name);
  const oneOfFew = atMost(FILES_AT_ONCE);
  const home = host ?? RADICLE_SEEDS[0];
  const called = createNames((key) => `https://radicle.network/nodes/${home}/users/did:key:${key}`);
  const told = (commit: SentCommit): WhyCommit | null => commitOf(commit, (sha) => radicleUrl(id, home, { commit: sha }));

  /** Commits that each seed is known to hold. */
  const held = new Map<string, Set<string>>();
  const holds = ({ host: seed }: Server, commits: readonly string[]) => {
    const known = held.get(seed) ?? new Set();
    for (const commit of commits) known.add(commit);
    held.set(seed, known);
  };
  /** A seed says the same of a file that is not in a commit and of a commit that has not reached it yet. Rejects when it is the commit that is missing. */
  const isThere = async (seed: Server, sha: string, signal?: AbortSignal): Promise<void> => {
    if (!held.get(seed.host)?.has(sha)) await seeds.log(seed, sha, 1, 0, signal);
    holds(seed, [sha]);
  };
  const missing = (path: string, sha: string) => `${seeds.name} has no file ${path} at commit ${sha.slice(0, 7)}.`;

  const texts = new Map<string, string>();
  let room = MAX_TEXTS;
  const changes = new Map<string, SentCommit | null>();
  /** The last commit up to `at` that changed a file, or null when the file was not there then. */
  const lastChange = async (path: string, at: string, signal?: AbortSignal): Promise<SentCommit | null> => {
    const place = `${at}:${path}`;
    const known = changes.get(place);
    if (known !== undefined) return known;
    const found = await seeds.ask(async (seed) => {
      let file: unknown;
      try { file = await seeds.json(seed, `/blob/${at}/${encodePath(path)}`, "path", missing(path, at), signal); } catch (error) {
        if (!isMissing(error, "path")) throw error;
        await isThere(seed, at, signal);
        return null;
      }
      if (!isObject(file)) throw notUnderstood("a file", seed);
      const { sent } = parseCommit(file.lastCommit, seed);
      holds(seed, [at, sent.sha, ...sent.parents]);
      if (file.binary !== true && typeof file.content === "string" && (room -= file.content.length) >= 0) texts.set(`${sent.sha}:${path}`, file.content);
      return sent;
    }, signal);
    changes.set(place, found);
    return found;
  };

  /** The changes to a file from a commit back, the latest first. Where a merge changed it, both sides are followed. */
  async function* changesFrom(path: string, from: string, signal?: AbortSignal): AsyncGenerator<SentCommit> {
    const [met, ready] = [new Set<string>(), new Set<SentCommit>()];
    for (let ends: readonly string[] = [from]; ;) {
      for (const change of await Promise.all(ends.map((at) => lastChange(path, at, signal)))) if (change && !met.has(change.sha)) { met.add(change.sha); ready.add(change); }
      let latest: SentCommit | undefined;
      for (const change of ready) if (!latest || timeOf(change) > timeOf(latest)) latest = change;
      if (!latest) return;
      ready.delete(latest);
      yield latest;
      ends = latest.parents;
    }
  }

  /** What is known of the list of all commits. */
  const listed = new Map<string, SentCommit>();
  const parentsOf = (sha: string) => listed.get(sha)?.parents;
  /** The main line from a commit back, as far as it was listed. */
  const lineFrom = (from: string): string[] => {
    const line: string[] = [];
    for (let at: string | undefined = from; at !== undefined && listed.has(at); at = parentsOf(at)![0]) line.push(at);
    return line;
  };
  /** Lists a thousand commits more on that line. False when it has come to its end. */
  const listMore = async (from: string, signal?: AbortSignal): Promise<boolean> => {
    const line = lineFrom(from);
    const next = line.length ? parentsOf(line.at(-1)!)![0] : from;
    if (next === undefined) return false;
    await seeds.ask(async (seed) => {
      const commits = await seeds.log(seed, next, LIST, 0, signal);
      holds(seed, commits.map(({ sha }) => sha));
      for (const { sent } of commits) listed.set(sent.sha, sent);
    }, signal);
    return listed.has(next);
  };
  /** When a commit was made. That takes a question only where nothing told it before. */
  const madeAt = async (sha: string, signal?: AbortSignal): Promise<number> => {
    const known = listed.get(sha) ?? [...changes.values()].find((change) => change?.sha === sha);
    return timeOf(known ?? await seeds.ask(async (seed) => (await seeds.log(seed, sha, 1, 0, signal))[0]!.sent, signal));
  };

  /** Merged patches, the latest first. */
  const pages: Array<(signal?: AbortSignal) => Promise<SentPatch[]>> = [];
  const mergedOn = (page: number) => pages[page] ??= once((signal) => seeds.ask(async (seed) => {
    const patches = await seeds.json(seed, `/patches?status=merged&perPage=${PATCHES}&page=${page}`, "repository", `${seed.who} does not hold ${id}.`, signal);
    if (!Array.isArray(patches)) throw notUnderstood("the list of patches", seed);
    // Oldest first, so that of two people with one alias the first one here keeps it.
    return patches.filter(isObject).reverse().flatMap((patch) => commitId(patch.id) ? patchOf(patch, called.name, `${radicleUrl(id, home)}/patches/${String(patch.id)}`) ?? [] : []).reverse();
  }, signal));
  const tooFar = () => new RepoSourceError({ code: "too_large" }, "This change is further back than Keating looks through the patches of a Radicle repository.");

  /** The patch that brought a commit in: it is one of those between where the patch began and where it was merged. */
  const patchWith = async (sha: string, signal?: AbortSignal): Promise<SentPatch | null> => {
    const merged: SentPatch[] = [];
    let made: number | undefined;
    for (let page = 0; ; page += 1) {
      if (page >= MOST_PATCHES) throw tooFar();
      const some = await mergedOn(page)(signal);
      merged.push(...some.filter(({ head, closedAt }) => head && closedAt));
      const itself = some.find(({ head }) => head === sha);
      if (itself || !merged.length) return itself ?? null;
      made ??= await madeAt(sha, signal);
      if (some.length < PATCHES || Date.parse(some.at(-1)!.openedAt) < made - LONG_OPEN) break;
    }
    // It came in with one that was open around the time when it was made. Clocks differ a little.
    const [from, until] = [made - DAY, made + MADE_BEFORE];
    merged.sort((a, b) => Date.parse(a.closedAt!) - Date.parse(b.closedAt!));
    const around = merged.filter(({ openedAt, closedAt }) => Date.parse(closedAt!) > from && Date.parse(openedAt) < until);
    const [latest, nearest] = [merged.at(-1)!.head!, around.at(-1)?.head];
    if (!nearest) return null;
    /** It, and as many commits before it as a patch can have. */
    const isListed = () => { const line = lineFrom(sha); return line.length > MAX_PATCH_COMMITS || (line.length > 0 && !parentsOf(line.at(-1)!)!.length); };
    while (!isListed()) {
      const isThere = listed.has(sha);
      // One list has all the commits of most repositories. In a longer one, the next begins where this one must have come in.
      const start = isThere ? sha : listed.has(latest) ? nearest : latest;
      const line = lineFrom(start);
      // Further back than it is, and not there: it is no part of what was merged.
      if (!isThere && line.length && timeOf(listed.get(line.at(-1)!)!) < from) return null;
      if (line.length >= MAX_LISTED) throw tooFar();
      if (!await listMore(start, signal)) return null;
    }
    return around.find(({ head, base }) => broughtIn(head!, base, parentsOf).includes(sha)) ?? null;
  };

  /** The issues that a text says it settles, by their ids. A number is one that they had on another forge. */
  const settledIn = (text: string): string[] => numbersIn(text).closes.filter((one) => commitId(one));
  const issueAt = async (issue: string, signal?: AbortSignal): Promise<HistoryDiscussion | null> => {
    try {
      const sent = await seeds.ask((seed) => seeds.json(seed, `/issues/${issue}`, "ref", `${seeds.name} has no issue ${issue.slice(0, 7)}.`, signal), signal);
      return isObject(sent) ? issueOf(sent, called.name, `${radicleUrl(id, home)}/issues/${issue}`) : null;
    } catch (error) {
      if (isMissing(error, "ref")) return null;
      throw error;
    }
  };

  return {
    forge: "Radicle",
    versions: VERSIONS,
    async commits(path, sha, { page = 1, known = [], signal } = {}) {
      // On one line, the next change comes before the last that is known. Otherwise the walk begins anew, through answers that are there already.
      const from = known.length && known.every(({ parents }) => parents < 2) ? known.at(-1)!.parent : sha;
      const before = new Set(known.map((commit) => commit.sha));
      const commits: WhyCommit[] = [];
      if (from) for await (const change of changesFrom(path, from, signal)) {
        if (before.has(change.sha)) continue;
        if (commits.length >= PAGE) return { commits, pages: page + 1 };
        const commit = told(change);
        if (commit) commits.push(commit);
      }
      return { commits, pages: page };
    },
    async first(path, sha, { known = [], signal } = {}) {
      let from = known.length ? known.at(-1)!.parent : sha;
      for (let side = 0; from && side < MOST_SIDES; side += 1) {
        // The list from there is the one that tells the story of the repository, too, so it has often been read.
        if (!listed.has(from)) await listMore(sha, signal);
        let line = lineFrom(from);
        for (; ;) {
          const change = line.length ? await lastChange(path, line.at(-1)!, signal) : undefined;
          if (change === null) break;
          // It came with the first commit there is.
          if (change && !change.parents.length) return told(change);
          if (line.length >= MAX_LISTED || !await listMore(from, signal)) return null;
          line = lineFrom(from);
        }
        // The file is there at one end of the line and not at the other.
        let [there, gone, change] = [0, line.length - 1, await lastChange(path, from, signal)];
        if (!change) return null;
        for (there = Math.max(0, line.indexOf(change.sha)); gone - there > 1;) {
          const middle = (there + gone) >> 1;
          const earlier = await lastChange(path, line[middle]!, signal);
          if (earlier) [there, change] = [Math.max(middle, line.indexOf(earlier.sha)), earlier]; else gone = middle;
        }
        // What came with a merge began on the side that was merged.
        from = null;
        for (const other of change.parents.slice(1)) if (await lastChange(path, other, signal)) { from = other; break; }
        if (!from) return told(change);
      }
      return null;
    },
    async nameBefore(path, sha, signal) {
      const files = await seeds.ask(async (seed) => {
        const reply = await seeds.json(seed, `/commits/${sha}`, "ref", `${seeds.name} has no commit ${sha.slice(0, 7)}.`, signal);
        return filesIn(isObject(reply) ? reply.diff : null, seed);
      }, signal);
      const file = files.find((one) => one.path === path);
      return file?.status === "renamed" && isSafeRepoPath(file.previousPath) ? file.previousPath : null;
    },
    text: async (path, sha, signal) => texts.get(`${sha}:${path}`) ?? oneOfFew(() => seeds.ask(async (seed) => {
      try {
        const response = await seeds.get(seed, `/raw/${id}/${sha}/${encodePath(path)}`, "path", missing(path, sha), signal);
        return new TextDecoder().decode(await readBytes(response, { ...seed, signal }));
      } catch (error) {
        if (!isMissing(error, "path")) throw error;
        await isThere(seed, sha, signal);
        return null;
      }
    }, signal)),
    async discussion({ sha, message }, signal) {
      const patch = await patchWith(sha, signal);
      const pull = patch && withoutEnds(patch);
      // One issue is enough to say what the trouble was.
      const [first] = settledIn(`${pull ? `${pull.title}\n${pull.body}\n` : ""}${message}`);
      const issue = first ? await issueAt(first, signal) : null;
      return { pull, issues: issue ? [issue] : [] };
    },
    async issues(text, signal) {
      const found = await Promise.all(settledIn(text).slice(0, 2).map((issue) => issueAt(issue, signal)));
      return found.filter((one) => one !== null);
    },
    sessions: async () => [],
  };
}

const withoutEnds = ({ base: _base, head: _head, merger: _merger, ...patch }: SentPatch): HistoryDiscussion => patch;

const timeOf = ({ author, committer }: SentCommit): number => Date.parse(isoTime(committer.date) ?? isoTime(author.date) ?? "") || 0;
