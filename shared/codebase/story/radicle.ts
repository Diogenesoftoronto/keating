/**
 * The past of a Radicle repository, as its public seeds tell it. A seed sends a
 * thousand commits at a time, and issues and patches whole, with every reply and
 * review in them, so four questions tell most of what there is, and a very large
 * repository takes a dozen. Seeds do not count questions, but they are run by
 * volunteers. Which files a commit changed they tell for one commit at a time
 * and with all the text of those files, so that is left out and said.
 */
import { commitOf, type SentCommit } from "../forge-diff.js";
import { isObject, isoTime, textOf, type FetchLike, type Json } from "../http.js";
import { cleanWords } from "../plain.js";
import { createSeeds, keyOf, nameOf, shortId } from "../radicle-seeds.js";
import { isPublicHost, isRadicleId, radicleUrl } from "../ref.js";
import { commitId, notUnderstood } from "../servers.js";
import type { HistoryCommit, HistoryDiscussion, HistoryRelease, RepositoryHistory } from "../story-types.js";
import { isBot } from "./accounts.js";
import { accountsByName, createAttempts, inFigures, listed, markMerges, NO_FILES, releaseDate, tagNotes, type HistoryReader } from "./history.js";
import { MAX_READ, plainLine } from "./text.js";

const PAGE = 1000;
/** A history of up to this many pages is read whole, and of a longer one the latest pages and how it began. */
const MOST_PAGES = 5;
const FIRST_COMMITS = 100;
/** Issues and patches come with everything that was said about them. */
const TALKS = 500;
const MOST_TALKS = 2 * TALKS;
const MAX_TAGS = 300;
/** Replies kept of one issue or patch, and characters of one reply. */
const MAX_REPLIES = 60;
const MAX_REPLY = 6000;
/** Commits of one patch that are looked through for the one it is named after. */
const MAX_PATCH_COMMITS = 200;

export interface RadicleHistoryTarget {
  /** The repository's id: `rad:z…`. */
  id: string;
  /** A seed to ask first. */
  host?: string;
  /** The commit the index was built from. */
  sha: string;
}

export interface RadicleHistoryOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
  /** The time to put on the record; the clock's when it is left out. */
  now?: () => number;
}

const STATES: Readonly<Record<string, HistoryDiscussion["state"]>> = { open: "open", draft: "open", archived: "closed", closed: "closed", merged: "merged" };
const IN_FAVOUR = /^(?:👍|❤|🎉|🚀)/u;
const SIGNATURE = /\n?-----BEGIN [A-Z ]{2,30}-----[\s\S]*$/;

const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value : []).filter(isObject);

