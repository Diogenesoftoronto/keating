/**
 * The story of a repository: who makes it, why it is the way it is, and where it
 * is going. It is put together from what the repository and its forge publish:
 * commits, issues, pull requests, releases, decision records, recorded sessions,
 * and the papers and standards the code refers to.
 *
 * Every statement keeps the words it rests on and says how it is known. People
 * appear only through their public work on this repository: no e-mail addresses,
 * and nothing that ranks one person against another.
 */
import type { RepoChangeRequest } from "./source.js";
import type { Citation, CutEnds, IndexReference, RepoIdentity } from "./types.js";

export const STORY_SCHEMA_VERSION = 1 as const;

export const STORY_SOURCE_KINDS = ["commit", "pull", "issue", "release", "document", "code", "session", "paper", "standard", "article"] as const;
export type StorySourceKind = typeof STORY_SOURCE_KINDS[number];

/** Something that was written down and can be opened. */
export interface StorySource {
  /** Unique in the story: its kind and what names it there, such as `pull:142`, `commit:<sha>`, `release:v2.0`, `document:docs/adr/0003.md#12`. */
  id: string;
  kind: StorySourceKind;
  /** First line of a commit message, title of an issue, a release or a paper, heading or path of a document. Plain text by a stranger. */
  title: string;
  /** Where to read it in full; null when it exists only on this device. */
  url: string | null;
  /** ISO-8601 time it was written; for a pull request, when it was merged. */
  date: string | null;
  /** Id of who wrote it, in `CodebaseStory.people`; null when nobody is named. */
  by: string | null;
  state?: "open" | "closed" | "merged";
  /** The lines, for a document or code in this repository. */
  citation?: Citation;
}

/**
 * Words copied exactly from a source, cut only at the ends and at most 400
 * characters. A stranger wrote them. Only the brackets of a link whose address
 * stands elsewhere in the document are gone: `[WSGI]` is quoted as `WSGI`.
 */
export interface StoryQuote extends CutEnds {
  text: string;
  /** Id of the source. */
  source: string;
}

export const STORY_REASON_KINDS = ["bug", "need", "speed", "security", "design", "simplify", "upkeep", "docs", "undo"] as const;
/** What a change was for. `design` covers structure and trade-offs, `upkeep` covers dependencies and tooling, `undo` takes an earlier change back. */
export type StoryReasonKind = typeof STORY_REASON_KINDS[number];

export const STORY_BASES = ["stated", "linked", "inferred"] as const;
/**
 * How a reason is known. `stated`: whoever made the change wrote it down.
 * `linked`: the change points at a problem that someone wrote down. `inferred`:
 * nobody said, and this is what the change itself suggests. A page has to show
 * the last one as a guess.
 */
export type StoryBasis = typeof STORY_BASES[number];

export interface StoryReason {
  kind: StoryReasonKind;
  basis: StoryBasis;
  /** One sentence in Keating's words. Markdown with code spans only. */
  text: string;
  /** The words it rests on; empty only when it is inferred. */
  quotes: StoryQuote[];
}

export const STORY_ROLES = ["started", "maintains", "reviews", "writes", "documents", "reports"] as const;
/** What the record shows someone doing here. */
export type StoryRole = typeof STORY_ROLES[number];

export interface StoryPerson {
  id: string;
  /** The name they work under here: their account's, or the one their commits carry. */
  name: string;
  /** Account name on the forge, when it is known. */
  handle: string | null;
  url: string | null;
  /** `agent` is an AI coding agent that wrote or shared a commit; `bot` is an automated account such as a dependency updater. Neither is listed among the people. */
  kind: "person" | "agent" | "bot";
  /** Most telling first. */
  roles: StoryRole[];
  /** Module paths they changed in the last year, the ones they know best first; at most 4. */
  areas: string[];
  /** ISO-8601 time of the first and the latest thing they did here, as far as the record reaches; null for someone whom only a document of the project names. */
  since: string | null;
  latest: string | null;
}

/**
 * What a turning point was: something new the program can do (`ability`), a
 * mended fault (`fix`) or one that cost people work, data or safety
 * (`incident`), a choice between ways that somebody wrote down (`decision`), a
 * large part written anew (`rewrite`), a version, something taken back, and
 * `change` for everything else.
 */
export const STORY_MOMENT_KINDS = ["beginning", "decision", "release", "rewrite", "incident", "undo", "ability", "fix", "change"] as const;
export type StoryMomentKind = typeof STORY_MOMENT_KINDS[number];

/** The commit, pull request or patch to walk through, named the way its forge does. */
export type StoryChange = RepoChangeRequest;

