/** Everything a story refers to, each thing once, and the exact words taken from it. */
import { citeLines } from "../cite.js";
import type { HistoryCommit, HistoryDiscussion, HistoryRelease, HistorySession, StoryQuote, StorySource } from "../story-types.js";
import type { Material } from "./changes.js";
import { MAX_TITLE, plainLine, webAddress } from "./text.js";

export interface Sources {
  commit(commit: HistoryCommit): string;
  discussion(discussion: HistoryDiscussion): string;
  release(release: HistoryRelease): string;
  session(session: HistorySession): string;
  /** Lines of a document or of code in this repository. */
  lines(kind: "document" | "code", path: string, startLine: number, endLine: number, title: string, date?: string | null): string;
  get(id: string): StorySource | undefined;
  /** The sources with these ids, oldest first and undated ones last. */
  pick(ids: ReadonlySet<string>): StorySource[];
}

const isoDate = (date: string | null): string | null => { const time = date === null ? NaN : Date.parse(date); return Number.isNaN(time) ? null : new Date(time).toISOString(); };

export function createSources({ index, files, people }: Material): Sources {
  const held = new Map<string, StorySource>();
  const hold = (source: StorySource): string => { if (!held.has(source.id)) held.set(source.id, source); return source.id; };
  const personOf = (name: string | null, handle: string | null) => { const one = people.find(name, handle); return one ? one.id : null; };
  return {
    commit: (commit) => hold({
      id: `commit:${commit.sha}`, kind: "commit", title: plainLine(commit.message) || commit.sha.slice(0, 7), url: commit.url ? webAddress(commit.url) : null, date: isoDate(commit.date), by: personOf(commit.author, commit.handle),
    }),
    discussion: ({ kind, number, title, url, openedAt, closedAt, state, author }) => hold({
      id: `${kind}:${number}`, kind, title: plainLine(title) || `${kind === "pull" ? "Pull request" : "Issue"} ${number}`, url: webAddress(url),
      date: isoDate(kind === "pull" && state === "merged" ? closedAt ?? openedAt : openedAt), by: personOf(null, author), state,
    }),
    release: ({ tag, title, url, date, author }) => hold({ id: `release:${plainLine(tag, 120)}`, kind: "release", title: plainLine(title) || plainLine(tag), url: url ? webAddress(url) : null, date: isoDate(date), by: author ? personOf(author, author) : null }),
    session: ({ id, prompts, url, date }) => hold({ id: `session:${plainLine(id, 120)}`, kind: "session", title: plainLine(prompts[0] ?? "", 120) || "A recorded session", url: url ? webAddress(url) : null, date: isoDate(date), by: null }),
    lines: (kind, path, startLine, endLine, title, date = null) => hold({
      id: `${kind}:${path}#${startLine}`, kind, title: plainLine(title, MAX_TITLE) || path, url: null, date: isoDate(date), by: null, citation: citeLines(index, path, files.get(path)!, startLine, endLine),
    }),
    get: (id) => held.get(id),
    pick: (ids) => [...ids].flatMap((id) => held.get(id) ?? []).sort((a, b) => (a.date === null ? 1 : 0) - (b.date === null ? 1 : 0) || (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : 0) || (a.id < b.id ? -1 : 1)),
  };
}

/** Whether two quotes say the same thing, so that one of them can go. */
export function isSameQuote(a: StoryQuote | null, b: StoryQuote | null): boolean {
  if (!a || !b) return false;
  const [one, other] = [a.text, b.text].map((text) => text.toLowerCase().replace(/\W+/g, " ").trim());
  return one === other || one!.includes(other!) || other!.includes(one!);
}
