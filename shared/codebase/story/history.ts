/** What every reader of a repository's past has in common, whichever forge or tool it reads. */
import { isoTime, textOf } from "../http.js";
import { cleanWords } from "../plain.js";
import { RepoSourceError } from "../source.js";
import type { HistoryCommit, HistoryDiscussion, HistoryRelease, RepositoryHistory } from "../story-types.js";
import { agentNamed, isBot } from "./accounts.js";
import { MAX_READ, plainLine } from "./text.js";

/** What a source still answers before it makes a visitor wait. */
export interface Allowance {
  /** Questions left, of how many. */
  left: number;
  most: number;
  /** When all of them are there again, in milliseconds since 1970. */
  resetAt: number;
}

/**
 * Reads how one repository came to be. Every reader answers with the same
 * record, as far as its source can tell, and says in `gaps` what it could not
 * read. Failures reject with a `RepoSourceError`; an aborted `signal` rejects
 * with the signal's own reason.
 */
export interface HistoryReader {
  /** What it reads, for messages: "GitHub". */
  name: string;
  /** How many of the questions that its source counts one `read` takes at most; 0 for a source that does not count them. */
  cost: number;
  /** What is left of them. Asking this is free. Null when the source does not say. */
  allowance(signal?: AbortSignal): Promise<Allowance | null>;
  /** Everything it can afford to read in one go. */
  read(signal?: AbortSignal): Promise<RepositoryHistory>;
  /** The latest commits that changed one file or folder, newest first, each with that path in its `files`. */
  readPath?(path: string, signal?: AbortSignal): Promise<HistoryCommit[]>;
}

/** Note on every commit which merge brought it into the main line. `parents` holds the parents of each commit, the main line's first. */
export function markMerges(commits: readonly HistoryCommit[], parents: ReadonlyMap<string, readonly string[]>): void {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const main: string[] = [];
  const isMain = new Set<string>();
  for (let sha: string | undefined = commits[0]?.sha; sha !== undefined && bySha.has(sha) && !isMain.has(sha); sha = parents.get(sha)?.[0]) { main.push(sha); isMain.add(sha); }
  // From the oldest merge on, so that what an earlier one brought in is already spoken for.
  for (const merge of main.reverse()) {
    const [, ...sides] = parents.get(merge) ?? [];
    for (const stack = [...sides]; stack.length;) {
      const sha = stack.pop()!;
      const commit = bySha.get(sha);
      if (!commit || isMain.has(sha) || commit.mergedIn !== undefined) continue;
      commit.mergedIn = merge;
      stack.push(...parents.get(sha) ?? []);
    }
  }
}

/**
 * What a reader can do without: `attempt` resolves with `otherwise` when the
 * work fails, and notes in `missed` what is missing, so that one tired server
 * does not lose everything that was read.
 */
export function createAttempts(signal?: AbortSignal) {
  const missed = new Set<string>();
  return {
    missed: missed as ReadonlySet<string>,
    async attempt<T, O>(what: string, work: Promise<T>, otherwise: O): Promise<T | O> {
      try { return await work; } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof RepoSourceError)) throw error;
        missed.add(what);
        return otherwise;
      }
    },
  };
}

/**
 * When a version came out: when its tag was made, or, for a tag that was only
 * put there after the work had gone on, when the tagged commit was. `commits`
 * is the log, newest first; null when neither is known.
 */
export function releaseDate(tagged: string | null, sha: string, commits: readonly HistoryCommit[]): string | null {
  const at = commits.findIndex((commit) => commit.sha === sha);
  const own = commits[at]?.date ?? null;
  if (tagged === null || own === null) return tagged ?? own;
  const next = commits.slice(0, at).filter(({ date }) => Date.parse(date) > Date.parse(own)).at(-1);
  return next && Date.parse(next.date) < Date.parse(tagged) ? own : tagged;
}

/** The title and the notes in a tag's message. A line that is one item of a list, or runs on into the next one, is no title. */
export function tagNotes(message: string): { title: string | null; body: string } {
  const whole = message.trim();
  const [first = "", next = ""] = whole.split("\n");
  const isTitle = !/^\s*[-*+•]\s/.test(first) && (!next.trim() || /^\s*[-=]{3,}\s*$/.test(next) || /^\s*[-*+•]\s/.test(next));
  // A line of dashes under a title belongs to the title.
  return isTitle ? { title: first.trim() || null, body: whole.slice(first.length).replace(/^\n\s*[-=]{3,}[^\S\n]*(?=\n|$)/, "").trim() } : { title: null, body: whole };
}

const SIGNATURE = /\n?-----BEGIN [A-Z ]{2,30}-----[\s\S]*$/;

export interface Tag {
  name: string;
  /** The commit it is on. */
  sha: string;
  /** When it was made and by whom, for a tag that says so. */
  tagged: unknown;
  by: string | null;
  message: unknown;
  url: string;
}

