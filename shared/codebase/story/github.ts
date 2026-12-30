/**
 * The past of a GitHub repository, as far as a visitor without a token can read
 * it. Such a visitor may ask sixty questions an hour, and opening the
 * repository has used a few, so a whole story takes at most ten of them, and
 * three searches, which have a limit of their own. What could not be read is
 * said in `gaps`. Nothing is asked twice, except once for the count of a
 * repository's commits when GitHub was still working on it.
 */
import { createGitHubAsk, gitHubCommit, gitHubDiscussion, notUnderstood, type GitHubAskOptions, type GitHubReply } from "../github-history.js";
import { isObject, isoTime, textOf } from "../http.js";
import { cleanWords } from "../plain.js";
import { commitId } from "../servers.js";
import { RepoSourceError } from "../source.js";
import type { HistoryActivity, HistoryCommit, HistoryDiscussion, HistoryRelease, RepositoryHistory } from "../story-types.js";
import { isBot } from "./accounts.js";
import { markMerges, mostTelling, NO_FILES, type HistoryReader } from "./history.js";
import { readPatches } from "./patch.js";
import { MAX_READ, plainLine, webAddress } from "./text.js";

const PAGE = 100;
/** Questions a whole story takes at most, besides its searches. */
const COST = 10;
/** And when it is asked only for what people said. */
const TALK_COST = 5;
/** A history of up to this many pages is read whole. */
const WHOLE_PAGES = 3;
/** GitHub's count of who committed when lists every week of a hundred people, also the empty ones. */
const MAX_ACTIVITY_BYTES = 40 * 1024 * 1024;
/** The discussions whose replies are read, one question each, and how many replies one needs: two or three people settle little. */
const DISCUSSED = 2;
const LEAST_REPLIES = 6;
/** What GitHub's count is asked for, as a gap names it. */
const SPREAD = "how the work was spread over the years";

export interface GitHubHistoryTarget {
  owner: string;
  repo: string;
  /** The commit the index was built from. The default branch when it is left out. */
  sha?: string | null;
  /** The folder the index is limited to. Only the commits that changed it are listed then. */
  subpath?: string;
  /** Ask for what people said, and of the commits only for the accounts behind the latest. */
  onlyTalk?: boolean;
}

export interface GitHubHistoryOptions extends GitHubAskOptions {
  /** The time to put on the record; the clock's when it is left out. */
  now?: () => number;
}

