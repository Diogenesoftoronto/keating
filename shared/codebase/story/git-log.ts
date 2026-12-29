/**
 * The history of a repository from one `git log`: every commit with its whole
 * message, and every file it changed with renames followed. Pure text in,
 * record out; `src/core/codebase-story.ts` runs git.
 */
import type { HistoryCommit, HistoryFile, HistoryRelease } from "../story-types.js";
import { isCommitId, isTimestamp } from "../validate.js";
import { agentAt, isSharedAddress } from "./accounts.js";
import { markMerges } from "./history.js";
import { MAX_READ, plainLine, withoutPrivate } from "./text.js";

/** Nothing git prints for a commit can hold a NUL, so a NUL ends every field. */
const MARK = "commit";
const FIELDS = ["%H", "%P", "%aN", "%aE", "%aI", "%cN", "%cE", "%cI", "%B"];

/**
 * What to ask git for, after `git -C <directory>`. A revision may follow. The
 * flags undo any setting of the reader's own that would change the output.
 */
export const GIT_LOG_ARGUMENTS: readonly string[] = [
  "-c", "log.showSignature=false", "log", "-z", "--date-order", "--numstat", "-M", "--diff-merges=off", "--no-color", "--no-ext-diff", "--no-textconv", "--no-notes", "--encoding=UTF-8",
  `--format=tformat:%x00${MARK}%x00${FIELDS.join("%x00")}`,
];

/** What to ask git for to learn the tags that the current commit holds, newest first. */
export const GIT_TAG_ARGUMENTS: readonly string[] = [
  "for-each-ref", "--merged=HEAD", "--sort=-creatordate", "--format=%(refname:strip=2)%00%(creatordate:iso-strict)%00%(taggername)%00%(contents)%00", "refs/tags",
];

/** A first import can hold every file of a project; more than this in one commit says nothing more. */
const MAX_FILES = 20_000;
const DAY = 86_400_000;

export interface GitLogOptions {
  /** The page of a commit on its forge, or null when it has none. */
  commitUrl?: (sha: string) => string | null;
}

export interface GitLogParser {
  /** Take the next piece of git's output, cut anywhere. */
  push(chunk: string): void;
  /** How many commits have been read so far. */
  readonly count: number;
  /** The commits, newest first. Call it once, after the last piece. */
  end(): HistoryCommit[];
}

/** Reads the output of `git log` as it arrives, so that a long history never has to be held twice. */
export function createGitLogParser(options: GitLogOptions = {}): GitLogParser {
  const commits: HistoryCommit[] = [];
  const parents = new Map<string, string[]>();
  const names = createNames();
  let rest = "";
  /** Fields of the commit whose header is being read; null between commits. */
  let header: string[] | null = null;
  let files: HistoryFile[] | null = null;
  /** The counts of a rename whose two names come next. */
  let rename: { additions: number; deletions: number; from: string | null } | null = null;

  const take = (field: string) => {
    if (header) {
      header.push(field);
      if (header.length < FIELDS.length) return;
      files = begin(header);
      header = null;
      return;
    }
    if (rename) {
      if (rename.from === null) { rename.from = field; return; }
      const { additions, deletions, from } = rename;
      rename = null;
      if (files && files.length < MAX_FILES) files.push({ path: field, previousPath: from, additions, deletions });
      return;
    }
    if (field === MARK) { header = []; files = null; return; }
    const change = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(field);
    if (!change) return;
    const [additions, deletions] = [Number(change[1]) || 0, Number(change[2]) || 0];
    if (!change[3]) rename = { additions, deletions, from: null };
    else if (files && files.length < MAX_FILES) files.push({ path: change[3], additions, deletions });
  };

  const begin = (fields: readonly string[]): HistoryFile[] | null => {
    const [sha, parentList, author, address, written, committer, committerAddress, committed, body] = fields as [string, string, string, string, string, string, string, string, string];
    if (!isCommitId(sha)) return null;
    const date = commitDate(written, committed);
    if (!date) return null;
    const above = parentList.split(" ").filter(Boolean);
    parents.set(sha, above);
    const made = names.read(author, address);
    const applied = names.read(committer, committerAddress);
    const changed: HistoryFile[] = [];
    const url = options.commitUrl?.(sha) ?? null;
    commits.push({
      sha, message: withoutAddresses(body.slice(0, MAX_READ)).trimEnd(), author: made.name, handle: made.handle, coAuthors: coAuthorsOf(body, names), date, parents: above.length,
      ...(above.length > 1 ? {} : { files: changed }), ...(url ? { url } : {}),
      // GitHub itself commits what is merged on its pages, which says nothing about a person.
      ...(applied.name && applied.name !== made.name && !/^GitHub$/i.test(applied.name) ? { appliedBy: applied.name } : {}),
    });
    return changed;
  };

  return {
    get count() { return commits.length; },
    push(chunk) {
      const text = rest + chunk;
      let from = 0;
      for (let at = text.indexOf("\0"); at >= 0; at = text.indexOf("\0", from)) { take(text.slice(from, at)); from = at + 1; }
      rest = text.slice(from);
    },
    end() {
      if (rest) take(rest);
      rest = "";
      markMerges(commits, parents);
      return commits;
    },
  };
}

