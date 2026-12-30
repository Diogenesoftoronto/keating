/**
 * The past of a Tangled repository, as Tangled's public API tells it: commits a
 * hundred at a time, issues and pull requests five hundred at a time together
 * with the names of everyone in them, and what the commits changed as series of
 * patches. The API does not count questions, but gives each only a second or a
 * few, so a small repository takes about a dozen, and a large one is read from
 * its latest work back as far as some forty reach. What was left out is said in
 * `gaps`.
 */
import { readArchive } from "../archive.js";
import { commitOf, type SentCommit, type SentPerson } from "../forge-diff.js";
import type { GitHubCommit } from "../github-history.js";
import { isObject, isoTime, once, parts, textOf, type FetchLike, type Json } from "../http.js";
import { cleanWords } from "../plain.js";
import { isDid, isTangledHandle, tangledUrl } from "../ref.js";
import { commitId, notUnderstood } from "../servers.js";
import { RepoSourceError } from "../source.js";
import type { HistoryCommit, HistoryDiscussion, HistoryFile, HistoryRelease, RepositoryHistory } from "../story-types.js";
import { createTangledServers, TANGLED, type Enriched } from "../tangled-servers.js";
import { isBot } from "./accounts.js";
import { accountsByName, commitGap, createAttempts, IN_FAVOUR, inFigures, listed, markMerges, mostTelling, NO_FILES, releaseOf, repliesFrom, type HistoryReader } from "./history.js";
import { readPatches } from "./patch.js";
import { MAX_READ, plainLine } from "./text.js";
import { DAY } from "./words.js";

const PAGE = 100;
/** A history of up to this many pages is read whole, and of a longer one the latest pages and how it began. */
const MOST_PAGES = 10;
/** Questions about one long list that are asked side by side. */
const AT_ONCE = 3;
const TICKETS = 500;
const MAX_TAGS = 100;
/** Commits in one series of patches, which the API makes for a hundred at most, and how many series are asked for. */
const SERIES = 60;
const MOST_SERIES = 9;
const MAX_PATCH_BYTES = 24 * 1024 * 1024;
/** What the first commit held is counted from its archive, when that is not too large to fetch for a count. */
const FIRST_LIMITS = { download: 12 * 1024 * 1024, unpacked: 96 * 1024 * 1024, files: 10_000, held: 32 * 1024 * 1024 };
/** The discussions whose replies are read, and the people whose names are asked for, one question each. */
const DISCUSSED = 4;
const MOST_ASKED = 12;
/** Work is often finished before anybody is asked to take it in, but not by more than this. */
export const MADE_BEFORE = 60 * DAY;

export interface TangledHistoryTarget {
  /** The repository's own DID. */
  id: string;
  /** What to call it in a message: `bomb.sh/args`. */
  name: string;
  /** The commit the index was built from. */
  sha: string;
  /** The folder the index is limited to. */
  subpath?: string;
  /** Ask for what people said, and of the commits only for who made them. */
  onlyTalk?: boolean;
}

export interface TangledHistoryOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
  /** The time to put on the record; the clock's when it is left out. */
  now?: () => number;
}

/** The record of an issue or a pull request, which share their numbers. */
export const TICKET = "org.tangled.track.ticket";
const STATES: Readonly<Record<string, HistoryDiscussion["state"]>> = { open: "open", closed: "closed", completed: "merged" };

const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value : []).filter(isObject);
const countOf = (value: unknown): number | null => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
const lastWord = (address: unknown) => typeof address === "string" ? address.slice(address.lastIndexOf("/") + 1) : "";

