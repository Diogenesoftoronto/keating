/** How to join in: the guides a repository has, how it decides things, who looks after what, and where to begin. */
import { baseName } from "../classify.js";
import { compareText } from "../hash.js";
import { splitLines } from "../lex.js";
import type { HistoryDiscussion, StoryQuote, StoryTakingPart } from "../story-types.js";
import type { FileTexts } from "../types.js";
import type { Material } from "./changes.js";
import { isOpenIssue } from "./direction.js";
import type { People, Someone } from "./people.js";
import { seenFrom } from "./places.js";
import type { Sources } from "./sources.js";
import { plainLine, quoteAround, readability, readable, sentencesOf, withoutReferences, type Sentence } from "./text.js";

const MOST_ISSUES = 6;
const MOST_OWNED = 12;

export interface FoundTakingPart {
  takingPart: StoryTakingPart;
  /** Everyone who looks after something. */
  people: Set<Someone>;
}

export function readTakingPart({ files, history, index, people }: Material, sources: Sources): FoundTakingPart {
  const paths = index.files.map(({ path }) => path);
  const { subpath } = index.repo;
  const { owners, people: named } = readOwners(files, people.meet, subpath);
  return {
    people: named,
    takingPart: {
      guide: nearest(paths, GUIDE, subpath),
      conduct: nearest(paths, CONDUCT, subpath),
      decisions: howDecided(files, index.readme?.path ?? null, sources, subpath),
      owners,
      firstIssues: firstIssues(history.discussions).map((issue) => sources.discussion(issue)),
    },
  };
}

const GUIDE = /^(?:contributing|contribute|contributors?[-_ ]guide|how[-_ ]to[-_ ]contribute|hacking)(?:\.(?:md|markdown|rst|adoc|txt))?$/i;
const CONDUCT = /^code[-_ ]?of[-_ ]?conduct(?:\.(?:md|markdown|rst|adoc|txt))?$/i;
/** Documents of the project itself, and not of something that it carries along. */
const isOwn = (path: string) => !/(?:^|\/)(?:node_modules|vendor|third[-_]party|fixtures?|tests?|examples?|templates?)\//i.test(path);
const isShelf = (folder: string) => /^(?:\.github|\.gitlab|docs?|documentation|community)$/i.test(folder);

/** The document with such a name that speaks for the whole repository, or for the folder `subpath` of it: at the top, among the forge's own files, or in the documentation. */
function nearest(paths: readonly string[], name: RegExp, subpath: string): string | null {
  const depth = (path: string) => { const folders = seenFrom(subpath, path).split("/").slice(0, -1); return folders.length + (folders.length && !isShelf(folders[0]!) ? 5 : 0); };
  return paths.filter((path) => name.test(baseName(path)) && isOwn(seenFrom(subpath, path)) && depth(path) < 5).sort((a, b) => depth(a) - depth(b) || compareText(a, b))[0] ?? null;
}

/* ── How things are decided ──────────────────────────────────────────────── */

