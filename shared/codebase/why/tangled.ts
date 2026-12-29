/**
 * What Tangled knows about one place in a repository. Its public API lists the
 * commits that changed a file, though it looks for a second only and then sends
 * what it has found. It does not say which pull request a commit came in with,
 * so that one is looked for by its title. None of these questions is counted.
 */
import { readUnifiedDiff, type SentCommit } from "../forge-diff.js";
import { isObject, isoTime, readBytes, textOf, type FetchLike } from "../http.js";
import { isDid } from "../ref.js";
import { atMost, commitId, FILES_AT_ONCE, isMissing } from "../servers.js";
import { isSafeRepoPath, RepoSourceError } from "../source.js";
import type { HistoryCommit, HistoryDiscussion } from "../story-types.js";
import { numbersIn } from "../story/messages.js";
import { commitBy, createNames, MADE_BEFORE, requestIn, TICKET, ticketOf } from "../story/tangled.js";
import { plainLine } from "../story/text.js";
import { createTangledServers, handleOf, TANGLED } from "../tangled-servers.js";
import type { WhyReader } from "./reader.js";

const PAGE = 100;
/** Words of a title that a search is given, and pull requests with those words that are looked through for the title itself. */
const WORDS = 6;
const ALIKE = 30;

export interface TangledPlace {
  /** The repository's own DID. */
  id: string;
  /** What to call it in a message: `bomb.sh/args`. */
  name: string;
}

