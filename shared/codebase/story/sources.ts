/** Everything a story refers to, each thing once, and the exact words taken from it. */
import { citeLines } from "../cite.js";
import { normaliseNewlines } from "../hash.js";
import { splitLines } from "../lex.js";
import type { HistoryCommit, HistoryDiscussion, HistoryRelease, HistorySession, StoryQuote, StorySource } from "../story-types.js";
import type { CodebaseIndex, FileTexts } from "../types.js";
import { readMessage } from "./messages.js";
import { cutsOf, plainLine, webAddress } from "./text.js";

export interface Sources {
  commit(commit: HistoryCommit): string;
  discussion(discussion: HistoryDiscussion): string;
  release(release: HistoryRelease): string;
  session(session: HistorySession): string;
  /** Lines of a document or of code in this repository. */
  lines(kind: "document" | "code", path: string, startLine: number, endLine: number, title: string, date?: string | null): string;
  get(id: string): StorySource | undefined;
  /** A quote with its ends marked where the sentence it is from goes on without it. */
  marked(quote: StoryQuote): StoryQuote;
  /** The sources with these ids, oldest first and undated ones last. */
  pick(ids: ReadonlySet<string>): StorySource[];
}

export interface SourceOptions {
  /** The id of whoever a name or an account belongs to. Without it nobody is named. */
  personOf?: (name: string | null, handle: string | null) => string | null;
  /** What lines of a document or of code are cited from. */
  cite?: { index: CodebaseIndex; files: FileTexts };
}

const isoDate = (date: string | null): string | null => { const time = date === null ? NaN : Date.parse(date); return Number.isNaN(time) ? null : new Date(time).toISOString(); };

/** The first line of a message. GitHub writes "Merge pull request #12 from …" there, and what the change was called below it. */
function titleOf({ message, sha }: HistoryCommit): string {
  const first = plainLine(message);
  if (/^Merge(?:d in\b| pull request\b| PR\b)/i.test(first)) { const { title, pull } = readMessage(message); if (title && pull) return `${title} (#${pull})`; }
  return first || sha.slice(0, 7);
}

export function createSources({ personOf = () => null, cite }: SourceOptions = {}): Sources {
  const held = new Map<string, StorySource>();
  /** All of what each says, which no quote takes along. */
  const wholes = new Map<string, () => string>();
  const hold = (source: StorySource, whole: () => string): string => { if (!held.has(source.id)) { held.set(source.id, source); wholes.set(source.id, whole); } return source.id; };
  return {
    commit: (commit) => hold({
      id: `commit:${commit.sha}`, kind: "commit", title: titleOf(commit), url: commit.url ? webAddress(commit.url) : null, date: isoDate(commit.date), by: personOf(commit.author, commit.handle),
    }, () => commit.message),
    discussion: ({ kind, number, title, body, replies = [], url, openedAt, closedAt, state, author }) => hold({
      id: `${kind}:${number}`, kind, title: plainLine(title) || `${kind === "pull" ? "Pull request" : "Issue"} ${number}`, url: webAddress(url),
      date: isoDate(kind === "pull" && state === "merged" ? closedAt ?? openedAt : openedAt), by: personOf(null, author), state,
    }, () => [title, body, ...replies.map((reply) => reply.body)].join("\n\n")),
    release: ({ tag, title, body, url, date, author }) => hold({ id: `release:${plainLine(tag, 120)}`, kind: "release", title: plainLine(title) || plainLine(tag), url: url ? webAddress(url) : null, date: isoDate(date), by: author ? personOf(author, author) : null }, () => body),
    session: ({ id, prompts, url, date }) => hold({ id: `session:${plainLine(id, 120)}`, kind: "session", title: plainLine(prompts[0] ?? "", 120) || "A recorded session", url: url ? webAddress(url) : null, date: isoDate(date), by: null }, () => prompts.join("\n\n")),
    lines: (kind, path, startLine, endLine, title, date = null) => {
      const text = cite?.files.get(path);
      if (!cite || text === undefined) throw new RangeError(`${path} is not among the files that can be cited.`);
      return hold({ id: `${kind}:${path}#${startLine}`, kind, title: plainLine(title) || plainLine(path) || "A file without a name", url: null, date: isoDate(date), by: null, citation: citeLines(cite.index, path, text, startLine, endLine) }, () => splitLines(text).slice(Math.max(0, startLine - 2)).join("\n"));
    },
    get: (id) => held.get(id),
    marked: (quote) => ({ ...quote, ...cutsOf(quote.text, normaliseNewlines(wholes.get(quote.source)?.() ?? "")) }),
    pick: (ids) => [...ids].flatMap((id) => held.get(id) ?? []).sort((a, b) => (a.date === null ? 1 : 0) - (b.date === null ? 1 : 0) || (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : 0) || (a.id < b.id ? -1 : 1)),
  };
}

/** Whether two quotes say the same thing, so that one of them can go. */
export function isSameQuote(a: Pick<StoryQuote, "text"> | null, b: Pick<StoryQuote, "text"> | null): boolean {
  if (!a || !b) return false;
  const [one, other] = [a.text, b.text].map((text) => text.toLowerCase().replace(/\W+/g, " ").trim());
  return one === other || one!.includes(other!) || other!.includes(one!);
}