/** A tag as the version it stands for. Null when nobody can tell from when it is. */
export function releaseOf({ name, sha, tagged, by, message, url }: Tag, commits: readonly HistoryCommit[]): HistoryRelease | null {
  const [tag, date, author] = [plainLine(name, 120), releaseDate(isoTime(tagged), sha, commits), plainLine(by ?? "", 100)];
  if (!tag || !date) return null;
  const { title, body } = tagNotes((typeof message === "string" ? message : "").slice(0, MAX_READ).replace(SIGNATURE, ""));
  return { tag, title: plainLine(title ?? "") || tag, body: cleanWords(body), url, date, author: author && !isBot(author, null) ? author : null };
}

/** Replies kept of one discussion, and characters of one reply. */
const MAX_REPLIES = 60;
const MAX_REPLY = 6000;

/** The replies that a person wrote, oldest first, each once, and how many there are: a new version of a change often repeats what the last one said. `before` is what the discussion began with. */
export function repliesFrom(said: ReadonlyArray<{ author: string | null; text: unknown; at: unknown }>, before: string): Pick<HistoryDiscussion, "comments" | "replies"> {
  const known = new Set([before]);
  const replies = said.flatMap(({ author, text, at }) => {
    const [body, date] = [cleanWords((textOf(text) ?? "").slice(0, MAX_REPLY)), isoTime(at)];
    if (!body || !date || known.has(body) || (author && isBot(author, author))) return [];
    known.add(body);
    return [{ author, body, date }];
  }).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  return { comments: replies.length, ...(replies.length ? { replies: replies.slice(0, MAX_REPLIES) } : {}) };
}

/** Discussions that settled something, the most telling first: finished, talked over in at least `least` replies, and not so long that no page of replies could show it. */
export function mostTelling(discussions: readonly HistoryDiscussion[], least: number): HistoryDiscussion[] {
  const worth = ({ kind, state, comments, support, body }: HistoryDiscussion) => (state === "merged" ? 3 : kind === "issue" && state === "closed" ? 1.5 : 0) * Math.log2(1 + Math.min(comments, 80)) + Math.log2(1 + support) + Math.min(1.5, body.length / 800);
  return discussions.filter(({ state, comments }) => state !== "open" && comments >= least).sort((a, b) => worth(b) - worth(a) || Number(a.number) - Number(b.number));
}

/** The signs that people are in favour of something, as emoji or by name. */
export const IN_FAVOUR = /^(?:👍|❤|🎉|🚀|\+1$|thumbs-?up$|heart$|hooray$|celebration$|rocket$)/u;

/** "a", "a and b", "a, b and c". */
export function listed(names: Iterable<string>): string {
  const all = [...names];
  return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

export const inFigures = (count: number) => count.toLocaleString("en-GB");

/** What is missing when not every commit was read. Between the latest commits and the first ones nothing is known but how many there are. */
export function commitGap({ latest, first, total }: { latest: number; first: number; total: number | null }): string {
  if (total === null) return `Only the latest ${inFigures(latest)} commits were read, so the beginnings are missing.`;
  return first ? `Of ${inFigures(total)} commits, the latest ${inFigures(latest)} were read, and the first ${inFigures(first)} to see who began it. What came between is missing.` : `Only the latest ${inFigures(latest)} of ${inFigures(total)} commits were read, so the beginnings are missing.`;
}

/** What the builder says of a history without files. A reader that knows why they are missing says this first, and it is said once. */
export const NO_FILES = "Which files each commit changed was not read, so the story cannot say where in the code the work went.";

/** What one word of a name begins with, whatever marks are on its letters. */
const beginnings = (name: string) => new Set(name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}]+/u).filter((word) => word.length >= 4).map((word) => word.slice(0, 4)));
const isAlike = (name: string, account: string) => { const known = beginnings(name); return [...beginnings(account)].some((start) => known.has(start)); };

/**
 * Which account a commit's author goes by, for a forge that does not say. A
 * request titled like one of the commits it brought in was most likely sent by
 * whoever wrote that commit, but a maintainer also sends in the work of others.
 * So a name and an account belong together only when each is met with the other
 * at least twice as often as with anyone else; meeting once is enough when they
 * begin alike, as in "Rūdolfs Ošiņš" and `rudolfs`. All others stay apart.
 */
export function accountsByName(clues: ReadonlyArray<{ name: string; account: string }>): Map<string, string> {
  const [accounts, names] = [new Map<string, Map<string, number>>(), new Map<string, Map<string, number>>()];
  const count = (met: Map<string, Map<string, number>>, one: string, other: string) => { const known = met.get(one) ?? new Map<string, number>(); met.set(one, known.set(other, (known.get(other) ?? 0) + 1)); };
  for (const { name, account } of clues) {
    // A program commits under its own name what a person then sends in.
    if (!name || agentNamed(name, null, null) || isBot(name, null) || isBot(account, account)) continue;
    count(accounts, name, account);
    count(names, account, name);
  }
  const partner = (met: ReadonlyMap<string, number>) => { const [first, second] = [...met].sort((a, b) => b[1] - a[1]); return first && first[1] >= 2 * (second?.[1] ?? 0) ? first[0] : null; };
  return new Map([...accounts].flatMap(([name, met]) => {
    const account = partner(met);
    return account !== null && partner(names.get(account)!) === name && (met.get(account)! > 1 || isAlike(name, account)) ? [[name, account] as const] : [];
  }));
}