export function createGitHubHistoryReader({ owner, repo, sha = null, subpath = "", onlyTalk = false }: GitHubHistoryTarget, { now = Date.now, ...options }: GitHubHistoryOptions = {}): HistoryReader {
  const ask = createGitHubAsk(options);
  const repository = `repos/${owner}/${repo}`;
  const at = sha ? `&sha=${encodeURIComponent(sha)}` : "";
  const here = `${at}${subpath ? `&path=${encodeURIComponent(subpath)}` : ""}`;
  const parents = new Map<string, string[]>();
  const commitsIn = (reply: GitHubReply | null): HistoryCommit[] => {
    if (!Array.isArray(reply?.value)) throw notUnderstood("the commit list");
    return reply.value.flatMap((value) => {
      const commit = gitHubCommit(value);
      if (!commit) return [];
      const { parent: _first, ...kept } = commit;
      if (isObject(value) && Array.isArray(value.parents)) parents.set(kept.sha, value.parents.flatMap((parent) => isObject(parent) ? commitId(parent.sha) ?? [] : []));
      return [kept];
    });
  };
  const spread = (signal?: AbortSignal) => ask(`${repository}/stats/contributors`, signal, { limit: MAX_ACTIVITY_BYTES }).then(activityIn);
  const search = async (words: string, order: string, signal?: AbortSignal) => {
    const reply = await ask(`search/issues?q=${encodeURIComponent(`repo:${owner}/${repo} ${words}`)}&${order}`, signal);
    return isObject(reply?.value) && Array.isArray(reply.value.items) ? reply.value.items.flatMap((item) => gitHubDiscussion(item) ?? []) : [];
  };

  return {
    name: "GitHub",
    cost: onlyTalk ? TALK_COST : COST,
    async allowance(signal) {
      const reply = await ask("rate_limit", signal);
      const { core } = isObject(reply?.value) && isObject(reply.value.resources) ? reply.value.resources : {};
      if (!isObject(core)) return null;
      const [left, most, resetAt] = [Number(core.remaining), Number(core.limit), Number(core.reset) * 1000];
      return [left, most, resetAt].every(Number.isSafeInteger) ? { left, most, resetAt } : null;
    },
    async read(signal) {
      const first = await ask(`${repository}/commits?per_page=${PAGE}${here}`, signal);
      if (!first) throw new RepoSourceError({ code: "not_found", what: sha ? "ref" : "repository" }, sha ? `${owner}/${repo} has no commit ${sha.slice(0, 7)} that GitHub still lists.` : `GitHub has no public repository ${owner}/${repo}.`);
      const commits = commitsIn(first);
      const { pages } = first;
      const missed: Array<{ what: string; isLimit: boolean }> = [];
      /** What fails after the first answer is left out and said, rather than losing what has been read. */
      const attempt = async <T>(what: string, work: Promise<T>, otherwise: T): Promise<T> => {
        try { return await work; } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof RepoSourceError)) throw error;
          missed.push({ what, isLimit: error.detail.code === "rate_limited" });
          return otherwise;
        }
      };
      const page = (number: number) => ask(`${repository}/commits?per_page=${PAGE}&page=${number}${here}`, signal).then(commitsIn);
      const isWhole = pages <= WHOLE_PAGES;

      const oldest = commits.at(-1);
      const [more, last, releases, discussed, wanted, merged, firstIssues, counted] = await Promise.all([
        onlyTalk ? null : isWhole ? attempt("the older commits", Promise.all(Array.from({ length: pages - 1 }, (_, position) => page(position + 2))), null) : [],
        // GitHub counts nobody's work by folder, and without that count the first commits cannot be joined to the latest.
        isWhole || subpath || onlyTalk ? [] : attempt("the first commits", page(pages), []),
        attempt("the releases", ask(`${repository}/releases?per_page=50`, signal).then(releasesIn), []),
        attempt("the most discussed issues", ask(`${repository}/issues?state=all&sort=comments&direction=desc&per_page=60`, signal).then((reply) => Array.isArray(reply?.value) ? reply.value.flatMap((item) => gitHubDiscussion(item) ?? []) : []), []),
        attempt("the most wanted issues", search("is:issue is:open", "sort=reactions-%2B1&order=desc&per_page=30", signal), []),
        attempt("the merged pull requests", search(`is:pr is:merged${isWhole || onlyTalk || !oldest ? "" : ` merged:>=${oldest.date.slice(0, 10)}`}`, `sort=${isWhole || onlyTalk ? "comments" : "updated"}&order=desc&per_page=${PAGE}`, signal), []),
        attempt("the issues to begin with", search("is:issue is:open label:\"good first issue\",\"good-first-issue\",\"help wanted\",\"first-timers-only\"", "sort=created&order=desc&per_page=12", signal), []),
        isWhole || subpath || onlyTalk ? [] : attempt(SPREAD, spread(signal), []),
      ]);
      const complete = isWhole && more !== null;
      if (more) for (const commit of more.flat()) commits.push(commit);
      markMerges(commits, parents);

      const root = complete && !subpath ? commits.filter((commit) => commit.parents === 0).at(-1) : undefined;
      const discussions = [...new Map([...merged, ...wanted, ...firstIssues, ...discussed].map((one) => [String(one.number), one])).values()];
      const [base, head] = [commits.at(-1)?.sha, commits[0]?.sha];
      const talked = mostTelling(discussions, LEAST_REPLIES).slice(0, DISCUSSED);
      const [files, began, ...replies] = await Promise.all([
        // Between two commits to a folder lie all the others, and a comparison would bring those as well.
        base && head && base !== head && !subpath && !onlyTalk ? attempt("which files the commits changed", ask(`${repository}/compare/${base}...${head}`, signal, { patch: true }).then((reply) => typeof reply?.value === "string" ? readPatches(reply.value) : null), null) : null,
        // A comparison leaves out what it starts from, and the first commit is where everything began.
        root ? attempt("what the first commit held", ask(`${repository}/commits/${root.sha}`, signal).then((reply) => filesIn(reply?.value)), null) : null,
        ...talked.map((one) => attempt("what was said about the most discussed changes", ask(`${repository}/issues/${one.number}/comments?per_page=60`, signal).then(repliesIn), [])),
      ]);
      // By now GitHub has often finished counting.
      const activity = counted ?? await attempt(SPREAD, spread(signal), []);
      talked.forEach((one, position) => { if (replies[position]!.length) one.replies = replies[position]!; });
      if (files) for (const commit of commits) { const changed = files.get(commit.sha); if (changed && commit.parents < 2) commit.files = changed; }
      // On its own it would look as if all the work had gone where the first commit went.
      if (root && began && (files || commits.length < 2)) root.files = began;

      const beginnings = last.length ? last : null;
      if (beginnings) markMerges(beginnings, parents);
      return {
        commits, complete, ...(subpath ? { folder: subpath } : {}), discussions, releases, sessions: [], readAt: new Date(now()).toISOString(), accounts: "https://github.com/",
        ...(beginnings ? { beginnings } : {}), ...(activity?.length ? { activity } : {}),
        gaps: gapsOf({ onlyTalk, latest: commits.length, first: last.length, total: isWhole ? commits.length : (pages - 1) * PAGE + last.length, complete, isFolder: subpath !== "", hasFiles: files !== null || commits.length < 2, activity: activity === null ? "late" : activity.length ? "read" : "missed", discussions: discussions.length, missed }),
      };
    },
    async readPath(path, signal) {
      const reply = await ask(`${repository}/commits?path=${encodeURIComponent(path)}&per_page=${PAGE}${at}`, signal);
      if (!reply) throw new RepoSourceError({ code: "not_found", what: "path" }, `GitHub knows no changes to ${path}.`);
      // GitHub says that the path changed in each of them, and not by how much.
      return commitsIn(reply).map((commit) => commit.parents > 1 ? commit : { ...commit, files: [{ path, additions: 0, deletions: 0 }] });
    },
  };
}

