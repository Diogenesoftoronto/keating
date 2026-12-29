/** The versions a project put out, from its tags, its release pages, its changelog and its commits, joined by number. */
import type { HistoryRelease } from "../story-types.js";
import type { Change, Material } from "./changes.js";
import type { ChangelogEntry, ChangelogItem, Intro } from "./documents.js";
import type { Sources } from "./sources.js";
import { readable, sentencesOf } from "./text.js";
import { DAY } from "./words.js";

export interface ReleaseRecord {
  /** `2.0`: without a trailing zero that says nothing. */
  label: string;
  /** The parts of its number. */
  numbers: readonly number[];
  time: number;
  /** One that people had to notice: the first of all, or a new major version; for a project before 1.0, a new minor one. */
  isMajor: boolean;
  isFirst: boolean;
  weight: "major" | "minor" | "patch";
  /** What its notes list. */
  items: ChangelogItem[];
  /** What its notes say before the list. */
  intro: Intro | null;
  /** The commit that made it, when one says so. */
  change: Change | null;
  /** Ids of what tells of it: its page or tag, and its entry in the changelog. */
  sources(held: Sources): string[];
  /** The source of one item of its notes, or of what they say first; `from` when the quote begins above the item. */
  cite(held: Sources, item: ChangelogItem | Intro, from?: number): string;
}

const TAG = /^(?<prefix>|.{0,80}?[^\d.])v?(?<version>\d+(?:\.\d+)+)(?<rest>[-.+_]?(?:a|b|c|rc|alpha|beta|dev|pre|preview|next|canary|snapshot|nightly|post|final|ga|release)?[\w.+-]*)$/i;
const PRE = /(?:a|b|c|rc|alpha|beta|dev|pre|preview|next|canary|snapshot|nightly)[\d.-]*/i;

interface Named {
  prefix: string;
  numbers: number[];
  isPre: boolean;
  /** `1.2.0-3`: npm counts like this towards a version, and packages count on from one. Either way, the version without it comes first. */
  isNumbered: boolean;
}

function parseVersion(text: string): Named | null {
  const found = TAG.exec(text.trim())?.groups;
  if (!found) return null;
  // "2.3.x" marks where the work on old versions goes on, and is no version itself.
  if (/^[-.]?x\b|\b(?:maint(?:enance)?|branch|latest)\b/i.test(found.rest ?? "")) return null;
  const numbers = found.version!.split(".").map(Number);
  // A date such as 2024.01.05 counts the days, not the changes; the first two parts still name a release.
  return numbers.some((part) => part > 99_999) ? null : { prefix: (found.prefix ?? "").toLowerCase().replace(/[-_/@ ]+$/, "").replace(/^(?:release|version|ver|rel)$/, ""), numbers, isPre: PRE.test(found.rest ?? "") || /^-0\b/.test(found.rest ?? ""), isNumbered: /^-\d/.test(found.rest ?? "") };
}

const keyOf = (numbers: readonly number[]) => { const parts = [...numbers]; while (parts.length > 2 && parts.at(-1) === 0) parts.pop(); return parts.join("."); };

/** A version by the parts of its number that say something: "2.0" for "2.0.0". */
export const versionLabel = (version: string) => keyOf(version.split(".").map(Number));