export function createTangledHistoryReader({ id, name, sha, subpath = "", onlyTalk = false }: TangledHistoryTarget, { fetch: send, now = Date.now }: TangledHistoryOptions = {}): HistoryReader {
  if (!isDid(id) || !commitId(sha)) throw new TypeError("createTangledHistoryReader needs a valid repository id and commit.");
  const { get, json, enriched, account, repository, log } = createTangledServers(name, send);
  type Attempt = ReturnType<typeof createAttempts>["attempt"];
  const record = once((signal) => repository(id, signal));

  const readLog = async (attempt: Attempt, signal?: AbortSignal) => {
    const page = (at: string, skip: number) => log(TANGLED, id, { at, limit: PAGE, skip }, signal).then((commits) => commits.map(({ sent }) => sent));
    const sent = await page(sha, 0);
    let isLast = sent.length < PAGE;
    for (let next = 1; !isLast && next < MOST_PAGES; next += AT_ONCE) {
      const numbers = Array.from({ length: Math.min(AT_ONCE, MOST_PAGES - next) }, (_, at) => next + at);
      const more = await attempt("the older commits", Promise.all(numbers.map((number) => page(sha, number * PAGE))), null);
      if (!more) break;
      sent.push(...more.flat());
      isLast = more.at(-1)!.length < PAGE;
    }
    const held = new Set(sent.map((commit) => commit.sha));
    if (isLast && sent.every(({ parents }) => parents.every((parent) => held.has(parent)))) return { sent, first: [], total: sent.length, complete: true };
    const { defaultBranch } = await attempt("how many commits there are", record(signal), {} as Json);
    const { totalCommits } = typeof defaultBranch === "string" ? await attempt("how many commits there are", json(TANGLED, "org.tangled.temp.git.getRef", { repo: id, ref: `refs/heads/${defaultBranch}` }, "ref", `${name} has no branch ${defaultBranch}.`, signal), {} as Json) : {} as Json;
    // Tangled answers 999 when counting would take it too long.
    const total = totalCommits !== 999 && (countOf(totalCommits) ?? 0) > sent.length ? Number(totalCommits) : null;
    // The count is of the branch as it is today, and both have the same beginning.
    const first = total === null ? [] : await attempt("the first commits", page("HEAD", Math.max(sent.length, total - PAGE)), []);
    return { sent, first: first.filter((commit) => !held.has(commit.sha)), total, complete: false };
  };

  /** The commits that changed one folder, as far back as a reading goes. */
  const readFolder = async (signal?: AbortSignal): Promise<{ sent: SentCommit[]; isWhole: boolean }> => {
    const sent: SentCommit[] = [];
    for (let skip = 0; skip < MOST_PAGES * PAGE; skip += PAGE) {
      const page = await log(TANGLED, id, { at: sha, limit: PAGE, skip, path: subpath }, signal);
      sent.push(...page.map((commit) => commit.sent));
      if (page.length < PAGE) return { sent, isWhole: true };
    }
    return { sent, isWhole: false };
  };

  /** Issues or pull requests, newest first. */
  const readTickets = async (kind: "issue" | "pull", signal?: AbortSignal): Promise<Tickets> => {
    const { output, ...known } = await enriched("org.tangled.search.query", { repo: id, nsid: TICKET, kind, sort: "created-desc", limit: TICKETS }, `${TICKET}:.repo`, `Tangled holds nothing about ${name}.`, signal);
    if (!Array.isArray(output.hits)) throw notUnderstood("a list of issues", TANGLED);
    return { ...known, hits: listOf(output.hits), total: countOf(output.total) };
  };
  const labelNames = async (signal?: AbortSignal): Promise<Map<string, string>> => {
    const { items } = await json(TANGLED, "org.tangled.label.listDefinitions", { subject: id, limit: 100 }, "repository", `Tangled holds no labels of ${name}.`, signal);
    return new Map(listOf(items).flatMap(({ uri, value }) => { const label = isObject(value) ? textOf(value.name) : null; return label ? [[lastWord(uri), plainLine(label, 60)]] : []; }));
  };
  const readReplies = async (number: string, signal?: AbortSignal) => {
    const { output, handles } = await enriched("org.tangled.feed.listComments", { subject: `at://${id}/${TICKET}/${number}`, limit: 1000, order: "asc" }, "org.tangled.feed.comment:.repo", `Tangled no longer has the replies to #${number}.`, signal);
    return { items: listOf(output.items), handles };
  };
  const readTags = async (signal?: AbortSignal) => {
    const { tags, total } = await json(TANGLED, "org.tangled.temp.git.listTags", { repo: id, limit: MAX_TAGS }, "repository", `Tangled holds no tags of ${name}.`, signal);
    return { tags: listOf(tags), total: countOf(total) };
  };
  /** Whoever may change the repository: the account that owns it, or everyone who works for an organisation that does, and those they let in. */
  const readKeepers = async (signal?: AbortSignal): Promise<string[]> => {
    const people = async (method: string, subject: string) => {
      const { items } = await json(TANGLED, method, { subject, limit: 1000 }, "repository", `Tangled does not say who looks after ${name}.`, signal);
      return listOf(items);
    };
    const [owners, invited] = await Promise.all([
      record(signal).then(async ({ value }) => {
        const holder = isObject(value) && isObject(value.declaration) ? value.declaration.owner : null;
        if (typeof holder !== "string" || !isDid(holder)) throw notUnderstood("the repository", TANGLED);
        const members = (await people("org.tangled.org.listMembers", holder)).filter(({ role }) => !(Array.isArray(role) && role.length && role.every((one) => one === "viewer")));
        return members.length ? members.map(({ subject }) => subject) : [holder];
      }),
      people("org.tangled.repo.listCollaborators", id).then((items) => items.map(({ subject }) => subject)),
    ]);
    return [...new Set([...owners, ...invited])].filter((did): did is string => typeof did === "string" && isDid(did) && !isBot(did, null));
  };

  /** What the commits changed, from the latest back. A series that cannot be had ends the reading there, so that nothing is missing in between. */
  const readChanges = async (sent: readonly SentCommit[], parents: ReadonlyMap<string, readonly string[]>, signal?: AbortSignal): Promise<Map<string, HistoryFile[]>> => {
    const [changed, series] = [new Map<string, HistoryFile[]>(), cutIntoSeries(sent[0]!.sha, parents, SERIES).slice(0, MOST_SERIES)];
    let left = MAX_PATCH_BYTES;
    const read = async ({ from, to }: { from: string; to: string }): Promise<Map<string, HistoryFile[]> | null> => {
      try {
        const response = await get(TANGLED, "org.tangled.temp.git.formatPatch", { repo: id, from, to }, "ref", `${name} no longer has these commits.`, signal);
        const decoder = new TextDecoder();
        let patches = "";
        for await (const chunk of parts(response, { ...TANGLED, signal, limit: MAX_PATCH_BYTES })) {
          // Those that arrive side by side share what is left.
          if ((left -= chunk.length) < 0) return null;
          patches += decoder.decode(chunk, { stream: true });
        }
        return readPatches(patches);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof RepoSourceError) return null;
        throw error;
      }
    };
    for (let next = 0; next < series.length; next += AT_ONCE) {
      const some = series.slice(next, next + AT_ONCE);
      const files = await Promise.all(some.map(read));
      for (const [at, { commits }] of some.entries()) {
        const found = files[at];
        if (!found) return changed;
        // A commit that changed nothing has no patch.
        for (const commit of commits) changed.set(commit, found.get(commit) ?? []);
      }
    }
    return changed;
  };

  /** The commit that began the repository has nothing before it, so everything in it is new. */
  const readFirst = async (first: string, signal?: AbortSignal): Promise<HistoryFile[]> => {
    const response = await get(TANGLED, TANGLED.methods.archive, { repo: id, ref: first, prefix: "r", format: "tar.gz" }, "ref", `${name} no longer has its first commit.`, signal);
    const { files, held } = await readArchive(response, { ...TANGLED, prefix: "r/", limits: FIRST_LIMITS, signal });
    return files.map(({ path }) => ({ path, additions: linesIn(held.get(path)), deletions: 0, isNew: true }));
  };

  return {
    name: "Tangled",
    cost: 0,
    allowance: async () => null,
    async read(signal) {
      const { attempt, missed } = createAttempts(signal);
      const nothing: Tickets = { hits: [], total: null, handles: new Map(), reactions: new Map() };
      const [history, pulls, issues, { tags, total: allTags }, keeping] = await Promise.all([
        readLog(attempt, signal),
        attempt("its pull requests", readTickets("pull", signal), nothing),
        attempt("its issues", readTickets("issue", signal), nothing),
        attempt("its releases", readTags(signal), { tags: [], total: null }),
        attempt("who looks after it", readKeepers(signal), null),
      ]);
      const { sent, first, total, complete } = history;
      const parents = new Map([...first, ...sent].map((commit) => [commit.sha, commit.parents]));

      const called = createNames();
      for (const { handles } of [pulls, issues]) called.learn(handles);
      // Most who look after a repository have opened something there. The names of the others are asked for one by one.
      const strangers = keeping?.filter((did) => !called.knows(did)).slice(0, MOST_ASKED) ?? [];
      for (const one of await Promise.all(strangers.map((did) => attempt("the names of those who look after it", account(did, signal), null)))) if (one?.handle) called.learn([[one.did, one.handle]]);
      called.learnFrom([...sent, ...first]);
      // An organisation has a domain too, but it opens nothing itself.
      const here = new Set([...[...pulls.hits, ...issues.hits].map(({ author }) => author), ...keeping ?? []].map(called.name));
      const atHome = ownDomains([...sent, ...first].map(({ author }) => author), here);
      const commitsIn = (list: readonly SentCommit[]): HistoryCommit[] => list.flatMap((one) => {
        const read = commitBy(one, id, called.name, atHome);
        if (!read) return [];
        const { parent: _first, ...commit } = read;
        return [commit];
      });
      const [commits, beginnings] = [commitsIn(sent), commitsIn(first)];
      markMerges(commits, parents);
      markMerges(beginnings, parents);

      const labels = [...pulls.hits, ...issues.hits].some(({ value }) => isObject(value) && listOf(value.tangledLabels).length) ? await attempt("its labels", labelNames(signal), new Map<string, string>()) : new Map<string, string>();
      const ticketsIn = (kind: "issue" | "pull", { hits, reactions }: Tickets) => hits.flatMap((hit) => ticketOf(kind, hit, reactions.get(String(hit.uri)), called.name, labels, id) ?? []);
      const [requests, reports] = [ticketsIn("pull", pulls), ticketsIn("issue", issues)];
      const discussions = [...requests, ...reports];

      const clues = tieToCommits(requests, commits, new Map(sent.map((commit) => [commit.sha, commit])));
      const accounts = accountsByName(clues);
      for (const commit of [...commits, ...beginnings]) commit.handle ??= accounts.get(commit.author) ?? null;

      const talked = mostTelling(discussions, 2).slice(0, DISCUSSED);
      const roots = complete ? commits.filter((commit) => commit.parents === 0) : [];
      const [changed, began] = await Promise.all([
        commits.length > 1 && !onlyTalk ? readChanges(sent, parents, signal) : new Map<string, HistoryFile[]>(),
        roots.length === 1 && !onlyTalk ? attempt("what the first commit held", readFirst(roots[0]!.sha, signal), null) : null,
        ...talked.map(async (one) => {
          const said = await attempt("what was said about the most discussed changes", readReplies(String(one.number), signal), null);
          if (!said) return;
          called.learn(said.handles);
          const { replies } = repliesFrom(said.items.map(({ editor, body, createdAt }) => ({ author: called.name(editor), text: isObject(body) ? withoutPlace(body.text) : null, at: createdAt })), one.body);
          if (replies) one.replies = replies;
        }),
      ]);
      if (began && (changed.size || commits.length === 1)) changed.set(roots[0]!.sha, began);
      // The record of what changed has to be whole from the latest commit back to where it ends.
      const upTo = commits.findIndex((commit) => commit.parents < 2 && !changed.has(commit.sha));
      const known = commits.slice(0, upTo < 0 ? commits.length : upTo).filter((commit) => commit.parents < 2);
      for (const commit of known) commit.files = changed.get(commit.sha)!;
      // What each commit changed says which of them are about the folder. Where that is not known back to the first, Tangled can say it.
      const own = subpath && !onlyTalk && (!complete || upTo >= 0) ? await attempt("which commits changed the folder", readFolder(signal), null) : null;
      const inFolder = own && commitsIn(own.sent).map((commit): HistoryCommit => { const held = commits.find(({ sha: one }) => one === commit.sha); return { ...commit, handle: commit.handle ?? accounts.get(commit.author) ?? null, ...(held?.files ? { files: held.files } : {}) }; });

      const keepers = [...new Set(keeping?.flatMap((did) => called.name(did) ?? []))].filter((one) => !isBot(one, one));
      const releases = tags.flatMap((tag) => releaseIn(tag, commits, called.name, id) ?? []).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      const some = (what: string, read: number, all: number | null) => read && (all ?? 0) > read ? [`Of ${inFigures(all!)} ${what}, only the latest ${inFigures(read)} were read.`] : [];
      return {
        ...(own && inFolder ? { commits: inFolder, complete: own.isWhole, folder: subpath } : { commits, complete }), discussions, releases, sessions: [], readAt: new Date(now()).toISOString(), accounts: called.pages,
        ...(keepers.length ? { keepers } : {}), ...(beginnings.length ? { beginnings } : {}),
        gaps: [
          ...(onlyTalk ? [] : own ? own.isWhole ? [] : [`Only the latest ${inFigures(own.sent.length)} commits to this folder were read, so the beginnings are missing.`] : complete ? [] : [commitGap({ latest: commits.length, first: beginnings.length, total })]),
          ...(upTo < 0 || commits.length < 2 || onlyTalk ? [] : known.length ? [`Which files a commit changed was read only for the latest ${inFigures(upTo)} commits, so the story cannot say where in the code the earlier work went.`] : [NO_FILES]),
          ...some("issues", issues.hits.length, issues.total), ...some("pull requests", pulls.hits.length, pulls.total), ...some("tags", tags.length, allTags),
          ...(missed.size ? [`Tangled did not answer when it was asked for ${listed(missed)}.`] : []),
        ],
      };
    },
  };
}

