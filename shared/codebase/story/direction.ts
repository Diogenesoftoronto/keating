/** Where the project is going: what its parts are doing, what people ask for, and what its makers say comes next. */
import { markdownHeadings, restructuredHeadings } from "../analyse/markdown.js";
import { baseName } from "../classify.js";
import { compareText } from "../hash.js";
import { splitLines } from "../lex.js";
import type { HistoryDiscussion, StoryDirection, StoryPulse, StoryQuote } from "../story-types.js";
import type { FileTexts } from "../types.js";
import { isBot } from "./accounts.js";
import type { Material } from "./changes.js";
import type { ChangelogEntry } from "./documents.js";
import { itemQuote, itemWorth } from "./notes.js";
import { seenFrom } from "./places.js";
import { isSameQuote, type Sources } from "./sources.js";
import { fitQuote, plainLine, quoteAround, readability, readable, sentencesOf, withoutReference, withoutReferences } from "./text.js";
import { readTrends } from "./trends.js";

const MOST_WANTED = 6;
const MOST_PLANNED = 5;

export function readDirection(material: Material, pulse: StoryPulse, sources: Sources, changelogs: readonly ChangelogEntry[]): StoryDirection {
  return {
    parts: readTrends(material, pulse),
    wanted: mostWanted(material.history.discussions).map((issue) => sources.discussion(issue)),
    planned: readPlans(material, sources, changelogs),
  };
}

/** A label that says an issue is a question, is settled already, or waits for whoever opened it. */
const ANSWERED = /question|support|duplicate|invalid|won['’]?t ?fix|not planned|stale|needs? (?:more )?info|awaiting (?:response|reply)|waiting for|cannot reproduce|can['’]t reproduce/i;
/** An issue that a program or the makers keep for themselves. */
const LIST = /\b(?:dependency dashboard|renovate|roadmap|tracking issue|release (?:plan|checklist)|meta[- ]issue)\b/i;

export const isOpenIssue = ({ kind, state, author, title }: HistoryDiscussion) => kind === "issue" && state === "open" && !(author && isBot(author, author)) && !LIST.test(title);

/** Open issues that several people support or talk about, those with the most behind them first. */
function mostWanted(discussions: readonly HistoryDiscussion[]): HistoryDiscussion[] {
  const weight = ({ support, comments }: HistoryDiscussion) => support * 2 + comments;
  return discussions.filter((issue) => isOpenIssue(issue) && (issue.support >= 3 || issue.comments >= 5) && !issue.labels.some((label) => ANSWERED.test(label)))
    .sort((a, b) => weight(b) - weight(a) || compareText(String(a.number), String(b.number))).slice(0, MOST_WANTED);
}