/** The whole output of `git log` at once. */
export function parseGitLog(output: string, options?: GitLogOptions): HistoryCommit[] {
  const parser = createGitLogParser(options);
  parser.push(output);
  return parser.end();
}

/** When the work was done: the author's time, unless a wrong clock put it after the commit itself or before git existed. */
function commitDate(written: string, committed: string): string | null {
  const [author, committer] = [isTimestamp(written) ? Date.parse(written) : NaN, isTimestamp(committed) ? Date.parse(committed) : NaN];
  const plausible = (time: number) => time > Date.UTC(1980, 0, 1) && time < Date.UTC(2100, 0, 1);
  if (plausible(author) && !(author > committer + DAY)) return new Date(author).toISOString();
  return plausible(committer) ? new Date(committer).toISOString() : null;
}

/** Names by address, so that one person who changed machines or names stays one person. Addresses never leave here. */
function createNames(): { read(name: string, address: string): { name: string; handle: string | null } } {
  const known = new Map<string, string>();
  return {
    read(raw, address) {
      const key = address.trim().toLowerCase();
      const agent = agentAt(key);
      if (agent) return { name: agent, handle: null };
      const handle = /^(?:\d+[+-])?([a-z\d](?:[a-z\d_.-]*[a-z\d])?(?:\[bot\])?)@users\.noreply\.(?:github|gitlab)\.com$/.exec(key) ? /^(?:\d+[+-])?([^@]+)@/.exec(address.trim())![1]! : null;
      const name = plainLine(raw, 100).replace(/^["'“]+|["'”]+$/g, "") || handle || "";
      // Git lists the newest first, so the first name seen for an address is the one they use now.
      if (isSharedAddress(key)) return { name, handle };
      const current = known.get(key);
      if (current === undefined && name) known.set(key, name);
      return { name: current ?? name, handle };
    },
  };
}

function coAuthorsOf(message: string, names: ReturnType<typeof createNames>): string[] {
  const found = [...message.matchAll(/^\s*co-authored-by:\s*([^<\n]*?)\s*<([^<>\n]*)>/gim)].slice(0, 50).map(([, name, address]) => names.read(name!, address!).name);
  return [...new Set(found.filter(Boolean))];
}

/** A message with the addresses in its trailers and text taken out, so that none is ever stored. */
export function withoutAddresses(message: string): string {
  return message.includes("@") ? message.split("\n").map((line) => line.includes("@") ? withoutPrivate(line).trimEnd() : line).join("\n") : message;
}

/** Read the output of `git for-each-ref` for tags as releases. A tag has no page and seldom a note; a changelog says more. */
export function parseGitTags(output: string): HistoryRelease[] {
  const fields = output.split("\0");
  const found: HistoryRelease[] = [];
  for (let at = 0; at + 3 < fields.length; at += 4) {
    const [tag, date, tagger, note] = [fields[at]!.trim(), fields[at + 1]!, fields[at + 2]!, fields[at + 3]!];
    if (!tag || tag.length > 200 || !isTimestamp(date)) continue;
    const body = withoutAddresses(note.slice(0, MAX_READ).replace(/-----BEGIN [A-Z ]*SIGNATURE-----[\s\S]*$/, "")).trim();
    // Without a tagger the text is that of the tagged commit, not a note about the release.
    found.push({ tag, title: tag, body: tagger ? body : "", url: null, date: new Date(date).toISOString(), author: tagger ? plainLine(tagger, 100) || null : null });
  }
  return found;
}