interface Tickets extends Omit<Enriched, "output"> {
  hits: Json[];
  /** How many there are, open or not. */
  total: number | null;
}

type NameOf = (did: unknown) => string | null;

/** What to call each account, and its page. Without a handle it goes by the start of its id, which is said to be one. */
export function createNames() {
  const handles = new Map<string, string>();
  const pages: Record<string, string> = {};
  const learn = (found: Iterable<readonly [did: string, handle: string]>): void => { for (const [did, handle] of found) if (!handles.has(did)) handles.set(did, handle); };
  return {
    pages: pages as Readonly<Record<string, string>>,
    knows: (did: string) => handles.has(did),
    /** What is learned first counts: a handle that an account has today before one that it had when it made a commit. */
    learn,
    /** Tangled itself writes the account into a commit made on its pages, the name it had then as the name. */
    learnFrom(commits: readonly SentCommit[]): void {
      for (const { author, committer } of commits) for (const person of [author, committer]) {
        const [did, handle] = [accountIn(person), textOf(person?.name)?.replace(/^@/, "").toLowerCase()];
        if (did && handle && isTangledHandle(handle)) learn([[did, handle]]);
      }
    },
    name(did: unknown): string | null {
      if (typeof did !== "string" || !isDid(did)) return null;
      const handle = handles.get(did);
      const name = handle ?? `id ${did.startsWith("did:plc:") ? did.slice(8, 20) : did.slice("did:web:".length)}`;
      pages[name] = `https://tangled.org/${handle ?? did}`;
      return name;
    },
  };
}