const ROADMAP = /^(?:road-?map|todo|plans?|future|what'?s-?next|next-?steps)(?:\.(?:md|markdown|rst|adoc|txt))?$/i;
/** A section about what is still to come. */
const COMING = /^\W*(?:\d+[.)]?\s*)?(?:(?:the |our |project |public )?road-?map|(?:what(?:['’]s| is) )?(?:coming )?next(?: steps?| up)?|coming (?:soon|up)|upcoming(?: features?| work)?|planned(?: features?| work)?|plans?(?: for (?:the )?future)?|future(?: work| plans?| directions?)?|to-?dos?(?: list)?|not (?:yet )?(?:done|implemented|supported)(?: yet)?|in progress|now|later|soon|short[- ]term|long[- ]term|goals for .{1,20})\b.{0,30}$/i;
/** A section about what is behind them. */
const DONE = /\b(?:done|shipped|completed?|finished|released|delivered|past|history|archived?|previous|changelog|non-goals?|not planned|rejected|won['’]?t)\b|✅|☑/i;
/** An item that says of itself that it is done. */
const TICKED = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[xX]\]|✅|☑|✔|~~)|\((?:done|shipped|completed)\)\s*$|\b(?:done|shipped)\s*[.!]?\s*$/i;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+(?:\[ ?\]\s+)?(\S.*)$/;

/** What the makers say they will do: a roadmap first, then what the changelog lists for a version that is not out yet. */
function readPlans({ files, index, changes }: Material, sources: Sources, changelogs: readonly ChangelogEntry[]): StoryQuote[] {
  const found: StoryQuote[] = [];
  const add = (text: string | null | undefined, source: () => string) => { if (text && found.length < MOST_PLANNED && !found.some((quote) => isSameQuote(quote, { text }))) found.push({ text, source: source() }); };

  const roadmaps = [...files.keys()].filter((path) => ROADMAP.test(baseName(path)) && seenFrom(index.repo.subpath, path).split("/").length <= 3 && !/(?:^|\/)(?:node_modules|vendor|fixtures?|tests?|examples?)\//i.test(path)).sort((a, b) => Number(!/road/i.test(a)) - Number(!/road/i.test(b)) || a.split("/").length - b.split("/").length || compareText(a, b));
  for (const path of [...roadmaps.slice(0, 2), ...(index.readme ? [index.readme.path] : [])]) {
    for (const { text, line, endLine, title } of comingIn(files, path, roadmaps.includes(path))) add(text, () => sources.lines("document", path, line, endLine, title));
  }

  const main = changelogs[0]?.path;
  const pending = changelogs.filter(({ version, path }) => version === null && path === main).slice(0, 1).flatMap((entry) => entry.items.map((item) => ({ entry, item, worth: itemWorth(item, changes, null) })));
  for (const { entry, item } of pending.filter(({ worth }) => worth > 0.3).sort((a, b) => b.worth - a.worth || a.item.line - b.item.line).slice(0, found.length ? 3 : MOST_PLANNED)) {
    const quote = itemQuote(item);
    add(quote?.text, () => sources.lines("document", entry.path, quote?.line ?? item.line, item.endLine, "Not released yet"));
  }
  return found;
}

export interface Coming { text: string; line: number; endLine: number; title: string }

/** Someone says what they want or mean to do. */
const INTENDS = /\b(?:will|next|plan(?:s|ned|ning)?|want|would like|going to|hope|aim|goal|intend|until|upcoming|future|ongoing|under ?way|in progress|working on|need to|should)\b/i;
/** They say so themselves: "we want to …", "the plan is …". */
const MEANS_TO = /\b(?:we|i)(?:['’](?:d|re|ll|m))?(?: \w+){0,2} (?:want|would like|like to|plan|hope|aim|intend|need to|going to|working on|will)\b|\b(?:the|our) (?:\w+ )?(?:plan|goal|aim|idea|intention|next step) is\b|\bwork is (?:ongoing|under ?way|in progress)\b/i;
/** Words about the document or the list that follows, and not about the project. */
const ABOUT_ITSELF = /^(?:this|the) (?:document|page|file|roadmap|section|list|project board)\b|\b(?:the following|listed (?:here|below)|as follows|below|pull requests?|contribut\w+|maintainers|feature requests?|target dates?)\b/i;
/** Parts of a roadmap that say how to use it. */
const ABOUT_HELP = /\?\s*$|^(?:how|about|introduction|help|contributing|legend|notes?|table of contents|contents|process)\b/i;

/** What one document says is still to come, in its own order: from its parts about that, or from all of a roadmap except what is done. */
export function comingIn(files: FileTexts, path: string, isRoadmap: boolean): Coming[] {
  const raw = files.get(path);
  if (raw === undefined) return [];
  const text = withoutReferences(raw);
  const lines = splitLines(text);
  const headings = /\.rst$/i.test(path) ? restructuredHeadings(text) : markdownHeadings(text);
  const [top] = headings;
  const coming = headings.filter((heading) => heading !== top && COMING.test(heading.title) && !DONE.test(heading.title));
  const isIn = (line: number, heading: { line: number; endLine: number }) => heading.line <= line && heading.endLine >= line;
  const isWanted = ({ line }: { line: number }) => coming.length ? coming.some((heading) => isIn(line, heading)) : isRoadmap;
  const isOut = ({ line }: { line: number }) => headings.some((heading) => heading !== top && isIn(line, heading) && (DONE.test(heading.title) || ABOUT_HELP.test(heading.title)));
  /** Each heading with the lines of its own, up to the next one. */
  const parts = (headings.length ? headings : isRoadmap ? [{ line: 0, endLine: lines.length, title: path, level: 1 }] : [])
    .map(({ line, endLine, title }, at) => ({ line, title, to: Math.min(endLine, (headings[at + 1]?.line ?? Infinity) - 1) })).filter((part) => isWanted(part) && !isOut(part));

  const found = parts.map(({ line: above, to, title }): Coming[] => {
    const told: Coming[] = [];
    const name = plainLine(title) || path;
    const body = lines.slice(above, to).join("\n");
    const prose = readable(body);
    const sentences = sentencesOf(prose);
    const found = (cue: RegExp) => sentences.slice(0, 12).findIndex((sentence) => !sentence.isItem && readability(sentence.text) >= 0.6 && cue.test(sentence.text) && !ABOUT_ITSELF.test(sentence.text) && !/[:?]$/.test(sentence.text));
    const own = found(MEANS_TO);
    const at = own < 0 ? found(INTENDS) : own;
    const quote = at < 0 ? null : quoteAround(prose, sentences, at, INTENDS);
    const start = quote && !ABOUT_ITSELF.test(quote) ? body.indexOf(quote) : -1;
    if (quote && start >= 0) { const line = above + body.slice(0, start).split("\n").length; told.push({ text: quote, line, endLine: line + quote.split("\n").length - 1, title: name }); }
    /* Its items, those at the top of each list. */
    let indent = Infinity;
    for (let line = above + 1; line <= Math.min(to, above + 300) && told.length < MOST_PLANNED; line += 1) {
      const item = ITEM.exec(lines[line - 1]!);
      if (!item) { if (!lines[line - 1]!.trim()) indent = Infinity; continue; }
      if (item[1]!.length > indent) continue;
      indent = item[1]!.length;
      if (TICKED.test(lines[line - 1]!)) continue;
      let end = line;
      while (end < to && end < line + 8 && /^\s{2,}\S/.test(lines[end]!) && !ITEM.test(lines[end]!)) end += 1;
      const said = readable(withoutReference([item[2]!, ...lines.slice(line, end)].join("\n").trimEnd()));
      const first = sentencesOf(said, true)[0];
      const words = first && !first.isCut && readability(first.text) >= 0.35 && !ABOUT_ITSELF.test(first.text) ? fitQuote(first.text) : null;
      if (words) told.push({ text: words, line, endLine: end, title: name });
    }
    return told;
  });
  /* One thing from each part before a second one from any. */
  const chosen: Coming[] = [];
  for (let round = 0; chosen.length < MOST_PLANNED && found.some((told) => told.length > round); round += 1) for (const told of found) if (told[round] && chosen.length < MOST_PLANNED) chosen.push(told[round]!);
  return chosen.sort((a, b) => a.line - b.line);
}
