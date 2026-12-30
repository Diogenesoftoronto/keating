/** What a repository writes down about itself in files: its changelog and its decision records. */
import { markdownHeadings, restructuredHeadings, type Heading } from "../analyse/markdown.js";
import { baseName } from "../classify.js";
import { compareText } from "../hash.js";
import { splitLines } from "../lex.js";
import type { CodebaseIndex, FileTexts } from "../types.js";
import { numbersIn } from "./messages.js";
import { plainLine, withoutReferences } from "./text.js";

export interface ChangelogItem {
  /** Exactly as written, without the mark in front. */
  text: string;
  line: number;
  endLine: number;
  /** Heading it stands under inside its version, such as "Breaking changes"; "" for none. */
  under: string;
  /** The item it is a part of, when that only names what its parts have in common, such as "remove:". `text` runs from there to the end of this one. */
  lead?: { label: string; text: string; line: number };
  /** Issues and pull requests it names. */
  numbers: string[];
}

/** What a version's notes say in sentences before they list anything. */
export interface Intro {
  text: string;
  line: number;
  endLine: number;
}

export interface ChangelogEntry {
  path: string;
  /** Null for what has not been released yet. */
  version: string | null;
  /** YYYY-MM-DD, when the document gives it. */
  date: string | null;
  line: number;
  endLine: number;
  intro: Intro | null;
  items: ChangelogItem[];
}

const VERSION = /^\W{0,3}(?:(?:version|release|v|[a-z][\w.@/-]{1,40})[\s-]*v?)?(\d+\.\d+(?:\.\d+)*(?:[-.]?(?:a|b|rc|alpha|beta|dev|pre|post)[\w.-]*)?)\b/i;
const UNRELEASED = /^\W*(?:unreleased|upcoming|next(?: release| version)?|tbd|in development|head|main|master|(?:version )?\d+\.\d+(?:\.(?:\d+|x))*.{0,20}\b(?:unreleased|tbd|in development))\b/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function dateIn(text: string): string | null {
  const iso = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(text);
  const pad = (value: string | number) => String(value).padStart(2, "0");
  const real = (year: string, month: number, day: string) => { const written = `${year}-${pad(month)}-${pad(day)}`; return month >= 1 && month <= 12 && !Number.isNaN(Date.parse(written)) ? written : null; };
  if (iso) return real(iso[1]!, Number(iso[2]), iso[3]!);
  const named = /\b(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{1,2})(?:st|nd|rd|th)?)?,?\s+(\d{4})\b/i.exec(text);
  const day = named?.[1] ?? named?.[3];
  return named && day ? real(named[4]!, MONTHS.findIndex((month) => month.startsWith(named[2]!.toLowerCase())) + 1, day) : null;
}

const headingsOf = (path: string, text: string): Heading[] => /\.rst$/i.test(path) ? restructuredHeadings(text) : markdownHeadings(text);
/** Numbers as documents write them: `#12`, `:pr:`12``, `GH-12`, or a link. */
const namedIn = (text: string, home: string | null): string[] => { const { closes, mentions } = numbersIn(text.replace(/:(?:pr|issue|gh|ghpr|pull|ticket|user)s?:`#?(\d+)`/gi, " #$1 "), home); return [...closes, ...mentions]; };