export function createRadicleHistoryReader({ id, host, sha }: RadicleHistoryTarget, { fetch: send, now = Date.now }: RadicleHistoryOptions = {}): HistoryReader {
  if (!isRadicleId(id) || (host !== undefined && !isPublicHost(host)) || !commitId(sha)) throw new TypeError("createRadicleHistoryReader needs a valid repository id, seed and commit.");
  const seeds = createSeeds(id, host, send);

  const readLog = async (attempt: ReturnType<typeof createAttempts>["attempt"], signal?: AbortSignal) => {
    const page = (limit: number, number: number) => seeds.ask((seed) => seeds.certain(seed, seeds.log(seed, sha, limit, number, signal), signal), signal).then((commits) => commits.map(({ sent }) => sent));
    const sent = await page(PAGE, 0);
    let isLast = sent.length < PAGE;
    for (let number = 1; !isLast && number < MOST_PAGES; number += 1) {
      const more: SentCommit[] | null = await attempt("the older commits", page(PAGE, number), null);
      if (!more) break;
      sent.push(...more);
      isLast = more.length < PAGE;
    }
    const held = new Set(sent.map((commit) => commit.sha));
    // A seed that sends less than it was asked for has not thereby come to the first commit.
    if (isLast && sent.every(({ parents }) => parents.every((parent) => held.has(parent)))) return { sent, first: [], total: sent.length, complete: true };
    const counted = await attempt("how many commits there are", seeds.ask((seed) => seeds.json(seed, `/stats/commits/${sha}`, "ref", `${seed.who} does not count commits.`, signal), signal), null);
    const total = isObject(counted) && Number.isSafeInteger(counted.commits) && Number(counted.commits) > sent.length ? Number(counted.commits) : null;
    const first = total === null ? [] : await attempt("the first commits", page(Math.max(sent.length, total - FIRST_COMMITS), 1), []);
    return { sent, first: first.filter((commit) => !held.has(commit.sha)), total, complete: false };
  };

  /** Issues or patches, newest first, with everything that was said in them. */
  const readTalks = async (what: "issues" | "patches", total: number | null, signal?: AbortSignal): Promise<Json[]> => {
    const found = new Map<unknown, Json>();
    for (let page = 0; page * TALKS < Math.min(total ?? MOST_TALKS, MOST_TALKS); page += 1) {
      const reply = await seeds.ask(async (seed) => {
        const talks = await seeds.json(seed, `/${what}?status=all&perPage=${TALKS}&page=${page}`, "repository", `${seed.who} does not hold ${id}.`, signal);
        if (!Array.isArray(talks)) throw notUnderstood(`the list of ${what}`, seed);
        return listOf(talks);
      }, signal);
      for (const talk of reply) if (commitId(talk.id)) found.set(talk.id, talk);
      if (reply.length < TALKS) break;
    }
    return [...found.values()];
  };

  return {
    name: "Radicle",
    cost: 0,
    allowance: async () => null,
    async read(signal) {
      const { attempt, missed } = createAttempts(signal);
      const { about, home } = await seeds.ask(async (seed) => ({ about: await seeds.project(seed, signal), home: seed.host }), signal);
      const [log, issues, patches] = await Promise.all([
        readLog(attempt, signal),
        attempt("its issues", readTalks("issues", about.issues, signal), []),
        attempt("its patches", readTalks("patches", about.patches, signal), []),
      ]);

      const parents = new Map([...log.first, ...log.sent].map((commit) => [commit.sha, commit.parents]));
      const commitsIn = (sent: readonly SentCommit[]): HistoryCommit[] => sent.flatMap((commit) => {
        const read = commitOf(commit, (at) => radicleUrl(id, home, { commit: at }));
        if (!read) return [];
        const { parent: _first, ...kept } = read;
        return [kept];
      });
      const [commits, beginnings] = [commitsIn(log.sent), commitsIn(log.first)];
      markMerges(commits, parents);
      markMerges(beginnings, parents);

      const called = createNames((key) => `https://radicle.network/nodes/${home}/users/did:key:${key}`);
      const keepers = about.delegates.flatMap((delegate) => called.name(delegate) ?? []);
      // Oldest first, so that of two people with one alias the first one here keeps it.
      const [asked, sent] = [issues, patches].map((talks) => talks.reverse());
      const pageOf = (kind: "issues" | "patches", talk: unknown) => `${radicleUrl(id, home)}/${kind}/${String(talk)}`;
      const discussions = asked!.flatMap((issue) => issueOf(issue, called.name, pageOf("issues", issue.id)) ?? []);
      const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
      const clues: Array<{ name: string; account: string }> = [];
      for (const patch of sent!) {
        const read = patchOf(patch, called.name, pageOf("patches", patch.id));
        if (!read) continue;
        const { base, head, merger, ...discussion } = read;
        const own = head ? broughtIn(head, base, parents) : [];
        const named = own.find((one) => plainLine(bySha.get(one)?.message ?? "") === discussion.title);
        const became = bySha.get(named ?? head ?? "");
        discussions.push(became ? { ...discussion, mergeCommit: became.sha } : discussion);
        if (named && discussion.author) clues.push({ name: became!.author, account: discussion.author });
        if (became && merger && merger !== discussion.author) became.appliedBy = merger;
      }
      const accounts = accountsByName(clues);
      for (const commit of [...commits, ...beginnings]) commit.handle ??= accounts.get(commit.author) ?? null;

      const some = (what: string, read: number, all: number | null) => read && (all ?? 0) > read ? [`Of ${inFigures(all!)} ${what}, only the latest ${inFigures(read)} were read.`] : [];
      return {
        commits, complete: log.complete, discussions, releases: releasesIn(about.tags, commits, (commit) => radicleUrl(id, home, { commit })), sessions: [],
        readAt: new Date(now()).toISOString(), accounts: called.pages, ...(keepers.length ? { keepers } : {}), ...(beginnings.length ? { beginnings } : {}),
        gaps: [
          ...(log.complete ? [] : [beginnings.length ? `Only the latest ${inFigures(commits.length)} and the first ${inFigures(beginnings.length)} of ${inFigures(log.total!)} commits were read. What came between is told from releases, issues, patches and the changelog.` : `Only the latest ${inFigures(commits.length)} commits were read, so the beginnings are missing.`]),
          ...(commits.length > 1 ? [NO_FILES, "A Radicle seed tells that for one commit at a time, and with the whole text of every file, which is too much to ask of it."] : []),
          ...some("issues", issues.length, about.issues), ...some("patches", patches.length, about.patches),
          ...(missed.size ? [`None of the Radicle seeds answered when they were asked for ${listed(missed)}.`] : []),
        ],
      };
    },
  };
}