/** A turning point: a problem, what was decided about it, and what that did to the code. */
export interface StoryMoment {
  /** Stable while its leading source stays the same. */
  id: string;
  kind: StoryMomentKind;
  title: string;
  /** ISO-8601. */
  date: string;
  /** The problem, as it was put by whoever had it. */
  problem: StoryQuote | null;
  /** Why this was done, the best evidence first. */
  reasons: StoryReason[];
  /** What was considered and not done, in the words of the discussion. */
  turnedDown: StoryQuote[];
  people: Array<{ person: string; part: "raised" | "made" | "reviewed" | "discussed" }>;
  /** Paths of the modules it changed most, as they are called today. */
  modules: string[];
  /** Files it changed that are still here, most important first; at most 12. */
  paths: string[];
  change: StoryChange | null;
  /** Ids of everything it was read from, most telling first. */
  sources: string[];
}

/** A run of recent changes with one purpose. */
export interface StoryThread {
  id: string;
  title: string;
  /** ISO-8601 time of its first and latest change. */
  from: string;
  to: string;
  /** Still going on: changed in the last thirty days of the record, or it has an open pull request. */
  open: boolean;
  people: string[];
  modules: string[];
  reasons: StoryReason[];
  /** Ids of its commits and pull requests, newest first. */
  changes: string[];
}

/** A stretch of time in which the work had one character. */
export interface StoryEra {
  id: string;
  from: string;
  to: string;
  title: string;
  /** What the work was about. Markdown with code spans only. */
  summary: string;
  /** Module paths: where most of the work went, what appeared, and what was removed. */
  busiest: string[];
  appeared: string[];
  removed: string[];
  /** Ids of people whose first change here falls in it. */
  joined: string[];
  /** Ids of its turning points, oldest first. */
  moments: string[];
}

/** One file's record. */
export interface StoryFilePulse {
  /**
   * Steps in which it changed and how often, as pairs, oldest first: `[3, 1, 9, 4]` is one change in step 3 and
   * four in step 9. Changes under earlier names count, so the first step is when it appeared, as far as the record reaches.
   */
  changes: number[];
  /** Changes in the last 90 days of the record. */
  recent: number;
  /** How many of all its changes were fixes. */
  fixes: number;
}

/** How much changed where, step by step from the beginning of the record to its end. */
export interface StoryPulse {
  /** Weeks for a record of up to 80 of them, so that a young repository has a shape too; months for a longer one. */
  step: "week" | "month";
  /** YYYY-MM-DD: the first day of the first step, a Monday or the first of a month, in UTC. */
  start: string;
  /** Commits in each step. */
  all: number[];
  /** For each module of the index, by position: changes in each step. Empty when the source cannot tell which files a commit touched. */
  modules: number[][];
  /** For each file of the index, by position; null when the record does not reach it. */
  files: Array<StoryFilePulse | null>;
  /**
   * The first step for which `modules` and `files` can speak, when the changed files are known only for the latest
   * part of the record. What came before is counted in `all` alone. Absent when they are known from the beginning.
   */
  filesFrom?: number;
}

export const STORY_TRENDS = ["new", "busy", "mending", "settling", "settled"] as const;
/** `mending`: mostly fixes. `settling`: it was busy and has gone quiet. `settled`: much used and long unchanged. */
export type StoryTrend = typeof STORY_TRENDS[number];

/** Where it is going. */
export interface StoryDirection {
  /** What is happening to the parts that stand out, the most telling first. */
  parts: Array<{ module: string; trend: StoryTrend; /** One sentence. Markdown with code spans only. */ text: string }>;
  /** Ids of open issues that many people support or discuss. */
  wanted: string[];
  /** What its makers say comes next, from a roadmap, a milestone or an unreleased part of the changelog. */
  planned: StoryQuote[];
}

/** Published work the repository says it rests on. */
export interface StoryFoundation {
  /** `arxiv:1706.03762`, `doi:10.1145/3368089`, `rfc:9110`, `pep:8`, or the address of anything else. */
  id: string;
  kind: "paper" | "standard" | "article";
  /** As the repository or the publisher gives it; null when neither does. */
  title: string | null;
  url: string;
  /** Where the repository refers to it: first the place `words` are from, then code before documents; at most 6. */
  citations: Citation[];
  /** The sentence around the reference that says most, as plain text; empty when every reference stands alone. */
  words: string;
}

/** How to join in. */
export interface StoryTakingPart {
  /** Path of the contributing guide and of the code of conduct. */
  guide: string | null;
  conduct: string | null;
  /** How decisions are made, in its own words. */
  decisions: StoryQuote | null;
  /** From a CODEOWNERS or MAINTAINERS file: who looks after which paths, as the file writes them; "everything", or "everything else", where it names none. Teams are left out. */
  owners: Array<{ paths: string; people: string[] }>;
  /** Ids of open issues marked as good to begin with. */
  firstIssues: string[];
}

/** What was read, so that nobody takes a part for the whole. */
export interface StoryCoverage {
  commits: number;
  /** Every commit was read, back to the first. */
  complete: boolean;
  /** ISO-8601 times of the oldest and newest commit read. */
  from: string | null;
  to: string | null;
  issues: number;
  pulls: number;
  /** What was left out and why, one sentence each, in words a learner can use. */
  gaps: string[];
}