/** The account of whoever made a commit on Tangled's own pages, which puts its id where an address goes. */
const accountIn = (person: SentPerson | undefined): string | null => typeof person?.email === "string" && isDid(person.email) ? person.email : null;

/** The domain that somebody writes from. */
const homeOf = (person: SentPerson | undefined): string => typeof person?.email === "string" ? /^[^@\s]+@([^@\s]+)$/.exec(person.email)?.[1]?.toLowerCase() ?? "" : "";

/**
 * Tells whose account somebody writes from. A handle here is a domain, which
 * only its owner can take, so whoever writes from the domain of an account is
 * that account, unless several people do.
 */
function ownDomains(authors: ReadonlyArray<SentPerson | undefined>, accounts: ReadonlySet<string | null>): (person: SentPerson | undefined) => string | null {
  const writers = new Map<string, { names: Set<unknown>; addresses: Set<unknown> }>();
  for (const author of authors) {
    const home = homeOf(author);
    if (!accounts.has(home)) continue;
    const { names, addresses } = writers.get(home) ?? { names: new Set(), addresses: new Set() };
    writers.set(home, { names: names.add(author!.name), addresses: addresses.add(author!.email) });
  }
  return (person) => { const home = homeOf(person); const own = writers.get(home); return own && (own.names.size === 1 || own.addresses.size === 1) ? home : null; };
}