/**
 * One name for each person. An alias is anybody's to choose, so when a second
 * key goes by one that is taken, its id is added to tell the two apart.
 */
function createNames(pageOf: (key: string) => string) {
  const [names, taken] = [new Map<string, string>(), new Set<string>()];
  const pages: Record<string, string> = {};
  return {
    pages,
    name(person: unknown): string | null {
      const [key, alias] = [keyOf(person), nameOf(person)];
      if (!key || !alias) return alias;
      const known = names.get(key);
      if (known) return known;
      const name = taken.has(alias.toLowerCase()) ? `${alias} (${shortId(key)})` : alias;
      taken.add(name.toLowerCase());
      names.set(key, name);
      pages[name] = pageOf(key);
      return name;
    },
  };
}

type NameOf = (person: unknown) => string | null;
type Reply = NonNullable<HistoryDiscussion["replies"]>[number];

/** The replies that a person wrote, oldest first, each once: a new version of a patch often repeats what the last one said. */
function repliesFrom(said: ReadonlyArray<{ author: unknown; text: unknown; at: unknown }>, name: NameOf, before: string): Pick<HistoryDiscussion, "comments" | "replies"> {
  const known = new Set([before]);
  const replies = said.flatMap(({ author, text, at }): Reply[] => {
    const [written, date, by] = [cleanWords((textOf(text) ?? "").slice(0, MAX_REPLY)), isoTime(at), name(author)];
    if (!written || !date || known.has(written) || (by && isBot(by, by))) return [];
    known.add(written);
    return [{ author: by, body: written, date }];
  }).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  return { comments: replies.length, ...(replies.length ? { replies: replies.slice(0, MAX_REPLIES) } : {}) };
}

/** How many people showed that they are in favour. */
const supportIn = (reactions: unknown) => new Set(listOf(reactions).filter(({ emoji }) => typeof emoji === "string" && IN_FAVOUR.test(emoji)).flatMap(({ authors }) => listOf(authors).map((author) => keyOf(author) ?? nameOf(author)))).size;

function stateOf(state: unknown): HistoryDiscussion["state"] | null {
  return isObject(state) && typeof state.status === "string" && Object.hasOwn(STATES, state.status) ? STATES[state.status]! : null;
}

function aboutOf(talk: Json, name: NameOf, opening: Json) {
  const body = cleanWords((textOf(opening.body) ?? textOf(opening.description) ?? "").slice(0, MAX_READ));
  return {
    number: String(talk.id), title: plainLine(textOf(talk.title) ?? ""), body, author: name(talk.author), support: supportIn(opening.reactions),
    labels: (Array.isArray(talk.labels) ? talk.labels : []).flatMap((label) => textOf(label) ?? []).slice(0, 20).map((label) => plainLine(label, 60)),
  };
}

