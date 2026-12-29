/**
 * What people asked for when they changed the code, from the sessions that
 * Entire (https://docs.entire.io) records behind a repository's commits.
 *
 * A commit names its record in a trailer, `Entire-Checkpoint: <id>`. The record
 * is a small tree in git: on a ref of its own, or, before Entire 0.10, in a
 * folder of the branch `entire/checkpoints/v1`. Only its three small files are
 * read here, never the transcript. Everything in them was written by strangers,
 * so it is checked, cut to size and cleaned before it goes anywhere.
 */
import { cleanWords, clip, plainText } from "./plain.js";
import { isGitHubOwner, isGitHubRepoName } from "./ref.js";
import { closeness, requestIn, type CommitAbout } from "./requests.js";
import { isSafeRepoPath } from "./source.js";
import type { HistorySession } from "./story-types.js";
import { isTimestamp } from "./validate.js";

/** Settings a repository commits when it uses Entire. */
export const ENTIRE_SETTINGS = ".entire/settings.json";

const SHORT_ID = "[0-9a-f]{12}";
/** A ULID: its first ten characters are the time, so the first of all is at most 7. */
const LONG_ID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
const ID = new RegExp(`^(?:${SHORT_ID}|${LONG_ID})$`);
const TRAILER = new RegExp(`(?:^|\\s)Entire-Checkpoint:[ \\t]*(${SHORT_ID}|${LONG_ID})(?!\\S)`, "g");
/** A squashed pull request carries one trailer for each commit it was made of. */
const MAX_IDS = 20;

export function isCheckpointId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

/** Ids of the records a commit message names, in the order it names them. */
export function checkpointIds(message: string): string[] {
  return [...new Set([...message.matchAll(TRAILER)].map((match) => match[1]!))].slice(0, MAX_IDS);
}

/** One of the places a record can be: a ref, and a folder in its tree ("" for the top). */
export interface CheckpointPlace {
  ref: string;
  folder: string;
}

/** Where to look for a record, the likeliest place first. */
export function checkpointPlaces(id: string): CheckpointPlace[] {
  const own = { ref: `refs/entire/checkpoints/${id.slice(-2)}/${id}`, folder: "" };
  return id.length === 12 ? [own, { ref: "refs/heads/entire/checkpoints/v1", folder: `${id.slice(0, 2)}/${id.slice(2)}` }] : [own];
}