export function createTangledWhyReader({ id, name }: TangledPlace, { fetch: send }: { fetch?: FetchLike } = {}): WhyReader {
  if (!isDid(id)) throw new TypeError("createTangledWhyReader needs a valid repository id.");
  const { get, json, enriched, log } = createTangledServers(name, send);
  const oneOfFew = atMost(FILES_AT_ONCE);
  const called = createNames();

  /** Every commit that was sent so far. */
  const seen = new Map<string, SentCommit>();
  const readLog = async (...[server, repo, request, signal]: Parameters<typeof log>): Promise<SentCommit[]> => {
    const commits = (await log(server, repo, request, signal)).map(({ sent }) => sent);
    for (const commit of commits) seen.set(commit.sha, commit);
    return commits;
  };
  const commitAt = async (sha: string, signal?: AbortSignal) => seen.get(sha) ?? (await readLog(TANGLED, id, { at: sha, limit: 1 }, signal))[0]!;

  const changes = new Map<string, string | null>();
  /** The last commit up to `at` that changed a file, or null when the file was not there then. */
  const lastChange = async (path: string, at: string, signal?: AbortSignal): Promise<string | null> => {
    const place = `${at}:${path}`;
    if (!changes.has(place)) {
      changes.set(place, await json(TANGLED, "org.tangled.temp.git.getEntry", { repo: id, ref: at, path }, "path", `${name} has no file ${path} at commit ${at.slice(0, 7)}.`, signal)
        // The file is there. When Tangled had no time to find the commit, the search begins where it was asked for.
        .then(({ lastCommit }) => (isObject(lastCommit) ? commitId(lastCommit.oid ?? lastCommit.hash) : null) ?? at, (error: unknown) => { if (isMissing(error, "path")) return null; throw error; }));
    }
    return changes.get(place)!;
  };

  /** An issue or a pull request by its number, or null when there is none. */
  const ticket = async (number: string, signal?: AbortSignal): Promise<HistoryDiscussion | null> => {
    try {
      const view = await json(TANGLED, "org.tangled.track.getTicketView", { uri: `at://${id}/${TICKET}/${number}` }, "ref", `${name} has no issue or pull request #${number}.`, signal);
      const { did, handle } = isObject(view.author) ? view.author : {};
      const known = handleOf(handle);
      if (typeof did === "string" && known) called.learn([[did, known]]);
      // Only a pull request has a branch to go to.
      return ticketOf(textOf(view.targetBranch) ? "pull" : "issue", { ...view, value: view, author: did }, undefined, called.name, new Map(), id);
    } catch (error) {
      if (isMissing(error, "ref")) return null;
      throw error;
    }
  };

  /** The merged pull requests with a title, from a search for its words. */
  const titled = async (title: string, signal?: AbortSignal): Promise<HistoryDiscussion[]> => {
    const { output, handles, reactions } = await enriched("org.tangled.search.query", { repo: id, nsid: TICKET, kind: "pull", q: wordsToFind(title), sort: "relevance", limit: ALIKE }, `${TICKET}:.repo`, `Tangled could not search the pull requests of ${name}.`, signal);
    called.learn(handles);
    return (Array.isArray(output.hits) ? output.hits : []).filter(isObject)
      .flatMap((hit) => ticketOf("pull", hit, reactions.get(String(hit.uri)), called.name, new Map(), id) ?? [])
      .filter((one) => one.state === "merged" && one.title === title);
  };

  /**
   * The pull request that a commit came in with. Tangled writes its number only
   * into a commit that it made of several. Otherwise the commits are put on the
   * main line as they are, and one is known by the title that it lent to the pull
   * request, if that was opened around the time the commit was made.
   */
  const pullOf = async ({ sha, message }: Pick<HistoryCommit, "sha" | "message">, signal?: AbortSignal): Promise<HistoryDiscussion | null> => {
    const made = requestIn(message);
    if (made) {
      const pull = await ticket(made.number, signal);
      // A copy of another repository brings the numbers of that one along.
      return pull?.kind === "pull" && pull.title === made.title ? pull : null;
    }
    const title = plainLine(message.split("\n")[0]!);
    if (!wordsToFind(title)) return null;
    const alike = await titled(title, signal);
    if (!alike.length) return null;
    const { author, committer } = await commitAt(sha, signal);
    const [written, committed] = [author, committer].map(({ date }) => Date.parse(isoTime(date) ?? ""));
    const [nearest] = alike.map((pull) => {
      const opened = Date.parse(pull.openedAt);
      return { pull, written: Math.abs(written! - opened), committed: Math.abs(committed! - opened) };
    }).filter((one) => one.written < MADE_BEFORE || one.committed < MADE_BEFORE).sort((a, b) => a.written - b.written);
    return nearest?.pull ?? null;
  };

  /** The numbers of the issues that a text says it settles. A link that leads elsewhere is to an issue of another repository, or to one that was left behind on another forge. */
  const settledIn = (text: string): string[] => numbersIn(text.replace(/https?:\/\/[^\s<>()"'`]+/g, (link) => {
    const [, place = "", number] = /^https:\/\/tangled\.(?:org|sh)\/@?([^/]+(?:\/[^/]+)?)\/issues\/(\d{1,9})/i.exec(link) ?? [];
    return number && [id, name].some((own) => own.toLowerCase() === place.toLowerCase()) ? `#${number}` : "";
  })).closes;
  const issueAt = async (number: string | undefined, signal?: AbortSignal) => {
    const found = number === undefined ? null : await ticket(number, signal);
    return found?.kind === "issue" ? found : null;
  };

  return {
    forge: "Tangled",
    async commits(path, sha, { page = 1, known = [], signal } = {}) {
      const held = new Set(known.map((commit) => commit.sha));
      const search = async (at: string, skip = 0) => (await readLog(TANGLED, id, { at, limit: PAGE, skip, path }, signal)).filter((commit) => !held.has(commit.sha));
      // Counting on from the top finds what was done side by side, too, and works as long as a second was enough for every page.
      let found = known.length % PAGE ? [] : await search(sha, known.length);
      if (!found.length) {
        const from = known.length ? known.at(-1)!.parent : sha;
        const next = from && await lastChange(path, from, signal);
        if (!next || held.has(next)) return { commits: [], pages: page };
        found = await search(next);
        if (!found.length) throw new RepoSourceError({ code: "network", status: null, host: TANGLED.host }, "Tangled did not find the changes before those in time.");
      }
      const before = found.at(-1)!.parents[0];
      const next = found.length < PAGE && before ? await lastChange(path, before, signal) : null;
      const isLast = found.length < PAGE && (!next || held.has(next) || found.some((commit) => commit.sha === next));
      called.learnFrom(found);
      return { commits: found.flatMap((commit) => commitBy(commit, id, called.name) ?? []), pages: isLast ? page : page + 1 };
    },
    async nameBefore(path, sha, signal) {
      const [parent] = (await commitAt(sha, signal)).parents;
      if (!parent) return null;
      const response = await get(TANGLED, "org.tangled.temp.git.formatPatch", { repo: id, from: parent, to: sha, combined: "true" }, "ref", `Tangled no longer has commit ${sha.slice(0, 7)} of ${name}.`, signal);
      const file = readUnifiedDiff(new TextDecoder().decode(await readBytes(response, { ...TANGLED, signal }))).find((one) => one.path === path);
      return file?.status === "renamed" && isSafeRepoPath(file.previousPath) ? file.previousPath : null;
    },
    text: (path, sha, signal) => oneOfFew(async () => {
      try {
        const response = await get(TANGLED, TANGLED.methods.file, { repo: id, ref: sha, path }, "path", `${name} has no file ${path} at commit ${sha.slice(0, 7)}.`, signal);
        return new TextDecoder().decode(await readBytes(response, { ...TANGLED, signal }));
      } catch (error) {
        if (isMissing(error, "path")) return null;
        throw error;
      }
    }),
    async discussion(commit, signal) {
      const pull = await pullOf(commit, signal);
      // One issue is enough to say what the trouble was.
      const issue = pull && await issueAt(settledIn(`${pull.title}\n${pull.body}`)[0], signal);
      if (issue) return { pull, issues: [issue] };
      const named = await issueAt(settledIn(commit.message)[0], signal);
      // A repository that came here from another forge still names the numbers it had there. What a commit settled was open before it, and is closed by now.
      const isIts = named?.state === "closed" && Date.parse(named.openedAt) < Date.parse(isoTime((await commitAt(commit.sha, signal)).committer.date) ?? "");
      return { pull, issues: isIts ? [named] : [] };
    },
    async issues(text, signal) {
      const found = await Promise.all(settledIn(text).slice(0, 2).map((number) => issueAt(number, signal)));
      return found.filter((one) => one !== null);
    },
    sessions: async () => [],
  };
}

/** What to search for to find a title: its longest words, without those that stand against a sign, which a search reads in ways of its own. */
function wordsToFind(title: string): string {
  const plain = title.toLowerCase().split(/\s+/).map((word) => word.replace(/^[("'`“‘]+|[)"'`”’.,:;!?]+$/g, "")).filter((word) => /^[\p{L}\p{N}]+$/u.test(word));
  const words = [...new Set(plain.length ? plain : title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
  const longest = new Set([...words].sort((a, b) => b.length - a.length).slice(0, WORDS));
  return words.filter((word) => longest.has(word)).join(" ");
}