const CHANGELOG = /^(?:change[-_ ]?logs?|changes|history|version[-_ ]?history|update[-_ ]?logs?|news|what'?s[-_ ]?new|release[-_ ]?notes?|releases)(?:\.(?:md|markdown|rst|txt))?$/i;

/** The versions of every changelog in the repository, the main one first, each newest first as written. `home` as in `readMessage`. */
export function readChangelogs(files: FileTexts, home: string | null = null): ChangelogEntry[] {
  const paths = [...files.keys()].filter((path) => CHANGELOG.test(baseName(path)) && !/(?:^|\/)(?:node_modules|vendor|fixtures?|tests?|examples?)\//i.test(path))
    .sort((a, b) => a.split("/").length - b.split("/").length || compareText(a, b)).slice(0, 20);
  return paths.flatMap((path) => readChangelog(path, withoutReferences(files.get(path)!), home));
}

function readChangelog(path: string, text: string, home: string | null): ChangelogEntry[] {
  const lines = splitLines(text);
  const headings = headingsOf(path, text);
  const found: ChangelogEntry[] = [];
  headings.forEach((heading, at) => {
    const isOpen = UNRELEASED.test(heading.title);
    const version = isOpen ? null : VERSION.exec(heading.title)?.[1] ?? null;
    if (!isOpen && version === null) return;
    const inside = headings.slice(at + 1).filter(({ line, level }) => line <= heading.endLine && level > heading.level);
    const next = headings[at + 1];
    const intro = lines.slice(heading.line, Math.min(heading.endLine, (next?.line ?? Infinity) - 1, heading.line + 6)).join("\n");
    const pending = isOpen || /^\s*(?:unreleased|tbd|in development)\b/im.test(intro);
    const items = listItems(lines, heading.line + 1, heading.endLine).map((item): ChangelogItem => ({
      ...item, under: plainLine(inside.filter(({ line }) => line < item.line).at(-1)?.title ?? labelAbove(lines, item.line, heading.line), 80), numbers: namedIn(item.text, home),
    }));
    const end = Math.min(items[0]?.line ?? Infinity, next?.line ?? Infinity, heading.endLine + 1, heading.line + 80) - 1;
    const said = lines.slice(heading.line, end).join("\n");
    found.push({ path, version: pending ? null : version, intro: /[a-z]{3}/i.test(said) ? { text: said, line: heading.line + 1, endLine: Math.max(heading.line + 1, end) } : null, date: dateIn(heading.title) ?? (/^\s*(?:released|date|\d{4}|_)/im.test(intro) ? dateIn(intro) : null), line: heading.line, endLine: heading.endLine, items });
  });
  return found;
}

/** `Bug fixes:` on a line of its own names what follows as a heading would. */
function labelAbove(lines: readonly string[], line: number, top: number): string {
  for (let at = line - 1; at > top; at -= 1) {
    const text = lines[at - 1]!.trim();
    if (/^[\w*_ ()/-]{3,40}:?\**$/.test(text) && /:|\*\*/.test(text) && !/^[-*+] /.test(text)) return text.replace(/[*_:]/g, "").trim();
  }
  return "";
}

type Listed = Pick<ChangelogItem, "text" | "line" | "endLine" | "lead">;
/** An item that only names what the ones in it have in common: "remove:", "**core**:". */
const LABEL = /^(?:\*\*)?`?([\w@/. -]{2,40}?)`?(?::(?:\*\*)?|\*\*:?)$/;

/** The items of the lists between two lines, each with what is nested in it. The parts of an item that only names them are items themselves. */
function listItems(lines: readonly string[], from: number, to: number): Listed[] {
  const found: Listed[] = [];
  let open: { line: number; indent: number; first: string; rest: string[] } | null = null;
  const close = () => {
    if (!open) return;
    const { line, first, rest } = open;
    while (rest.length && !rest.at(-1)!.trim()) rest.pop();
    open = null;
    const label = LABEL.exec(first.trim())?.[1];
    const parts = label && rest.length ? listItems(lines, line + 1, line + rest.length) : [];
    if (label && parts.length) for (const part of parts) found.push({ ...part, lead: part.lead ?? { label, text: lines.slice(line - 1, part.endLine).join("\n").replace(/^\s*\S+\s+/, "").trimEnd(), line } });
    else if (first.trim()) found.push({ text: [first, ...rest].join("\n").trimEnd(), line, endLine: line + rest.length });
  };
  let fenced = false;
  for (let at = from; at <= to; at += 1) {
    const line = lines[at - 1] ?? "";
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced;
    const item: RegExpExecArray | null = fenced ? null : /^(\s*)(?:[-*+•]|\d{1,3}[.)])(\s+)(\S.*)$/.exec(line);
    const current: { line: number; indent: number; first: string; rest: string[] } | null = open;
    if (item && (!current || item[1]!.length <= current.indent)) { close(); open = { line: at, indent: item[1]!.length, first: item[3]!, rest: [] }; continue; }
    if (!current) continue;
    if (line.trim() && /^\S/.test(line) && !(lines[at - 2] ?? "").trim()) { close(); continue; }
    current.rest.push(line);
  }
  close();
  return found;
}

export interface DecisionRecord {
  path: string;
  title: string;
  /** As the record puts it, in lower case: "accepted", "superseded", "rejected"; "" when it does not say. */
  status: string;
  date: string | null;
  sections: Array<{ title: string; line: number; endLine: number; text: string }>;
}

const RECORD_PATH = /(?:^|\/)(?:adrs?|decisions?|(?:architecture|architectural|design)[-_]?(?:decisions?|records?|docs?)(?:[-_]records?)?|rfcs?|rfds?|proposals|enhancements)\/(?:[^/]+\/)*[^/]*\d[^/]*\.(?:md|markdown|rst|adoc|txt)$/i;

/** Decision records: numbered documents in a folder for them, or any document laid out as one. */
export function readDecisions(files: FileTexts): DecisionRecord[] {
  const found: DecisionRecord[] = [];
  for (const path of [...files.keys()].sort(compareText)) {
    if (!/\.(?:md|markdown|rst|adoc|txt)$/i.test(path) || /(?:^|\/)(?:readme|index|template)\b/i.test(path) || /template/i.test(baseName(path))) continue;
    const isNamed = RECORD_PATH.test(path);
    if (!isNamed && !/(?:^|\/)\d{2,5}[-_][^/]+$/.test(path)) continue;
    const text = withoutReferences(files.get(path)!);
    const lines = splitLines(text);
    const headings = headingsOf(path, text);
    const [first] = headings;
    if (!first) continue;
    const sections = headings.filter(({ level, line }) => line !== first.line && level > first.level && level <= first.level + 1 || (level === first.level && line !== first.line))
      .map(({ title, line, endLine }) => ({ title: plainLine(title, 120), line, endLine, text: lines.slice(line, endLine).join("\n") }));
    const names = sections.map(({ title }) => title.toLowerCase());
    const looksLikeOne = names.some((name) => /^(?:\d+\.\s*)?(?:decision|decision outcome|the decision|resolution)\b/.test(name)) && names.some((name) => /context|problem|motivation|background|consequences|status|considered/.test(name));
    if (!looksLikeOne && !(isNamed && names.some((name) => /motivation|rationale|alternatives|context|problem|background|summary|proposal/.test(name)))) continue;
    const status = sections.find(({ title }) => /^status\b/i.test(title))?.text ?? lines.slice(0, 20).find((line) => /^\W*status\W*:/i.test(line))?.replace(/^\W*status\W*:\W*/i, "") ?? "";
    found.push({
      path, sections, title: plainLine(first.title.replace(/^(?:(?:adr|rfc|decision|record)[\s#:-]*)?\d+(?:[.:)-]|\s*[-–—:])?\s*/i, ""), 160) || plainLine(first.title, 160),
      status: /\b(accepted|approved|superseded|deprecated|rejected|declined|withdrawn|proposed|draft|implemented|final|done)\b/i.exec(status)?.[1]?.toLowerCase() ?? "",
      date: dateIn(lines.slice(0, 12).filter((line) => /date/i.test(line)).join("\n")) ?? dateIn(status),
    });
  }
  return found;
}

/** Documents in which a project speaks about itself, besides its README and its changelog. */
const SPEAKS = /^(?:contributing|code[-_ ]of[-_ ]conduct|governance|maintainers|codeowners|authors|roadmap|philosophy|goals|design|architecture)\b/i;

/**
 * The documents a story is told from, the most telling first, for a copy of a
 * repository that came without its text: what speaks for the whole project,
 * then its decision records, then the rest from the top of the tree down.
 */
export function storyDocuments({ files, readme }: Pick<CodebaseIndex, "files" | "readme">): string[] {
  const rank = (path: string) => path === readme?.path ? 0 : CHANGELOG.test(baseName(path)) || SPEAKS.test(baseName(path)) ? 1 : RECORD_PATH.test(path) ? 2 : 3;
  return files.filter(({ category }) => category === "docs").map(({ path }) => path)
    .sort((a, b) => rank(a) - rank(b) || a.split("/").length - b.split("/").length || compareText(a, b));
}