/** The repository that holds the records, when they are kept apart from the code. */
export interface RecordsHome {
  provider: "github" | "gitlab";
  owner: string;
  repo: string;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** Reads `.entire/settings.json`. Null when the records stay with the code, or the file says nothing usable. */
export function recordsHome(settings: string): RecordsHome | null {
  const options = parse(settings)?.strategy_options;
  const remote = isObject(options) ? options.checkpoint_remote : null;
  if (!isObject(remote) || (remote.provider !== "github" && remote.provider !== "gitlab") || typeof remote.repo !== "string") return null;
  const [owner, repo, ...rest] = remote.repo.trim().split("/");
  return owner && repo && !rest.length && isGitHubOwner(owner) && isGitHubRepoName(repo) ? { provider: remote.provider, owner, repo } : null;
}

export interface RecordFile {
  text: string;
  /** Only the end of it: the file was longer than was asked for. */
  cut?: true;
}

/**
 * Reads a file from one ref's tree. Resolves with null when the ref or the file
 * is not there, and rejects when nobody could tell. `last` is the most bytes
 * that are wanted, from the end of the file.
 */
export type ReadRecordFile = (ref: string, path: string, options: { last: number; signal?: AbortSignal }) => Promise<RecordFile | null>;

/** One session in a record. */
export interface RecordedSession {
  /** Its folder in the record, which is also its number: "0" is the first. */
  folder: string;
  /** Entire's id of the whole session, which can run through many commits. */
  session: string | null;
  /** ISO-8601. */
  date: string | null;
  agent: string | null;
  model: string | null;
  /** Files it changed. Empty when the record does not say. */
  files: string[];
  /** The session had begun before the work in this record, so some of its requests can belong to earlier commits. */
  begunEarlier: boolean;
  /** Requests that say what is wanted, in the words that were typed, oldest first. */
  requests: string[];
  /** Messages left out: written by a tool, or too short or vague to mean anything alone. */
  leftOut: number;
}

export interface RecordedCheckpoint {
  id: string;
  /** Where it was found. */
  place: CheckpointPlace;
  branch: string | null;
  /** Files changed in all its sessions. */
  files: string[];
  /** Oldest first. Sessions in which one agent reviewed another's work are not among them. */
  sessions: RecordedSession[];
}

const METADATA_BYTES = 256 * 1024;
/** The newest requests are at the end, and the longest files hold thousands of messages that tools wrote. */
const PROMPT_BYTES = 64 * 1024;
const MAX_SESSIONS = 6;
const MAX_FILES = 400;
const MAX_REQUESTS = 40;
const SEPARATOR = "\n\n---\n\n";
/** Sessions an agent ran to look at the work rather than to do it. What they were asked is not why the code is there. */
const LOOKING = new Set(["agent_review", "agent_investigate"]);

const label = (value: unknown, max: number): string | null => typeof value === "string" ? clip(cleanWords(value).replace(/\s+/g, " "), max) || null : null;
const paths = (value: unknown): string[] => Array.isArray(value) ? value.filter(isSafeRepoPath).slice(0, MAX_FILES) : [];

/**
 * Reads one record. Resolves with null when it is nowhere to be found or cannot
 * be read as one. Rejects only when `read` does, so a lost connection is not
 * mistaken for a record that does not exist.
 */
export async function readCheckpoint(id: string, read: ReadRecordFile, signal?: AbortSignal): Promise<RecordedCheckpoint | null> {
  if (!isCheckpointId(id)) return null;
  for (const place of checkpointPlaces(id)) {
    const inside = (path: string) => place.folder ? `${place.folder}/${path}` : path;
    const file = await read(place.ref, inside("metadata.json"), { last: METADATA_BYTES, ...(signal ? { signal } : {}) });
    const root = file && !file.cut ? parse(file.text) : null;
    if (!root || root.checkpoint_id !== id) continue;
    const listed = Array.isArray(root.sessions) ? root.sessions : [];
    // Its folders are numbered in order. The paths written beside them are a stranger's, so they are not followed.
    const folders = listed.flatMap((entry, index) => isObject(entry) && typeof entry.prompt === "string" && entry.prompt ? [String(index)] : []).slice(-MAX_SESSIONS);
    const sessions = await Promise.all(folders.map(async (folder): Promise<RecordedSession | null> => {
      const [about, words] = await Promise.all([
        read(place.ref, inside(`${folder}/metadata.json`), { last: METADATA_BYTES, ...(signal ? { signal } : {}) }),
        read(place.ref, inside(`${folder}/prompt.txt`), { last: PROMPT_BYTES, ...(signal ? { signal } : {}) }),
      ]);
      const facts = about && !about.cut ? parse(about.text) : null;
      if (!facts || !words || LOOKING.has(String(facts.kind))) return null;
      const start = facts.checkpoint_transcript_start ?? facts.transcript_lines_at_start;
      return {
        folder, session: label(facts.session_id, 100), date: isTimestamp(facts.created_at) ? facts.created_at as string : null,
        agent: label(facts.agent, 60), model: label(facts.model, 100), files: paths(facts.files_touched),
        begunEarlier: typeof start === "number" && start > 0, ...requestsIn(words),
      };
    }));
    return { id, place, branch: label(root.branch, 200), files: paths(root.files_touched), sessions: sessions.filter((session) => session !== null) };
  }
  return null;
}

/** The messages of a `prompt.txt` that say what is wanted. */
function requestsIn({ text, cut }: RecordFile): Pick<RecordedSession, "requests" | "leftOut"> {
  const messages = plainText(text).split(SEPARATOR);
  // The first one lost its beginning when only the end of the file was read.
  if (cut && messages.length > 1) messages.shift();
  const said = messages.filter((message) => message.trim());
  const requests = [...new Set(said.map(requestIn).filter((request) => request !== null))].slice(-MAX_REQUESTS);
  return { requests, leftOut: said.length - requests.length };
}

export interface BehindOptions {
  /** Only sessions that changed this file, or whose record does not say which files they changed. */
  path?: string;
  /** Where one session's requests can be read by anyone; null when they are only on this device. */
  address?: (checkpoint: RecordedCheckpoint, session: RecordedSession) => string | null;
}

/**
 * What was asked for behind one commit. A session holds many messages, some of
 * them about other work, so a request counts only when it shares telling words
 * with the commit's message or the names of its files.
 */
export function sessionsBehind(checkpoint: RecordedCheckpoint, commit: CommitAbout, options: BehindOptions = {}): HistorySession[] {
  const { path, address } = options;
  return checkpoint.sessions.flatMap((session): HistorySession[] => {
    if (path && session.files.length && !session.files.includes(path)) return [];
    const files = commit.files?.length ? commit.files.map((file) => file.path) : session.files;
    const only = !session.begunEarlier && session.requests.length === 1;
    const prompts = session.requests.filter((request) => closeness(request, commit, files, only) >= 1);
    if (!prompts.length) return [];
    return [{
      id: `${checkpoint.id}-${session.folder}`, commit: commit.sha, date: session.date ?? commit.date, prompts,
      agent: session.agent, url: address?.(checkpoint, session) ?? null,
    }];
  });
}

export interface ReadSessionsOptions extends Pick<BehindOptions, "address"> {
  signal?: AbortSignal;
  /** Most records to read. 40 by default. */
  limit?: number;
}

/** When none of the first few records can be found, the repository keeps them to itself, and the rest are not asked for. */
const TRIED_FIRST = 3;
const READ_AT_ONCE = 6;

/**
 * The recorded requests behind a list of commits, in the order of the commits,
 * for a repository's story. A record that is missing or broken is passed over.
 */
export async function readSessions(commits: readonly CommitAbout[], read: ReadRecordFile, options: ReadSessionsOptions = {}): Promise<HistorySession[]> {
  const { signal, address, limit = 40 } = options;
  const wanted = new Map<string, CommitAbout>();
  for (const commit of commits) for (const id of checkpointIds(commit.message)) if (!wanted.has(id) && wanted.size < limit) wanted.set(id, commit);
  const waiting = [...wanted];
  const found: Array<HistorySession[] | null> = [];
  while (waiting.length && !(found.length === TRIED_FIRST && found.every((sessions) => sessions === null))) {
    found.push(...await Promise.all(waiting.splice(0, found.length ? READ_AT_ONCE : TRIED_FIRST).map(async ([id, commit]) => {
      const checkpoint = await readCheckpoint(id, read, signal);
      return checkpoint && sessionsBehind(checkpoint, commit, address ? { address } : {});
    })));
  }
  return found.flatMap((sessions) => sessions ?? []);
}