/** An issue, whose first comment is what it says. A seed does not tell when one was closed. */
function issueOf(issue: Json, name: NameOf, url: string): HistoryDiscussion | null {
  const [opening, ...comments] = listOf(issue.discussion);
  const [openedAt, state] = [isoTime(opening?.timestamp), stateOf(issue.state)];
  if (!opening || !openedAt || !state) return null;
  const about = aboutOf(issue, name, opening);
  return { kind: "issue", ...about, url, openedAt, closedAt: null, state, ...repliesFrom(comments.map(({ author, body, timestamp }) => ({ author, text: body, at: timestamp })), name, about.body) };
}

/** A patch, with the ends of the version that was merged and who took it in. */
function patchOf(patch: Json, name: NameOf, url: string): HistoryDiscussion & { base: string | null; head: string | null; merger: string | null } | null {
  const revisions = listOf(patch.revisions);
  const [opening] = revisions;
  const [openedAt, state, [merge]] = [isoTime(opening?.timestamp), stateOf(patch.state), listOf(patch.merges)];
  if (!opening || !openedAt || !state) return null;
  const about = aboutOf(patch, name, opening);
  const said = revisions.flatMap((revision, at) => [
    ...(at ? [{ author: revision.author, text: revision.description, at: revision.timestamp }] : []),
    ...listOf(revision.discussions).map(({ author, body, timestamp }) => ({ author, text: body, at: timestamp })),
    ...listOf(revision.reviews).flatMap(({ author, summary, comments, timestamp }) => [{ author, text: summary, at: timestamp }, ...listOf(comments).map((comment) => ({ author: comment.author ?? author, text: comment.body, at: comment.timestamp ?? timestamp }))]),
  ]);
  const isMerged = state === "merged";
  return {
    kind: "pull", ...about, url, openedAt, closedAt: isMerged ? isoTime(merge?.timestamp) : null, state, ...repliesFrom(said, name, about.body),
    base: commitId(revisions.find((revision) => revision.id === merge?.revision)?.base), head: isMerged ? commitId(merge?.commit) : null, merger: merge ? name(merge.author) : null,
  };
}

/**
 * The commits of a merged patch from its last back to where it began, or its
 * last alone when that cannot be told: Radicle's own tool can add a version
 * after the merge that begins where it ends.
 */
function broughtIn(head: string, base: string | null, parents: ReadonlyMap<string, readonly string[]>): string[] {
  const own: string[] = [];
  let at: string | undefined = head;
  for (; at && at !== base && own.length < MAX_PATCH_COMMITS; at = parents.get(at)?.[0]) own.push(at);
  return own.length && base && at === base ? own : [head];
}

function releasesIn(tags: Json, commits: readonly HistoryCommit[], pageOf: (sha: string) => string): HistoryRelease[] {
  return Object.entries(tags).flatMap(([ref, tag]): HistoryRelease[] => {
    const sha = isObject(tag) ? commitId(tag.commit) : null;
    if (!isObject(tag) || !sha) return [];
    const tagger = isObject(tag.tagger) ? tag.tagger : {};
    const date = releaseDate(isoTime(tagger.timestamp), sha, commits);
    const name = plainLine(ref.replace(/^refs\/tags\//, ""), 120);
    if (!date || !name) return [];
    const { title, body } = tagNotes((typeof tag.message === "string" ? tag.message : "").slice(0, MAX_READ).replace(SIGNATURE, ""));
    const author = plainLine(textOf(tagger.name) ?? "", 100);
    return [{ tag: name, title: plainLine(title ?? "") || name, body: cleanWords(body), url: pageOf(sha), date, author: author && !isBot(author, null) ? author : null }];
  }).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, MAX_TAGS);
}