/** Without the name that Tangled signs with when it takes in a request on its pages, which says nothing about a person. */
function byPeople(commit: SentCommit): SentCommit {
  const person = (one: SentPerson | undefined): SentPerson => typeof one?.email === "string" && /^noreply@tangled\.[a-z]+$/i.test(one.email) ? { date: one.date } : one ?? {};
  return { ...commit, author: person(commit.author), committer: person(commit.committer) };
}

/** A commit with whoever made it and took it in. `atHome` knows more accounts than those Tangled wrote into it. */
export function commitBy(sent: SentCommit, id: string, nameOf: NameOf, atHome: (person: SentPerson | undefined) => string | null = () => null): GitHubCommit | null {
  const read = commitOf(byPeople(sent), (at) => tangledUrl(id, { commit: at }));
  if (!read) return null;
  const { appliedBy, ...commit } = read;
  const [author, applied] = [nameOf(accountIn(sent.author)) ?? atHome(sent.author), nameOf(accountIn(sent.committer)) ?? appliedBy];
  // Without a name of their own, people are called what their account is.
  const goesBy = author && (!commit.author || commit.author.startsWith("@")) ? author : commit.author;
  return { ...commit, author: goesBy, handle: author ?? commit.handle, ...(applied && applied !== author && applied !== goesBy ? { appliedBy: applied } : {}) };
}