interface Reach {
  /** Nobody was asked for the commits, so nothing is missing of them. */
  onlyTalk: boolean;
  latest: number;
  first: number;
  total: number;
  complete: boolean;
  /** The commits are those that changed one folder. */
  isFolder: boolean;
  hasFiles: boolean;
  /** How the work was spread over the years between: known, not yet counted, or not answered. */
  activity: "read" | "late" | "missed";
  discussions: number;
  missed: ReadonlyArray<{ what: string; isLimit: boolean }>;
}

function gapsOf({ onlyTalk, latest, first, total, complete, isFolder, hasFiles, activity, discussions, missed }: Reach): string[] {
  const number = (count: number) => count.toLocaleString("en-GB");
  const gaps: string[] = [];
  if (!complete && !onlyTalk) {
    // Only the last page says how many commits it holds.
    const all = total > latest ? ` of ${first ? "" : "more than "}${number(total)}` : "";
    if (activity !== "read") gaps.push(`Only the latest ${number(latest)}${all} commits${isFolder ? " to this folder" : ""} were read, so the beginnings are missing.`);
    else gaps.push(`Only the latest ${number(latest)}${first ? ` and the first ${number(first)}` : ""}${all} commits were read. What came ${first ? "between" : "before"} is told from releases, discussions and the changelog.`, `How much was done in the years ${first ? "between" : "before"} is GitHub's own count. It leaves out merges, and everyone but the hundred accounts with the most commits.`);
    if (activity === "late") gaps.push("GitHub was still counting how the work was spread over the years. It is usually ready a minute later.");
  }
  if (isFolder && !onlyTalk) gaps.push("GitHub lists what changed this folder under the name it has now. What its files went through before they were moved here is missing.");
  if (!hasFiles && !onlyTalk) gaps.push(NO_FILES);
  if (discussions >= 60) gaps.push("Of the issues and pull requests, only the most discussed, the most wanted and the latest were read.");
  const list = (some: ReadonlyArray<{ what: string }>) => { const names = [...new Set(some.map(({ what }) => what))]; return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`; };
  const [limited, failed] = [missed.filter(({ isLimit }) => isLimit), missed.filter(({ isLimit }) => !isLimit)];
  if (limited.length) gaps.push(`GitHub's limit for this hour was used up before it could be asked for ${list(limited)}.`);
  if (failed.length) gaps.push(`GitHub did not answer when it was asked for ${list(failed)}.`);
  return gaps;
}

function releasesIn(reply: GitHubReply | null): HistoryRelease[] {
  return (Array.isArray(reply?.value) ? reply.value : []).flatMap((value): HistoryRelease[] => {
    if (!isObject(value) || value.draft === true) return [];
    // Many a page was made long after its version. What GitHub calls its creation is the time of the tagged commit.
    const [tag, [date]] = [textOf(value.tag_name), [value.created_at, value.published_at].flatMap((time) => isoTime(time) ?? []).sort((a, b) => Date.parse(a) - Date.parse(b))];
    if (!tag || !date) return [];
    const login = isObject(value.author) ? textOf(value.author.login) : null;
    return [{ tag: plainLine(tag, 120), title: plainLine(textOf(value.name) ?? tag), body: cleanWords((textOf(value.body) ?? "").slice(0, MAX_READ)), url: typeof value.html_url === "string" ? webAddress(value.html_url) : null, date, author: login && !isBot(login, login) ? login : null }];
  });
}

function repliesIn(reply: GitHubReply | null): NonNullable<HistoryDiscussion["replies"]> {
  return (Array.isArray(reply?.value) ? reply.value : []).flatMap((value) => {
    const [body, date] = isObject(value) ? [textOf(value.body), isoTime(value.created_at)] : [null, null];
    const login = isObject(value) && isObject(value.user) ? textOf(value.user.login) : null;
    return body && date && !(login && isBot(login, login)) ? [{ author: login && /^[\w.-]{1,60}$/.test(login) ? login : null, body: cleanWords(body.slice(0, 6000)), date }] : [];
  });
}

/** Who committed in which weeks. Null while GitHub is still working that out, which it begins to do when it is first asked. */
function activityIn(reply: GitHubReply | null): HistoryActivity[] | null {
  if (!reply) return [];
  if (!Array.isArray(reply.value)) return null;
  return reply.value.flatMap((value): HistoryActivity[] => {
    const login = isObject(value) && isObject(value.author) ? textOf(value.author.login) : null;
    if (!isObject(value) || !login || !Array.isArray(value.weeks)) return [];
    const weeks = value.weeks.flatMap((week): HistoryActivity["weeks"] => isObject(week) && Number(week.c) > 0 && Number.isSafeInteger(week.w) && (week.w as number) > 0 && (week.w as number) < 1e11 ? [[new Date((week.w as number) * 1000).toISOString().slice(0, 10), Number(week.c)]] : []);
    return weeks.length ? [{ handle: login, weeks: weeks.sort((a, b) => a[0] < b[0] ? -1 : 1) }] : [];
  });
}

function filesIn(value: unknown): NonNullable<HistoryCommit["files"]> {
  return (isObject(value) && Array.isArray(value.files) ? value.files : []).flatMap((file) => {
    const path = isObject(file) ? textOf(file.filename) : null;
    return isObject(file) && path ? [{ path, additions: Number(file.additions) || 0, deletions: Number(file.deletions) || 0, ...(file.status === "added" ? { isNew: true as const } : {}) }] : [];
  });
}