/** Documents that may say it, with how likely they are to. */
const SPEAKS: ReadonlyArray<readonly [name: RegExp, weight: number]> = [[/^(?:governance|decisions?(?:[-_ ]making)?)\b/i, 1.2], [GUIDE, 0.8], [/^(?:maintainers|maintaining)\b/i, 0.4]];
/** Who has a say, and what it takes. */
const DECIDES = new RegExp([
  String.raw`\bconsensus\b(?! (?:builder|council|committee))`, String.raw`\b(?:(?:simple |super-?|by )(?:a )?majority|majority (?:vote|of (?:the )?(?:\w+ ){0,2}(?:votes?|maintainers?|members?|committers?|collaborators?|team|council|committee))|unanimous(?:ly)?|quorum|veto)\b`, String.raw`\bvot(?:e[sd]?|ing)\b`,
  String.raw`\b(?:final|last|ultimate) (?:say|word|decision|call|authority)\b`, String.raw`\bdecisions? (?:is|are|will be|about|on|regarding|should be|making)\b`,
  String.raw`\b(?:decides?|decided) (?:if|whether|what|which|on|by|to)\b`, String.raw`\bha(?:s|ve) the authority\b`, String.raw`\b(?:rfcs?|proposals?|design documents?) (?:process|is|are|must|should|before)\b`,
  String.raw`\b(?:at least )?(?:one|two|three|\d) (?:or more |other |\w+ )?(?:approvals?|approving|maintainers?|reviewers?|reviews?|lgtms?|committers?|collaborators?|core (?:developers?|contributors?))\b`,
  String.raw`\b(?:approved|approval|sign(?:ed)?[- ]off|reviewed|accepted|agreement) (?:by|from|of) (?:a |an |the |at least |one |two |\w+ )*(?:maintainers?|reviewers?|core|team|committers?|members?|owners?)\b`,
  String.raw`\b(?:open|create|file|start|raise) (?:an? |the )?(?:\w+ )?(?:issue|discussion|thread|proposal|rfc)s? (?:\w+ ){0,6}?(?:first|before)\b`,
  String.raw`\b(?:first|before (?:you )?(?:start|begin|open|submit|writ|implement|cod|mak|work|spend|invest|send|creat|add|propos)\w*)\b.{0,120}\b(?:open|discuss|ask|propose|file|create|talk)\w* (?:\w+ ){0,5}(?:issue|discussion|maintainers?|us|proposal|idea|thread|team|chat)\b`,
  String.raw`\b(?:discuss(?:ed)?|propose[sd]?|agreed(?: on| upon)?|talk(?:ed)? about) (?:\w+ ){0,8}?(?:first|before(?:hand)?|in an issue)\b`,
].join("|"), "i");
/** Who becomes what, and what machines check: true, and not how the code is decided about. */
const BESIDES = /\b(?:changes? (?:in|to) (?:the )?(?:governance|maintainer\w*|consensus builder|leadership|charter)|elect(?:ed|ions?)|candidates?|nominat\w+|term (?:of|is|limit)|step(?:s|ped)? down|emeritus|inactive|membership|new (?:maintainers?|members?|committers?)|becom(?:e|es|ing) an?|add(?:ed|ing)? (?:as )?(?:an? )?(?:maintainers?|members?)|remov(?:e|al|ing) (?:of )?(?:an? )?(?:maintainers?|members?)|cla\b|contributor licen[cs]e|dco|sign(?:ed)?-off-by|copyright|licen[cs]es?|ci\b|continuous integration|tests? (?:pass|suite)|lint\w*|tests?|testing|ai|llms?|bots?|backport\w*|commit messages?|changelog|changeset|branch(?:es)?|rebas\w+|squash\w*|install\w*|security|vulnerab\w+|code of conduct|conduct|meetings?|conflicts? of interest|trademark|sponsor\w*|fund\w*|typos?|release (?:manager|process|branch)|assigned|label\w*|good first)\b/i;
/** A case of its own, or words that lean on what stands before them. */
const NARROW = /^(?:\(|similar|the same|these|those|such|here|in (?:any|this|that|these|such|either|the event)|if (?:a|an|the) (?:veto|vote|tie)|otherwise|for (?:example|instance))|\bhow (?:\w+ )?decisions are made\b|\bappeal\b|\bhere you\b/i;
/** How it is done as a rule, and what happens when that fails. */
const RULE = /\bdecisions?\b.{0,80}\b(?:is|are|will be|get) (?:\w+ )?(?:made|taken|built|reached)\b/i;
const FALLBACK = /^(?:if|when|where|in case|should) .{0,60}\b(?:no|not|cannot|can['’]t|fails?|impossible)\b/i;
const HOW_SECTION = /\b(?:decision|decid|consensus(?! builder)|governance|voting|how we|proposals?|rfcs?|review|approval|merg|accept|before you|pull requests?|principles?|process|new features?)\b/i;

interface Candidate { path: string; text: string; sentences: Sentence[]; at: number; worth: number }

/** Sentences that may say how the project decides what goes into the code, the most telling first. */
export function decidingSentences(files: FileTexts, readme: string | null, subpath = ""): Candidate[] {
  const documents = SPEAKS.flatMap(([name, weight]) => { const path = nearest([...files.keys()], name, subpath); return path ? [{ path, weight }] : []; });
  if (readme && files.has(readme)) documents.push({ path: readme, weight: -0.2 });
  return documents.flatMap(({ path, weight }) => {
    const text = readable(files.get(path)!, 60_000);
    const sentences = sentencesOf(text);
    return sentences.slice(0, 260).flatMap((sentence, at): Candidate[] => {
      const said = sentence.text.replace(/\s+/g, " ");
      const clear = readability(sentence.text);
      if (clear < 0.4 || !DECIDES.test(said) || /[?:]$/.test(said)) return [];
      // A README speaks of many things, and only this part of it is about joining in.
      if (path === readme && !/contribut|governance|decision|community|develop/i.test(sentence.section)) return [];
      const hits = said.match(new RegExp(DECIDES, "gi"))!.length;
      let worth = weight + 1 + Math.min(1, (hits - 1) * 0.5) + clear * 0.6 + (HOW_SECTION.test(sentence.section) ? 0.7 : 0) - (BESIDES.test(said) ? 1.6 : 0) - (BESIDES.test(sentence.section) ? 1 : 0) - (NARROW.test(said) ? 1.4 : 0) + (RULE.test(said) ? 0.8 : FALLBACK.test(said) ? -0.5 : 0) - Math.min(0.8, at * 0.006);
      if (/\b(?:pull requests?|prs?|patch(?:es)?|changes?|features?|contributions?|proposals?|ideas?|issues?|designs?|code|project)\b/i.test(said)) worth += 0.6;
      if (/\b(?:maintainers?|core (?:team|developers?|contributors?)|committers?|committee|collaborators?|we|us|team|reviewers?|members?|owners?|lead)\b/i.test(said)) worth += 0.4;
      if (sentence.isItem) worth -= 0.3;
      if (said.length > 300) worth -= 0.5;
      return worth < 2.4 ? [] : [{ path, text, sentences, at, worth }];
    });
  }).sort((a, b) => b.worth - a.worth);
}

/** The words in which a project says how it decides what goes into the code. Null when it does not say. */
function howDecided(files: FileTexts, readme: string | null, sources: Sources, subpath: string): StoryQuote | null {
  for (const { path, text, sentences, at } of decidingSentences(files, readme, subpath).slice(0, 8)) {
    const quote = quoteAround(text, sentences, at, DECIDES);
    if (!quote) continue;
    const start = withoutReferences(files.get(path)!).replaceAll("\r\n", "\n").indexOf(quote);
    const line = start < 0 ? 1 : withoutReferences(files.get(path)!).replaceAll("\r\n", "\n").slice(0, start).split("\n").length;
    return { text: quote, source: sources.lines("document", path, line, start < 0 ? 1 : line + quote.split("\n").length - 1, sentences[at]!.section || path) };
  }
  return null;
}

/* ── Who looks after what ────────────────────────────────────────────────── */

const ACCOUNT = /(?<![\w./@])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![\w/-])/g;
/** Paths of a rule that covers everything. */
const EVERYTHING = /^(?:\*|\/?\*\*?(?:\/\*)?|\/)$/;

/** Owners by path from a CODEOWNERS file, or the people a MAINTAINERS file names, who look after everything. Teams are left out: only their members can say who is in them. */
function readOwners(files: FileTexts, meet: People["meet"], subpath: string): { owners: StoryTakingPart["owners"]; people: Set<Someone> } {
  const people = new Set<Someone>();
  const known = (accounts: ReadonlyArray<{ handle: string; around?: string }>): string[] => {
    const ids: string[] = [];
    for (const { handle, around } of accounts) {
      const one = meet(handle, around);
      if (one.kind !== "person" || ids.includes(one.id) || ids.length >= 8) continue;
      people.add(one);
      ids.push(one.id);
    }
    return ids;
  };
  const rules = nearest([...files.keys()], /^codeowners$/i, subpath);
  const groups = new Map<string, { patterns: string[]; people: string[] }>();
  if (rules) for (const line of splitLines(files.get(rules)!).slice(0, 5000)) {
    const [pattern, ...rest] = line.replace(/(?:^|\s)#.*$/, "").trim().split(/\s+/);
    if (!pattern || !rest.length || /^\[/.test(pattern)) continue;
    const ids = known([...rest.join(" ").matchAll(ACCOUNT)].map(([, handle]) => ({ handle: handle! })));
    if (!ids.length) continue;
    const key = [...ids].sort(compareText).join(" ");
    const group = groups.get(key) ?? { patterns: [], people: ids };
    groups.set(key, group);
    const path = EVERYTHING.test(pattern) ? "everything else" : plainLine(pattern.replace(/^\//, ""), 100);
    if (path && !group.patterns.includes(path)) group.patterns.push(path);
  }
  /* Whoever answers for most comes first. */
  let owners = [...groups.values()].sort((a, b) => Number(b.patterns.includes("everything else")) - Number(a.patterns.includes("everything else")) || b.patterns.length - a.patterns.length || compareText(a.patterns[0]!, b.patterns[0]!))
    .slice(0, MOST_OWNED).map(({ patterns, people: ids }) => ({ paths: patterns.length === 1 && patterns[0] === "everything else" && groups.size === 1 ? "everything" : listed(patterns), people: ids }));
  if (!owners.length) {
    const list = nearest([...files.keys()], /^maintainers\b/i, subpath);
    if (list) {
      const text = files.get(list)!.slice(0, 60_000);
      // Those who have stepped down are thanked at the end.
      const end = text.search(/^.{0,12}\b(?:emerit\w+|former|past|retired|inactive|alumni|previous)\b/im);
      const current = end > 0 ? text.slice(0, end) : text;
      const accounts = [...current.matchAll(ACCOUNT), ...current.matchAll(/https:\/\/(?:github|gitlab|codeberg)\.(?:com|org)\/([A-Za-z0-9][A-Za-z0-9-]{0,38})(?=[)\s>\]|,]|$)/g)].sort((a, b) => a.index - b.index);
      // A name stands before its account, on the same line or a few lines above, and after the account before it.
      const ids = known(accounts.map(({ 0: { length }, 1: handle, index }, at) => { const before = accounts[at - 1]; return { handle: handle!, around: current.slice(Math.max(before ? before.index + before[0].length : 0, index - 240), index + length) }; }));
      if (ids.length) owners = [{ paths: "everything", people: ids }];
    }
  }
  const kept = new Set(owners.flatMap(({ people: ids }) => ids));
  return { owners, people: new Set([...people].filter(({ id }) => kept.has(id))) };
}

/** "src/web/, src/api/ and 4 more". */
const listed = (patterns: readonly string[]) => patterns.length <= 3 ? patterns.join(", ") : `${patterns.slice(0, 3).join(", ")} and ${patterns.length - 3} more`;

/* ── Where to begin ──────────────────────────────────────────────────────── */

const FIRST = /\b(?:good|great|nice)[- ](?:first|for[- ](?:beginners|newcomers)|starter)|first[- ]?(?:timers?|issue|contribution|bug)|beginner|newcomer|starter|\beasy\b|e-easy|low[- ]hanging|junior|\bfacile\b/i;
const HELP = /help[- ]wanted|contributions?[- ]welcome|up[- ]for[- ]grabs|patches[- ]welcome|\bpr[- ]welcome|e-help/i;

/** Open issues marked as good to begin with, then those that ask for help, the newest first. */
function firstIssues(discussions: readonly HistoryDiscussion[]): HistoryDiscussion[] {
  const rank = ({ labels }: HistoryDiscussion) => labels.some((label) => FIRST.test(label)) ? 0 : labels.some((label) => HELP.test(label)) ? 1 : 2;
  return discussions.filter((issue) => isOpenIssue(issue) && rank(issue) < 2)
    .sort((a, b) => rank(a) - rank(b) || (a.openedAt < b.openedAt ? 1 : a.openedAt > b.openedAt ? -1 : 0) || compareText(String(a.number), String(b.number))).slice(0, MOST_ISSUES);
}