/**
 * Cuts a history into series that can each be asked for by their two ends: from
 * one commit of the main line to a later one, together with whatever was merged
 * in between. The latest comes first, and the very first commit is in none.
 */
export function cutIntoSeries(head: string, parents: ReadonlyMap<string, readonly string[]>, most: number): Array<{ from: string; to: string; commits: string[] }> {
  const line: string[] = [];
  for (let at: string | undefined = head; at !== undefined && parents.has(at); at = parents.get(at)![0]) line.push(at);
  // What came in with each commit of the main line, from the oldest on, so that nothing is counted twice.
  const seen = new Set<string>();
  const brought = line.map((): string[] => []);
  for (let at = line.length - 1; at >= 0; at -= 1) for (const stack = [line[at]!]; stack.length;) {
    const commit = stack.pop()!;
    if (seen.has(commit) || !parents.has(commit)) continue;
    seen.add(commit);
    if (parents.get(commit)!.length < 2) brought[at]!.push(commit);
    stack.push(...parents.get(commit)!);
  }
  const series: Array<{ from: string; to: string; commits: string[] }> = [];
  for (let start = 0; start < line.length;) {
    let end = start + 1;
    const commits = [...brought[start]!];
    while (end < line.length && commits.length + brought[end]!.length <= most) commits.push(...brought[end++]!);
    const before = parents.get(line[end - 1]!)![0];
    // Nothing comes before the first commit, so the series that reaches it can only begin after it.
    const from = before ?? line[end - 1]!;
    if (from !== line[start]) series.push({ from, to: line[start]!, commits: before ? commits : commits.filter((commit) => commit !== from) });
    start = end;
  }
  return series;
}