export interface CodebaseStory {
  schemaVersion: typeof STORY_SCHEMA_VERSION;
  repo: IndexReference;
  /** Path of the one folder that all of it is about; absent for a whole repository. */
  folder?: string;
  /** ISO-8601 time the forge was read. Issues and people can change without a new commit. */
  readAt: string;
  coverage: StoryCoverage;
  /** Why it exists, in its makers' words: from the README, the first commits or the first release; at most 4. */
  purpose: StoryQuote[];
  /** Whoever another part of the story names, and the people most active now. */
  people: StoryPerson[];
  /** Everything another part of the story names. */
  sources: StorySource[];
  /** Oldest first. */
  eras: StoryEra[];
  /** Oldest first; at most 40. */
  moments: StoryMoment[];
  /** What is being worked on, latest first; at most 12. */
  threads: StoryThread[];
  pulse: StoryPulse;
  direction: StoryDirection;
  foundations: StoryFoundation[];
  takingPart: StoryTakingPart;
}

/* ── What a story is built from ──────────────────────────────────────────── */

/** A commit as a history source hands it over. Text and names come from strangers. */
export interface HistoryCommit {
  sha: string;
  /** The whole message. */
  message: string;
  /** Name the commit carries, without the e-mail address. */
  author: string;
  /** Account on the forge, when the source knows it. */
  handle: string | null;
  /** Names from `Co-authored-by` trailers, without addresses. */
  coAuthors: string[];
  /** ISO-8601. */
  date: string;
  /** More than one for a merge. */
  parents: number;
  /** Absent when the source cannot tell without another request, and for a merge, whose files its own commits list. */
  files?: HistoryFile[];
  /** Its page on the forge, when it has one. */
  url?: string;
  /** The merge that brought it in, when it came through one: a pull request merged with all its commits. */
  mergedIn?: string;
  /** Name of whoever put it into the repository, when that is not the author: a maintainer who took in a patch. */
  appliedBy?: string;
}

/** What one commit did to one file. */
export interface HistoryFile {
  path: string;
  previousPath?: string;
  additions: number;
  deletions: number;
  /** The commit created it. Left out by a source that does not tell, and then only a complete record shows what was new. */
  isNew?: true;
}

/** An issue or a pull request. */
export interface HistoryDiscussion {
  kind: "issue" | "pull";
  number: number | string;
  title: string;
  body: string;
  /** Account name. */
  author: string | null;
  url: string;
  openedAt: string;
  closedAt: string | null;
  state: "open" | "closed" | "merged";
  labels: string[];
  comments: number;
  /** Reactions in favour. */
  support: number;
  /** For a merged pull request: the commit it became. */
  mergeCommit?: string;
  /** The replies that were read, oldest first. */
  replies?: Array<{ author: string | null; body: string; date: string }>;
}

export interface HistoryRelease {
  tag: string;
  title: string;
  body: string;
  url: string | null;
  date: string;
  author: string | null;
}

/** What was asked for when a commit was made with an AI agent, from a recorded session such as Entire keeps. */
export interface HistorySession {
  /** The recorder's id for it. */
  id: string;
  commit: string;
  date: string;
  /** What the person asked for, in order, with secrets and addresses already taken out. */
  prompts: string[];
  agent: string | null;
  url: string | null;
}

/** When one account committed, counted by the source for commits it does not list one by one. */
export interface HistoryActivity {
  /** Account name. */
  handle: string;
  /** Weeks with commits, oldest first: the first day of the week as YYYY-MM-DD, and how many. */
  weeks: Array<[start: string, commits: number]>;
}

/** Everything that was read about how a repository came to be. */
export interface RepositoryHistory {
  /** Newest first, with none left out between the first and the last of them. */
  commits: HistoryCommit[];
  /** Every commit back to the first is in `commits`. */
  complete: boolean;
  /**
   * The one folder that `commits` are about, when the source listed only those that changed it. They need not say which
   * files that were. A history of the whole repository is narrowed to a folder by the files its commits name.
   */
  folder?: string;
  /** The repository on a forge that the numbers in its commits belong to, when the index is of a folder that does not say. */
  home?: Pick<RepoIdentity, "kind" | "owner" | "name">;
  /** ISO-8601 time that the record reaches to, when nothing in `commits` is as late. */
  until?: string;
  /** The very first commits, newest first, when the ones between them and `commits` were not read. */
  beginnings?: HistoryCommit[];
  /** How the work was spread over the whole life of the repository, when `commits` does not reach back to its beginning. */
  activity?: HistoryActivity[];
  discussions: HistoryDiscussion[];
  releases: HistoryRelease[];
  sessions: HistorySession[];
  /** ISO-8601. */
  readAt: string;
  /** What could not be read, one plain sentence each. */
  gaps: string[];
  /**
   * Where accounts have their pages: the address that ends with an account's name, such as `https://github.com/`, or
   * the address of each account by its name. Absent when they have none.
   */
  accounts?: string | Readonly<Record<string, string>>;
  /**
   * The accounts that the forge itself names as looking after the repository, whether or not they show up in the rest
   * of the record; absent when it does not say, and then the story can only judge by what people did.
   */
  keepers?: readonly string[];
}