/** Every release of the project itself, oldest first; those of single packages inside it are left out unless it has no others. */
export function findReleases(material: Material, changelogs: readonly ChangelogEntry[]): ReleaseRecord[] {
  const { activity, history, changes, index, from, to } = material;
  const tagged = history.releases.flatMap((release) => { const named = parseVersion(release.tag) ?? parseVersion(release.title); return named && !Number.isNaN(Date.parse(release.date)) ? [{ release, named }] : []; });
  const counts = new Map<string, number>();
  for (const { named } of tagged) counts.set(named.prefix, (counts.get(named.prefix) ?? 0) + 1);
  const own = ["", index.repo.name.toLowerCase()].filter((prefix) => counts.has(prefix));
  const prefixes = new Set(own.length ? own : [...counts].sort((a, b) => b[1] - a[1]).slice(0, 1).map(([prefix]) => prefix));

  const found = new Map<string, { numbers: number[]; release: HistoryRelease | null; entry: ChangelogEntry | null; time: number | null }>();
  for (const { release, named } of [...tagged].sort((a, b) => Number(a.named.isNumbered) - Number(b.named.isNumbered))) {
    if (named.isPre || !prefixes.has(named.prefix)) continue;
    const key = keyOf(named.numbers);
    const known = found.get(key);
    if (known && named.isNumbered) continue;
    if (known) { known.time = Math.min(known.time!, Date.parse(release.date)); if (release.body.length > (known.release?.body.length ?? 0)) known.release = release; continue; }
    found.set(key, { numbers: named.numbers, release, entry: null, time: Date.parse(release.date) });
  }
  const main = changelogs[0]?.path;
  for (const entry of changelogs) {
    if (entry.path !== main || entry.version === null) continue;
    const named = parseVersion(entry.version);
    if (!named || named.isPre) continue;
    const key = keyOf(named.numbers);
    const known = found.get(key) ?? { numbers: named.numbers, release: null, entry: null, time: null };
    known.entry ??= entry;
    known.time ??= entry.date ? Date.parse(entry.date) : null;
    found.set(key, known);
  }
  const made = releaseCommits(changes, index.repo.name);
  const sorted = [...found].flatMap(([label, one]) => { const time = one.time ?? made.get(label)?.time ?? null; return time === null || time < from - 400 * DAY || time > to + 30 * DAY ? [] : [{ label, ...one, time: Math.min(to, Math.max(from, time)) }]; })
    .sort((a, b) => a.time - b.time || compareNumbers(a.numbers, b.numbers));

  const has = { major: sorted.some(({ numbers }) => numbers[0]! >= 1) };
  const seen = new Set<string>();
  let highest = 0;
  return sorted.map(({ label, numbers, release, entry, time }, at): ReleaseRecord => {
    const [major = 0, ...rest] = numbers;
    const minor = `${major}.${rest[0] ?? 0}`;
    // Nobody has to give every version a page or a tag, so the number has to say that nothing came before it.
    const isFirst = at === 0 && isFirstNumber(numbers) && (history.complete || activity.length > 0);
    // The first version on record can be any, and one of an older line that comes after a newer one begins nothing.
    const weight = major > highest && (at > 0 || rest.every((part) => part === 0)) ? "major" as const : !seen.has(minor) ? "minor" as const : "patch" as const;
    highest = Math.max(highest, major);
    seen.add(minor);
    const items = entry?.items.length ? entry.items : release ? itemsOf(release.body) : [];
    return {
      label, numbers, time, isFirst, weight, items, change: made.get(label) ?? null, intro: entry ? entry.intro : release ? { text: readable(release.body), line: 1, endLine: 1 } : null,
      // The first version read of a longer history is only the first one that was read.
      isMajor: isFirst || (weight === "major" && (at > 0 || history.complete)) || (weight === "minor" && major === 0 && !(has.major && sorted.length > 40)),
      sources: (held) => [...(release && (release.url || release.body || !entry) ? [held.release(release)] : []), ...(entry ? [entrySource(held, entry)] : [])],
      cite: (held, item, above) => entry && (entry.intro === item || entry.items.some((one) => one === item)) ? held.lines("document", entry.path, above ?? item.line, item.endLine, `Version ${entry.version ?? label}`, new Date(time).toISOString()) : held.release(release!),
    };
  });
}

/** 0.1, 0.0.1 or 1.0, which versions begin with. */
const isFirstNumber = ([major = 0, minor = 0, ...rest]: readonly number[]) => (major === 0 && minor <= 1 && rest.every((part) => part <= 1)) || (major === 1 && minor === 0 && rest.every((part) => part === 0));

const entrySource = (held: Sources, { path, line, endLine, version }: ChangelogEntry) => held.lines("document", path, line, Math.min(endLine, line + 60), `Version ${version ?? ""}`.trim());

/** The commits that say they make a version of this project: "Release 2.0", "bump version to 2.0.1". A new version of something it uses is not one. */
function releaseCommits(changes: readonly Change[], name: string): Map<string, Change> {
  const found = new Map<string, Change>();
  for (const change of changes) {
    if (!change.isRoutine) continue;
    const words = change.title.toLowerCase().replaceAll(name.toLowerCase(), " ").replace(/\s+/g, " ").trim();
    if (!/^(?:\W|\b(?:chore|build|ci|pkg|the|a|new|final|next|to|for|of|package|crate|and|set|update|mark|tag|cut|create|publish(?:ed)?|prepar\w+|bump(?:ed|s|ing)?|release[sd]?|releasing|version|ver|v)\b)*v?\d+\.\d+[\d.]*(?:\W|\b(?:release[d]?|version|final)\b)*$/.test(words)) continue;
    const version = /(\d+\.\d+(?:\.\d+)*)/.exec(words)![1]!;
    if (!found.has(versionLabel(version))) found.set(versionLabel(version), change);
  }
  return found;
}

function compareNumbers(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) - (b[at] ?? 0);
  return 0;
}

/** The notes of a release page as if they stood in a changelog: list items, and the opening sentences when there is no list. */
function itemsOf(body: string): ChangelogItem[] {
  const text = readable(body);
  let under = "";
  const found: ChangelogItem[] = [];
  const lines = text.split("\n");
  lines.forEach((line, at) => {
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? /^\*\*([^*]{2,60})\*\*:?\s*$/.exec(line.trim())?.[1];
    if (heading) { under = heading.replace(/[*_`]/g, "").trim().slice(0, 80); return; }
    const item = /^\s{0,3}(?:[-*+•]|\d{1,3}[.)])\s+(\S.*)$/.exec(line)?.[1];
    // GitHub lists every pull request by itself: "Fix the parser by @someone in https://…".
    if (item) found.push({ text: item.replace(/\s+by @[\w-]+(?:\[bot\])? in (?:https:\/\/\S+|#\d+)\s*$/, ""), line: at + 1, endLine: at + 1, under, numbers: [...item.matchAll(/(?:#|\/(?:pull|issues)\/)(\d{1,7})\b/g)].map(([, number]) => number!) });
  });
  if (!found.length) for (const sentence of sentencesOf(text).slice(0, 4)) found.push({ text: sentence.text, line: 1, endLine: 1, under: "", numbers: [] });
  return found.slice(0, 200);
}