/** What somebody said about a line of code, without the link to that line which Tangled puts in front. */
const withoutPlace = (text: unknown) => typeof text === "string" ? text.replace(/^\[`[^`\n]{1,400}`\]\(<[^>\n]{1,600}>\)\s*/, "") : null;

function linesIn(bytes: Uint8Array | undefined): number {
  if (!bytes?.length) return 0;
  let lines = bytes.at(-1) === 10 ? 0 : 1;
  for (const byte of bytes) if (byte === 10) lines += 1;
  return lines;
}

/** An issue or a pull request. Tangled does not tell when one was closed. */
export function ticketOf(kind: "issue" | "pull", hit: Json, reactions: Readonly<Record<string, number>> | undefined, name: NameOf, labels: ReadonlyMap<string, string>, id: string): HistoryDiscussion | null {
  const value = isObject(hit.value) ? hit.value : {};
  const number = lastWord(hit.uri);
  const [openedAt, state] = [isoTime(value.createdAt), typeof hit.state === "string" && Object.hasOwn(STATES, hit.state) ? STATES[hit.state]! : null];
  if (!/^\d{1,9}$/.test(number) || !openedAt || !state) return null;
  return {
    kind, number: Number(number), title: plainLine((isObject(value.title) ? textOf(value.title.text) : null) ?? ""), body: cleanWords(((isObject(value.body) ? textOf(value.body.text) : null) ?? "").slice(0, MAX_READ)),
    author: name(hit.author), url: kind === "pull" ? tangledUrl(id, { pull: number }) : `${tangledUrl(id)}/issues/${number}`, openedAt, closedAt: null, state: kind === "issue" && state === "merged" ? "closed" : state,
    // A label that is defined elsewhere is known by its key, which is a word unless Tangled made it up.
    labels: listOf(value.tangledLabels).flatMap(({ key }) => labels.get(lastWord(key)) ?? (/^[2-7a-z]{13}$/.test(lastWord(key)) ? [] : plainLine(lastWord(key), 60) || [])).slice(0, 20), comments: countOf(hit.commentCount) ?? 0,
    support: Object.entries(reactions ?? {}).reduce((sum, [sign, count]) => sum + (IN_FAVOUR.test(sign) ? count : 0), 0),
  };
}

/** The request that a commit was made of, by the number and the title that Tangled writes into it when it makes one commit of them all. */
export function requestIn(message: string): { number: string; title: string } | null {
  const [, number, title] = /^Merge pull request #(\d{1,9})\s*\n\s*(\S[^\n]*)/.exec(message) ?? [];
  return number ? { number, title: plainLine(title!) } : null;
}

/**
 * Notes on every merged request which commit it became. Tangled puts the commits
 * of a request on the main line as they are, without its number, so a request is
 * known by its title: the first line of one commit and no other, made around the
 * time it was opened. Only when it makes one commit of them all does it write the
 * number and the title into it, and then it signs that commit as its author, who
 * is whoever sent the request. Returns who wrote each commit and who sent it in,
 * where those can be two names of one person.
 */
function tieToCommits(requests: readonly HistoryDiscussion[], commits: readonly HistoryCommit[], sent: ReadonlyMap<string, SentCommit>): Array<{ name: string; account: string }> {
  const titled = new Map<string, HistoryCommit[]>();
  const numbered = new Map<string, HistoryCommit>();
  for (const commit of commits) {
    const made = requestIn(commit.message);
    if (made) numbered.set(`${made.number} ${made.title}`, commit);
    const title = plainLine(commit.message.split("\n")[0]!);
    const same = titled.get(title);
    if (same) same.push(commit); else titled.set(title, [commit]);
  }
  const clues: Array<{ name: string; account: string }> = [];
  for (const request of requests) {
    if (request.state !== "merged" || !request.title) continue;
    const opened = Date.parse(request.openedAt);
    const committed = (commit: HistoryCommit) => Date.parse(isoTime(sent.get(commit.sha)?.committer?.date) ?? commit.date);
    const named = numbered.get(`${request.number} ${request.title}`);
    const alike = (titled.get(request.title) ?? []).filter((commit) => committed(commit) > opened - MADE_BEFORE);
    const became = named ?? (alike.length === 1 ? alike[0] : undefined);
    if (!became) continue;
    request.mergeCommit = became.sha;
    if (committed(became) >= opened) request.closedAt = new Date(committed(became)).toISOString();
    if (!request.author) continue;
    if (!became.author) { became.author = request.author; became.handle = request.author; }
    else if (!became.handle) clues.push({ name: became.author, account: request.author });
  }
  return clues;
}

/** A tag with what its maker wrote. One without a message of its own is only a name for its commit. */
function releaseIn({ name: tag, oid, author, annotation }: Json, commits: readonly HistoryCommit[], name: NameOf, id: string): HistoryRelease | null {
  const commit = commitId(oid);
  if (!commit || typeof tag !== "string") return null;
  const { tagger, message } = isObject(annotation) ? annotation : {} as Json;
  const by = isObject(tagger) ? tagger : {};
  const known = commits.some((one) => one.sha === commit);
  return releaseOf({
    name: tag, sha: commit, tagged: by.when ?? (known || !isObject(author) ? null : author.when), by: name(accountIn(by)) ?? textOf(by.name), message,
    url: `${tangledUrl(id)}/tags/${encodeURIComponent(tag)}`,
  }, commits);
}
