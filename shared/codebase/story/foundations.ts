/**
 * The published work a repository refers to: papers, standards, and articles
 * that a comment gives as the reason for something. Only comments and documents
 * are read. An address in a string is something the program handles, and a link
 * to a licence, a badge, a package or a forge is no work anyone built on.
 */
import { languageOf, readCode } from "../analyse/index.js";
import { commentLines, plainWords } from "../analyse/source-text.js";
import { baseName } from "../classify.js";
import { citeLines } from "../cite.js";
import { compareText, normaliseNewlines } from "../hash.js";
import { lineAt } from "../lex.js";
import { paperKey, parsePaperRef, sourcePage } from "../../papers/ref.js";
import type { StoryFoundation } from "../story-types.js";
import type { CodebaseIndex, FileTexts } from "../types.js";
import { STANDARD_TITLES } from "./standards.js";
import { MAX_TITLE, plainLine, webAddress, withoutPrivate } from "./text.js";
import { clip, plainText } from "../plain.js";

const MOST = 24;
const MOST_ARTICLES = 8;
const MOST_CITATIONS = 6;
/** Longest text read of one document, and of one comment. */
const LONGEST = 400_000;
const LONGEST_COMMENT = 24_000;
/** How far around a reference its sentence is looked for. */
const LONGEST_WAY = 1500;
/** References looked at in one text: a list of ten thousand links rests on none of them. */
const MOST_IN_TEXT = 400;

const LONGEST_ADDRESS = 500;

type Work = Pick<StoryFoundation, "id" | "kind" | "url" | "title">;

/** Words that make a file worth reading closely. */
const HINT = /https?:\/\/|\bRFCs?[ -]?\d{3}|\bPEP[ -]?\d|\barxiv:|\bdoi:|\bECMA-\d|\bU(?:AX|TS|TR) ?#?\d/i;

/* ── Which work an address or a number is ───────────────────────────────── */

const known = (list: keyof typeof STANDARD_TITLES, name: string) => STANDARD_TITLES[list].get(name) ?? null;
const standard = (id: string, url: string, title: string | null = null): Work => ({ id, kind: "standard", url, title });

/** How to write is not what a program rests on: the style guide, and the two that say what MUST means. */
const isAboutWriting = (id: string) => /^(?:pep:8|rfc:2119|rfc:8174)$/.test(id);

function byNumber(list: "rfc" | "pep" | "ecma" | "unicode", raw: string): Work | null {
  const number = String(Number(raw));
  if (list === "unicode") return standard(`https://www.unicode.org/reports/tr${number}/`, `https://www.unicode.org/reports/tr${number}/`, known(list, number));
  const id = `${list}:${number}`;
  if (isAboutWriting(id)) return null;
  const url = list === "rfc" ? `https://www.rfc-editor.org/rfc/rfc${number}` : list === "pep" ? `https://peps.python.org/pep-${number.padStart(4, "0")}/` : `https://ecma-international.org/publications-and-standards/standards/ecma-${number}/`;
  return standard(id, url, known(list, number));
}

/** Publishers and collections whose pages are one paper each. */
const PAPERS: ReadonlyArray<readonly [host: RegExp, path: RegExp]> = [
  [/(?:^|\.)acm\.org$/, /^\/(?:citation|doi|ft_gateway)/], [/(?:^|\.)ieee\.org$/, /^\/(?:abstract\/)?(?:document|xpl)/], [/(?:^|\.)usenix\.org$/, /^\/(?:conference|legacy|system\/files|publications)\//], [/(?:^|\.)springer\.com$/, /^\/(?:chapter|article)\//],
  [/(?:^|\.)sciencedirect\.com$/, /^\/science\/article\//], [/(?:^|\.)jstor\.org$/, /^\/stable\//], [/(?:^|\.)citeseerx?\.ist\.psu\.edu$/, /./], [/(?:^|\.)(?:neurips|nips)\.cc$/, /^\/paper/], [/(?:^|\.)mlr\.press$/, /^\/v\d+\//], [/(?:^|\.)thecvf\.com$/, /^\/content/],
  [/(?:^|\.)iacr\.org$/, /^\/\d{4}\/\d+/], [/(?:^|\.)vldb\.org$/, /^\/(?:pvldb|conf)\//], [/(?:^|\.)semanticscholar\.org$/, /^\/paper\//], [/(?:^|\.)jmlr\.org$/, /^\/papers\//], [/(?:^|\.)distill\.pub$/, /^\/\d{4}\//],
];
/** Where a paper stands when a university or its writer put it on the web. */
const IS_SCHOLARLY = /(?:\.edu|\.ac\.[a-z]{2}|\.edu\.[a-z]{2})$|(?:^|\.)(?:usenix|acm|ieee|vldb|iacr|inria|cwi|mpi-[a-z]+)\./i;

/** The work behind an address; null for a page that is none. */
function byAddress(raw: string): Work | null {
  const address = webAddress(raw);
  if (!address || address.length > LONGEST_ADDRESS) return null;
  const { hostname, pathname } = new URL(address);
  const host = hostname.replace(/^www\./, "");
  const on = (...names: string[]) => names.some((name) => host === name || host.endsWith(`.${name}`));
  const taken = (pattern: RegExp) => pattern.exec(pathname)?.[1];
  if (/\/licen[cs]es?\b/i.test(pathname) || /\.(?:dtd|xsd|png|svg|gif|jpe?g|webp|css|js|zip|tar\.gz|mp4)$/i.test(pathname)) return null;

  if (on("rfc-editor.org", "ietf.org", "w3.org", "faqs.org")) {
    const number = taken(/(?:^|[/_-])rfc[-_]?0*(\d{3,5})(?:\D|$)/i);
    if (number) return byNumber("rfc", number);
    const draft = on("ietf.org") ? taken(/\/(draft-[a-z0-9-]+?)(?:-\d\d)?(?:\.(?:txt|html))?\/?$/i) : undefined;
    if (draft) return standard(`https://datatracker.ietf.org/doc/html/${draft}`, `https://datatracker.ietf.org/doc/html/${draft}`);
  }
  if (on("python.org")) { const number = taken(/\/pep-0*(\d{1,4})\b/i); if (number) return byNumber("pep", number); }
  if (on("ecma-international.org", "tc39.es", "tc39.github.io")) {
    const number = taken(/ecma-?0*(\d{2,3})\b/i) ?? /^(\d{3})\./.exec(host)?.[1];
    if (number) return byNumber("ecma", number);
    const proposal = taken(/^\/(proposal-[\w-]+)/i);
    if (proposal) return standard(`https://tc39.es/${proposal}/`, `https://tc39.es/${proposal}/`);
  }
  const living = /^([a-z]+)\.spec\.whatwg\.org$/.exec(host)?.[1];
  if (living) return standard(`https://${living}.spec.whatwg.org/`, `https://${living}.spec.whatwg.org/`, known("whatwg", living));
  if (host === "w3.org") { const name = taken(/^\/TR\/(?:\d{4}\/[A-Z]+-)?([\w.-]*[a-z][\w.-]*?)(?:-\d{8})?(?:\/|$)/i); return name ? standard(`https://www.w3.org/TR/${name}/`, `https://www.w3.org/TR/${name}/`) : null; }
  if (host === "drafts.csswg.org" || host === "w3c.github.io") { const name = taken(/^\/([\w-]+)/); return name ? standard(`https://${host}/${name}/`, `https://${host}/${name}/`) : null; }
  if (on("unicode.org")) { const number = taken(/\/reports\/tr(\d+)/i); return number ? byNumber("unicode", number) : null; }

  const parsed = parsePaperRef(address);
  if (parsed.ok && !/^(?:web|file|keating)$/.test(parsed.ref.source)) {
    // Zenodo gives numbers to programs and data as well, mostly the project's own.
    return /^10\.5281\//.test(parsed.ref.id) ? null : { id: paperKey(parsed.ref), kind: "paper", url: sourcePage({ source: parsed.ref.source, id: parsed.ref.id })!, title: null };
  }
  if (PAPERS.some(([hosts, paths]) => hosts.test(host) && paths.test(pathname)) || (/\.pdf$/i.test(pathname) && (IS_SCHOLARLY.test(host) || /\/(?:papers?|pubs?|publications?|~\w+)\//i.test(pathname)))) return { id: address, kind: "paper", url: address, title: null };
  return null;
}

/** Pages that explain no idea: forges and trackers, packages, licences, badges, chat, and the manuals of a language or a service. */
const NO_ARTICLE = new RegExp([
  "(?:^|\\.)(?:github|gitlab|bitbucket|sourceforge|npmjs|pypi|rubygems|packagist|nuget|mvnrepository|shields|circleci|travis-ci|codecov|coveralls|opensource|creativecommons|unlicense|choosealicense|spdx|gnu|apache|discord|slack|twitter|x|facebook|linkedin|reddit|gitter|youtube|instagram|patreon|opencollective|buymeacoffee|json-schema|schemastore|example|localhost|docker|godoc|crates|huggingface|httpbin)\\.\\w+$",
  "(?:^|\\.)(?:codeberg\\.org|tangled\\.(?:org|sh)|crates\\.io|docs\\.rs|pkg\\.go\\.dev|crbug\\.com|t\\.me|discord\\.gg|badge\\.fury\\.io|readthedocs\\.(?:io|org)|developer\\.[\\w.-]+|devdocs\\.io|nodejs\\.org|golang\\.org|go\\.dev|doc\\.rust-lang\\.org|w3schools\\.com|cppreference\\.com|man7\\.org|learn\\.microsoft\\.com|msdn\\.microsoft\\.com)$",
  "^(?:docs?|api|bugs?|issues?|bugzilla|jira|status|cdn|raw|support|help|play|registry|packages?|forum|discuss|lists?|groups)\\.",
].join("|"), "i");
/** A comment gives an article as a reason when it says what the article is for. */
const AS_REASON = /\b(?:because|why|reasons?|explain(?:s|ed|ing|ation)?|describ(?:es?|ed|ing)|description of|discuss(?:es|ed|ion)|based on|inspired by|ideas? (?:from|to|of|for|behind)|adapted from|derived from|borrowed from|according to|algorithms?|techniques?|tricks?|approach(?:es)?|methods? (?:of|from|by|in)|rationale|background|motivat\w+|proof|formulas?|equations?|papers?|articles?|blog(?: posts?)?|posts? (?:by|from|on|about)|write-?up|implement(?:s|ation of|ed (?:as|after|from)))\b/i;

function articleAt(raw: string): Work | null {
  const address = webAddress(raw);
  if (!address || address.length > LONGEST_ADDRESS) return null;
  const { hostname, pathname, search } = new URL(address);
  // The front page of a site is no article.
  if (NO_ARTICLE.test(hostname.replace(/^www\./, "")) || (pathname.length < 5 && search.length < 5) || /\/licen[cs]es?\b|\.(?:png|svg|gif|jpe?g|webp|css|js|json|xml|zip|gz)$/i.test(pathname) || /\/issues?\/\d+/.test(pathname)) return null;
  const plain = address.replace(/#.*$/, "");
  const page = /(?:^|\.)wikipedia\.org$/.test(hostname) ? /^\/wiki\/([^/]+)$/.exec(pathname)?.[1] : undefined;
  let title: string | null = null;
  if (page) try { title = decodeURIComponent(page).replaceAll("_", " "); } catch { /* An address may hold a broken escape. */ }
  return { id: plain, kind: "article", url: address, title };
}

/* ── The text of comments and documents ─────────────────────────────────── */

interface Passage {
  path: string;
  /** Number of its first line. */
  line: number;
  /** Without the marks of a comment, line for line. */
  lines: string[];
  isCode: boolean;
}

/** Languages whose explanations are strings at the head of what they explain. */
const DOCSTRINGS = /^(?:python|julia|elixir)$/;

/** A remark can follow what a comment says to a tool: `# type: ignore[arg]  # RFC 2617 terminology`. */
const FOR_TOOLS = /^(?:type:\s*ignore(?:\[[^\]]*\])?|noqa(?::[\w, ]+)?|(?:pylint|fmt|mypy|ruff|pyright|isort):[^#]*)\s*#+\s*/i;

/** The lines of a comment without its marks. A star is a mark inside a block, and a point of a list behind `///`. */
const unmarked = (raw: string) => /^(?:\/\/|#|--|;|%)/.test(raw) ? raw.split("\n").map((line) => line.trim().replace(/^(?:\/\/[/!]*|#+!?|--+|;+|%+)/, "").trim()) : commentLines(raw);

function commentsIn(path: string, text: string, language: string): Passage[] {
  const source = readCode(path, text, language);
  const found: Array<Passage & { isOwn: boolean }> = [];
  for (const { start, end, own } of source.comments) {
    const line = lineAt(source.lineStarts, start);
    const lines = unmarked(source.text.slice(start, end)).map((one) => one.replace(FOR_TOOLS, ""));
    const before = found.at(-1);
    // Comments on lines that follow each other are one text.
    if (own && before?.isOwn && before.line + before.lines.length === line) before.lines.push(...lines);
    else found.push({ path, line, lines, isCode: true, isOwn: own });
  }
  if (DOCSTRINGS.test(language)) {
    const opening = /^[ \t]*(?:@\w+ )?[rRuUbB]{0,2}("""|''')/gm;
    for (let match = opening.exec(source.code); match; match = opening.exec(source.code)) {
      const start = match.index + match[0].length;
      const end = source.code.indexOf(match[1]!, start);
      if (end < 0) break;
      found.push({ path, line: lineAt(source.lineStarts, start), lines: source.text.slice(start, end).split("\n").map((line) => line.trim()), isCode: true, isOwn: false });
      opening.lastIndex = end + 3;
    }
  }
  return found;
}

/** A document without what stands in its fences, line for line. */
function documentLines(path: string, text: string): Passage {
  let fence = "";
  const lines = text.split("\n").map((line) => {
    const mark = /^\s{0,8}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark?.startsWith(fence)) fence = ""; return ""; }
    if (mark) { fence = mark; return ""; }
    return line;
  });
  return { path, line: 1, lines, isCode: false };
}

/* ── References in a passage ────────────────────────────────────────────── */

interface Reference {
  work: Work;
  path: string;
  startLine: number;
  endLine: number;
  words: string;
  title: string | null;
  isCode: boolean;
  /** An entry of BibTeX, which names a work and says nothing about it. */
  isEntry?: boolean;
}

const ADDRESS = /https?:\/\/[^\s<>"'`{}|\\^]+/gi;
const NUMBERED: ReadonlyArray<readonly [list: "rfc" | "pep" | "ecma" | "unicode", pattern: RegExp]> = [
  ["rfc", /\bRFCs?[ -]?#?0*(\d{3,5})\b(?!\.\d)/gi], ["pep", /\bPEPs?[ -]?#?0*(\d{1,4})\b(?!\.\d)/g], ["ecma", /\bECMA[ -]?(\d{2,3})\b/g], ["unicode", /\b(?:UAX|UTS|UTR) ?#?(\d{1,2})\b/g],
];
const NAMED = /\barXiv:\s?(?:[a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})|\bdoi:\s?10\.\d{4,9}\/[^\s"'<>{}|\\^`]+/gi;
/** `[label]: address` in Markdown and in doc comments, `.. _label: address` in reStructuredText. */
const DEFINED = /^[ \t]*(?:\[([^\]\n]{1,100})\]:|\.\. _`?([^:`\n]{1,100})`?:)[ \t]*<?(https?:\/\/\S+?)>?[ \t]*$/gim;

/** An address without the marks of the sentence it stands in. */
function withoutTail(address: string): string {
  let text = address.replace(/[.,;:!?*_]+$/, "");
  while (/[)\]]$/.test(text) && (text.match(/[([]/g)?.length ?? 0) < (text.match(/[)\]]/g)?.length ?? 0)) text = text.slice(0, -1).replace(/[.,;:!?*_]+$/, "");
  return text;
}

/** Projects that number their own proposals: "Rust RFC 2115" is no standard of the internet. */
const OWN_RFC = /\b(?:rust(?:-lang)?|react|ember(?:\.js)?|vue|svelte|yarn|npm|tensorflow|php|nix(?:os)?|llvm|swift|kotlin|cargo|bevy|gleam|gatsby|fuchsia|servo)(?:['’]s)? $/i;

function referencesIn(passage: Passage, hasOwnNumbers: boolean): Reference[] {
  const text = passage.lines.join("\n");
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const found: Array<{ work: Work; start: number; end: number; isArticle?: boolean }> = [];
  const covered: Array<[number, number]> = [];
  /** In quotation marks, or as code, it is an example of what a program is given. */
  const isGiven = (start: number, end: number) => /["'`]/.test(text[start - 1] ?? "") && text[start - 1] === text[end];
  const isCovered = (at: number) => covered.some(([start, end]) => at >= start && at < end);

  /* A link that gives its address elsewhere is where its words are. */
  for (const match of [...text.matchAll(DEFINED)].slice(0, MOST_IN_TEXT)) {
    const work = byAddress(withoutTail(match[3]!));
    covered.push([match.index, match.index + match[0].length]);
    if (!work) continue;
    const label = (match[1] ?? match[2])!.trim();
    const name = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const uses = [...text.matchAll(new RegExp(match[1] ? `(?:\\[[^\\[\\]]{1,300}\\])?\\[${name}\\](?![:(])` : `\`(?:[^\`<]{1,200}<)?${name}_?>?\`_|(?<![\\w\`])${name}_\\b`, "gi"))].filter(({ index }) => index < match.index || index >= match.index + match[0].length);
    if (uses.length) for (const use of uses.slice(0, 4)) found.push({ work, start: use.index, end: use.index + use[0].length });
    else found.push({ work, start: match.index, end: match.index + match[0].length });
  }
  for (const match of [...text.matchAll(ADDRESS)].slice(0, MOST_IN_TEXT * 5)) {
    if (isCovered(match.index)) continue;
    const address = withoutTail(match[0]);
    const [start, end] = [match.index, match.index + address.length];
    covered.push([start, end]);
    // Unless that is where a link leads.
    if (isGiven(start, end) && !/(?:href|src)=.$/i.test(text.slice(Math.max(0, start - 8), start))) continue;
    const work = byAddress(address);
    if (work) found.push({ work, start, end });
    else if (passage.isCode) { const article = articleAt(address); if (article) found.push({ work: article, start, end, isArticle: true }); }
  }
  for (const match of [...text.matchAll(NAMED)].slice(0, MOST_IN_TEXT)) {
    if (isCovered(match.index)) continue;
    const parsed = parsePaperRef(withoutTail(match[0]).replace(/:\s/, ":"));
    if (!parsed.ok || /^10\.5281\//.test(parsed.ref.id) || isGiven(match.index, match.index + withoutTail(match[0]).length)) continue;
    covered.push([match.index, match.index + match[0].length]);
    found.push({ work: { id: paperKey(parsed.ref), kind: "paper", url: sourcePage(parsed.ref)!, title: null }, start: match.index, end: match.index + withoutTail(match[0]).length });
  }
  for (const [list, pattern] of NUMBERED) for (const match of [...text.matchAll(pattern)].slice(0, MOST_IN_TEXT)) {
    if (isCovered(match.index) || isGiven(match.index, match.index + match[0].length)) continue;
    const work = byNumber(list, match[1]!);
    if (!work) continue;
    // Without a link it is one of the project's own when the words before it, or the numbers it uses, say so.
    if (list === "rfc" && (OWN_RFC.test(text.slice(Math.max(0, match.index - 24), match.index)) || (hasOwnNumbers && !work.title))) continue;
    found.push({ work, start: match.index, end: match.index + match[0].length });
  }

  const lineOf = (offset: number) => lineAt(starts, offset);
  return found.sort((a, b) => a.start - b.start).slice(0, MOST_IN_TEXT).flatMap(({ work, start, end, isArticle }): Reference[] => {
    const [first, last] = [lineOf(start) - 1, lineOf(Math.max(start, end - 1)) - 1];
    const block = blockAround(passage, first, last);
    // A paragraph can be a whole file on one line.
    const from = Math.max(starts[block.from]!, start - LONGEST_WAY);
    const raw = text.slice(from, Math.min(starts[block.to]! + passage.lines[block.to]!.length, end + LONGEST_WAY));
    const said = sentenceAround(raw, start - from, end - from);
    const sentence = raw.slice(said.from, said.to);
    if (isArticle && !AS_REASON.test(sentence.replace(ADDRESS, " "))) return [];
    let words = cleaned(sentence, work);
    let title = work.title ?? titleNear(raw, start - from, end - from, work);
    // The entry of a list of papers names the writers in front of the title.
    if (title && words.startsWith(title.slice(0, 20)) && said.from > 0 && said.from < 140) { said.from = skipSpace(raw, 0); words = cleaned(raw.slice(0, said.to), work); }
    // A title alone is no sentence. What the list says about it often follows.
    if (title && words.length <= title.length + 2 && words.startsWith(title.slice(0, words.length)) && said.next && said.next - said.from < 420) { said.to = said.next; words = cleaned(raw.slice(said.from, said.to), work); }
    if (wordCount(words) < 4 && !passage.isCode) {
      // A link that stands alone under a heading is what the section is about.
      const { heading, next } = sectionOf(passage.lines, block.from, block.to);
      if (next) words = cleaned(next, work);
      if (!title && work.kind !== "article" && heading && wordCount(heading) >= 3) title = asTitle(heading, true);
      if (wordCount(words) < 4 && heading) words = heading;
    }
    // "RFC 5234" as a whole comment says no more than its number does.
    if (wordCount(words.replace(nameOf(work), "")) < 3 || words === title) words = "";
    return [{ work, path: passage.path, startLine: passage.line + lineOf(from + said.from) - 1, endLine: passage.line + lineOf(from + Math.max(said.from, said.to - 1)) - 1, words, title, isCode: passage.isCode }];
  });
}

const lineIn = (text: string, offset: number) => text.slice(0, offset).split("\n").length - 1;
const wordCount = (text: string) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;

const HEADING = /^\s{0,3}#{1,6}\s|^(?:={3,}|-{3,}|~{3,}|\^{3,})\s*$/;
const ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)]|\[\d{1,3}\])\s+/;

/** The paragraph, the list item or the row of a table that some lines are in. */
function blockAround({ lines }: Passage, first: number, last: number): { from: number; to: number } {
  const isEdge = (line: string) => !line.trim() || HEADING.test(line);
  let [from, to] = [first, last];
  const isRow = /^\s*\|/.test(lines[first]!);
  while (!isRow && from > 0 && !ITEM.test(lines[from]!) && !isEdge(lines[from - 1]!) && first - from < 12) from -= 1;
  while (!isRow && to < lines.length - 1 && !isEdge(lines[to + 1]!) && !ITEM.test(lines[to + 1]!) && to - last < 12) to += 1;
  return { from, to };
}

const ENDS = /[.!?]["”')\]]?(?=\s+["“'(`<[]?[\p{Lu}\p{N}`<[])|\n(?=\s*(?:(?:[-*+•]|\d{1,3}[.)])\s|https?:))|https?:\/\/\S+[ \t]*(?=\n\s*["“'(`<[]?[\p{Lu}\p{N}])/gu;
const ABBREVIATED = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|resp|Dr|Mr|Ms|St|No|Fig|Eq|Sec|Ch|Vol|pp?|al|ca|Proc|Conf|Trans|Int|J)|\b\p{Lu})\.$/u;

/** The sentence around a part of a paragraph. One that says next to nothing without the reference takes its neighbours along, as the entries of a list of papers do. */
function sentenceAround(text: string, start: number, end: number): { from: number; to: number; next: number | null } {
  const bounds = [0];
  for (const match of text.matchAll(ENDS)) { const at = match.index + match[0].length; if (!ABBREVIATED.test(text.slice(0, match.index + 1)) && !(at > start && at < end)) bounds.push(at); }
  bounds.push(text.length);
  let from = bounds.filter((at) => at <= start).length - 1;
  let to = bounds.findIndex((at) => at >= end);
  if (to < 0) to = bounds.length - 1;
  const plain = () => wordCount(plainWords(text.slice(bounds[from], bounds[to]).replace(ADDRESS, " ")));
  while (plain() < 4 && from > 0 && bounds[to]! - bounds[from - 1]! < 420) from -= 1;
  while (plain() < 3 && to < bounds.length - 1 && bounds[to + 1]! - bounds[from]! < 420) to += 1;
  return { from: skipSpace(text, bounds[from]!), to: bounds[to]!, next: bounds[to + 1] ?? null };
}

const skipSpace = (text: string, at: number) => at + /^\s*/.exec(text.slice(at))![0].length;

/** What a reference is called in a sentence that would break off without it. */
function nameOf({ id }: Work): string {
  const [source, ...rest] = id.split(":");
  if (id.startsWith("https:")) return new URL(id).hostname.replace(/^www\./, "");
  return `${({ arxiv: "arXiv", doi: "DOI", rfc: "RFC", pep: "PEP", ecma: "ECMA", acl: "ACL", pmc: "PMC", pubmed: "PubMed", openreview: "OpenReview", biorxiv: "bioRxiv", medrxiv: "medRxiv" } as Record<string, string>)[source!] ?? source} ${rest.join(":")}`;
}

/** A sentence as a person would read it: links by their words, and an address only where the sentence needs one. */
function cleaned(raw: string, work: Work): string {
  const text = plainText(raw).replace(/<!--[\s\S]*?(?:-->|$)/g, " ").replace(/^[ \t]*<?https?:\/\/[^\s`]+>?[ \t]*$/gm, "").replace(/\[\[(?:[^[\]]*\]\[)?([^[\]]*)\]\]/g, "$1")
    // The number of a footnote, and the name of a section of a doc comment.
    .replace(/ ?\[(?:\d{1,3}|\^[\w-]{1,20})\]_?/g, "").replace(/^\s*(?:args|arguments|parameters|params|returns|raises|notes?|see also|references?|papers?|links?)\s*:\s*/i, "")
    // "… networks (https://arxiv.org/abs/1810.12890)" says the same without it.
    .replace(/\s*[([<]\s*https?:\/\/[^\s()<>]+(?:\([^\s()]*\)[^\s()<>]*)*\s*[)\]>](?!\w)/g, (whole, at: number, all: string) => /\]$/.test(all.slice(0, at)) || (all.slice(0, at).match(/`/g)?.length ?? 0) % 2 ? whole : "");
  const plain = plainWords(text.replace(/`([^`<]+?)\s*<[^>]*>`_{1,2}/g, "$1").replace(/`([^`]+)`_{1,2}(?!\w)/g, "$1").replace(ITEM, "").replace(/^\s*\|\s*|\s*\|\s*$/g, "").replace(/\s*\|\s*/g, ", "))
    .replace(ADDRESS, (address) => { const link = withoutTail(address); const other = byAddress(link); return `${other ? nameOf(other) : new URL(webAddress(link) ?? "https://a.page").hostname.replace(/^www\./, "")}${address.slice(link.length)}`; });
  const name = nameOf(work).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bare = withoutPrivate(plain).replace(/\s+([.,;:])(?=\s|$)/g, "$1").replace(/\s+/g, " ").replace(new RegExp(`(${name})([:,]?) ${name}(?!\\w)`, "gi"), "$1$2").replace(/^[\s:;,–—-]+|[\s:;,–—-]+$/g, "").trim();
  // A remark in brackets that goes on elsewhere is left out.
  return clip(/^\([^)]*$/.test(bare) ? bare.slice(1) : bare.replace(/\s\([^()]*$/, ""), 400);
}

/** The heading a block stands under, and the first sentence of the prose below it. */
function sectionOf(lines: readonly string[], from: number, to: number): { heading: string | null; next: string | null } {
  let heading: string | null = null;
  for (let at = from - 1; at >= 0 && from - at < 12 && !heading; at -= 1) {
    const line = lines[at]!;
    heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? (/^(?:={3,}|-{3,}|~{3,}|\^{3,})\s*$/.test(line) && lines[at - 1]?.trim() ? lines[at - 1]!.trim() : null);
    // Prose in between has a subject of its own.
    if (!heading && /\p{L}{3}.*\s.*\p{L}{3}/u.test(plainWords(line.replace(ADDRESS, "")))) break;
  }
  let below = to + 1;
  while (below < lines.length && !lines[below]!.trim()) below += 1;
  const next: string[] = [];
  for (let at = below; at < lines.length && lines[at]!.trim() && !HEADING.test(lines[at]!) && next.length < 8; at += 1) next.push(lines[at]!);
  const text = next.join("\n");
  const end = [...text.matchAll(ENDS)].find(({ index }) => index > 20 && !ABBREVIATED.test(text.slice(0, index + 1)));
  return { heading: heading && plainLine(plainWords(heading)), next: text && !ITEM.test(text) && !/^\s*(?:https?:|[|>])/.test(text) ? text.slice(0, end ? end.index + end[0].length : undefined) : null };
}

/* ── Titles ─────────────────────────────────────────────────────────────── */

/** Words that point at a work and do not name it. */
const POINTER = /^(?:(?:th(?:is|at|ese|e)|an?|our|their|see|here|read|more|original|recent|follow-?up|link|source|web|author|published|preprint|full|short|arxiv|pdf|doi|paper|article|post|details?|update|version|sections?|appendix|chapter|figure|table|part|page|docs?|documentation|spec(?:ification)?|standard|reference|issue|discussion|rfcs?|peps?|in|as|and|by|from|to|for|with|using|based|implements?|according|note|todo|i\.e|e\.g)\b)/i;
const SMALL = /^(?:a|an|the|of|for|and|or|in|on|to|with|by|from|as|at|is|are|be|via|vs|its|it|you|we|not|all|over|under|into|that|than|using|without)$/i;

/** A text as the title of a work, when it reads like one. `isLink` also takes a single name, such as "WikiSkill". */
function asTitle(raw: string, isLink = false): string | null {
  // "Sections 4 and 5 of *A Longer Title*" names the work inside.
  const inner = /[*_]([^*_]{12,200})[*_]/.exec(raw)?.[1];
  const text = plainLine(plainWords((inner && asTitle(inner)) || raw).replace(/^["“'`]+|["”'`]+$/g, "")).replace(/^\s*(?:paper|title)\s*:\s*/i, "").replace(/[\s.,;:–—-]+$/, "").trim();
  if (!/^["“]?[\p{Lu}\p{N}]/u.test(text) || /https?:|[{}<>=;]|\.\s+[a-z]/.test(text) || text.length > MAX_TITLE || text.endsWith("…")) return null;
  const words = text.split(/\s+/);
  const isNamed = /^[^:]{2,40}:\s+\S/.test(text);
  if (words.length < 3) return isLink && !POINTER.test(text) && !/^\d/.test(text) && (words.length === 2 || /\p{Lu}.*\p{Lu}|\p{L}\d/u.test(text)) ? text : null;
  if (words.length > 28 || (POINTER.test(text) && !isTitleCase(words))) return null;
  return isLink || isNamed || isTitleCase(words) || words.length <= 14 ? text : null;
}

/** Most of its longer words begin with a capital letter. */
function isTitleCase(words: readonly string[]): boolean {
  const telling = words.filter((word) => !SMALL.test(word) && /\p{L}/u.test(word));
  return telling.length >= 2 && telling.filter((word) => /^\W*[\p{Lu}\d]/u.test(word)).length >= telling.length * 0.7;
}

const NAMES = /^(?:\p{Lu}[\p{L}.'’-]*(?:\s+(?:van|von|de|der|la|le|\p{Lu}[\p{L}.'’-]*)){0,4})(?:\s*(?:,|and|&|,\s*and)\s*(?:\p{Lu}[\p{L}.'’-]*(?:\s+(?:van|von|de|der|la|le|\p{Lu}[\p{L}.'’-]*)){0,4}))*(?:,?\s+et al\.?)?$/u;

/** The title a paragraph gives with a reference: the words of the link, a title in quotation marks, or the entry of a list of papers. */
function titleNear(text: string, start: number, end: number, work: Work): string | null {
  const [before, after] = [text.slice(0, start), text.slice(end)];
  const link = /\[((?:[^[\]]|\[[^\]]*\]){1,300})\]\($/.exec(before)?.[1] ?? /`([^`<]{1,300})<$/.exec(before)?.[1]
    ?? (/<a\s[^>]*href=["']?$/i.test(before) ? /^[^>]*>([\s\S]{1,300}?)<\/a>/i.exec(after)?.[1] : undefined) ?? /^\[([^[\]]{1,300})\]\[/.exec(text.slice(start, end))?.[1];
  // The page of a standard is often called by what one part of it is about.
  if (work.kind === "standard") return link && work.id.startsWith("https:") && isTitleCase(link.split(/\s+/)) ? asTitle(link) : null;
  if (link) { const own = fromEntry(link) ?? asTitle(link, true); if (own) return own; }
  const quoted = [...before.matchAll(/["“`]([^"”`\n]{8,220}(?:\n[^"”`\n]{1,200})?)["”`]/g)].at(-1);
  const gap = quoted ? start - quoted.index - quoted[0].length : Infinity;
  if (gap < 60) { const own = asTitle(quoted![1]!, gap < 5); if (own) return own; }
  const later = /^[^"“\n]{0,20}["“]([^"”\n]{8,220})["”]/.exec(after)?.[1];
  if (later) { const own = asTitle(later); if (own) return own; }
  const lead = before.replace(/\s*[(<[]\s*$/, "");
  return fromEntry(lead) ?? fromLine(lead.split("\n").at(-1)!.trim() || (lead.trimEnd().split("\n").at(-1) ?? ""));
}

/** "Michael and Scott. Simple, Fast, and Practical … Algorithms. PODC 1996." */
function fromEntry(text: string): string | null {
  const parts = text.replace(ITEM, "").split(/(?<=[^A-Z\s][.?!])\s+/).map((part) => part.replace(/\s+/g, " ").trim()).filter((part) => part && !/^\(?(?:19|20)\d\d[a-z]?\)?\.?$/.test(part));
  const first = parts.findIndex((part, at) => at < 2 && NAMES.test(part.replace(/\.$/, "").replace(/,?\s*\(?(?:19|20)\d\d[a-z]?\)?$/, "")));
  if (first >= 0 && parts[first + 1]) return asTitle(parts[first + 1]!);
  // Without its writers in front it is a sentence like any other, unless it is written as titles are and a conference or a year follows.
  const at = parts.length - 2;
  return at >= 0 && parts[at]!.split(" ").length >= 4 && isTitleCase(parts[at]!.split(" ")) && /^\p{Lu}[\p{L}&'’ ]{1,30}\.?$|\b(?:19|20)\d\d\b/u.test(parts[at + 1]!) ? asTitle(parts[at]!) : null;
}

/** "SwinIR: Image Restoration Using Swin Transformer, https://…" */
function fromLine(line: string): string | null {
  const text = line.replace(ITEM, "").replace(/[\s,:;–—-]+$/, "");
  return /[.!?]\s/.test(text) ? null : (/^[\p{Lu}][\p{L}\p{N}-]{2,30}:\s+\p{Lu}/u.test(text) || isTitleCase(text.split(/\s+/))) && text.split(/\s+/).length >= 4 ? asTitle(text) : null;
}

/** Titles from entries of BibTeX, by the work they name. */
function bibliography(text: string, line = 1): Array<{ work: Work; title: string; startLine: number; endLine: number }> {
  const found: ReturnType<typeof bibliography> = [];
  for (const match of text.matchAll(/^[ \t]*@(?!comment|string|preamble)[a-z]+\s*\{\s*[^\s,{}]{0,200},/gim)) {
    let depth = 0;
    let end = match.index;
    for (const most = Math.min(text.length, end + 6000); end < most; end += 1) { if (text[end] === "{") depth += 1; else if (text[end] === "}" && (depth -= 1) === 0) break; }
    const entry = text.slice(match.index, end + 1);
    const field = (name: string) => new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*(?:\\{((?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\}){0,1200})\\}|"([^"]{0,1200})"|(\\d+))`, "i").exec(entry)?.slice(1).find((value) => value !== undefined)?.trim();
    const title = field("title")?.replace(/\\[a-z]+\s*(?=\{)/gi, "").replace(/[{}$]/g, "").replace(/\\["'`^~=.]\s*/g, "").replace(/\\&/g, "&").replace(/\s+/g, " ").trim();
    if (!title || title.includes("\\") || title.length < 4) continue;
    const eprint = field("eprint");
    const place = [field("doi") && `doi:${field("doi")!.replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "")}`, eprint && !/^https?:/.test(eprint) && `arxiv:${eprint}`, /arxiv:\s?\d{4}\.\d{4,5}/i.exec(entry)?.[0]].flatMap((one) => { const parsed = one ? parsePaperRef(one.replace(/:\s/, ":")) : null; return parsed?.ok ? [{ id: paperKey(parsed.ref), kind: "paper" as const, url: sourcePage(parsed.ref)!, title: null }] : []; })[0]
      ?? [field("url"), eprint, field("howpublished"), field("note")].flatMap((one) => { const address = one && /https?:\/\/[^\s{}\\]+/.exec(one)?.[0]; return address ? byAddress(withoutTail(address)) ?? [] : []; })[0];
    if (place && !/^doi:10\.5281\//.test(place.id)) found.push({ work: place, title: plainLine(title), startLine: line + lineIn(text, match.index), endLine: line + lineIn(text, end) });
  }
  return found;
}

/* ── All of it ──────────────────────────────────────────────────────────── */

/** The repository says what it took from a work, or that it is one of its kind. */
const AS_BASIS = /\b(?:implement(?:s|ed|ing|ation)|based on|follow(?:s|ing)|according to|describe[sd]|proposed?|proposes|specifie[sd]|defined?|defines|introduce[sd]|inspired by|adapted from|from the paper|as per|in accordance|conforms?|complian(?:t|ce))\b/i;
const IS_LOG = /^(?:change-?log|changes|history|news|releases?|release-?notes|what-?s-?new)\b/i;
const IS_LEGAL = /^(?:licen[cs]e|copying|notice|copyright|third-?party|patents)/i;

export function readFoundations(index: CodebaseIndex, files: FileTexts): StoryFoundation[] {
  const references: Reference[] = [];
  const titles = new Map<string, string>();
  const known = new Map(index.files.map((file) => [file.path, file]));
  // A project with a folder of its own proposals means those by "RFC 12".
  const hasOwnNumbers = index.files.some(({ path }) => /(?:^|\/)rfcs?\//i.test(path));
  for (const [path, whole] of files) {
    const file = known.get(path);
    if (/\.bib$/i.test(path)) { for (const { work, title } of bibliography(normaliseNewlines(whole.slice(0, LONGEST)))) if (!titles.has(work.id)) titles.set(work.id, title); continue; }
    if (!file || (file.category !== "source" && file.category !== "docs") || IS_LEGAL.test(baseName(path)) || !HINT.test(whole)) continue;
    const text = normaliseNewlines(whole.slice(0, LONGEST));
    if (file.category === "docs") {
      references.push(...referencesIn(documentLines(path, text), hasOwnNumbers));
      for (const { work, title, startLine, endLine } of bibliography(text)) {
        if (!titles.has(work.id)) titles.set(work.id, title);
        references.push({ work, path, startLine, endLine, words: "", title, isCode: false, isEntry: true });
      }
      continue;
    }
    const language = languageOf(path, text);
    if (!language) continue;
    for (const passage of commentsIn(path, text, language)) {
      const words = passage.lines.join("\n");
      if (words.length <= LONGEST_COMMENT && HINT.test(words)) references.push(...referencesIn(passage, hasOwnNumbers));
    }
  }

  const works = new Map<string, Reference[]>();
  for (const one of references) { const same = works.get(one.work.id); if (!same) works.set(one.work.id, [one]); else if (!same.some(({ path, startLine }) => path === one.path && startLine === one.startLine)) same.push(one); }
  const weigh = ({ path, isCode, isEntry }: Reference) => isCode ? /(?:^|\/)(?:examples?|samples?|demos?)\//i.test(path) ? 0.8 : 2 : isEntry ? 0.6 : IS_LOG.test(baseName(path)) ? 0.2 : /^readme\b/i.test(path) ? 1.7 : 0.8;
  /** How much a sentence says about what the work is to this repository. */
  const telling = ({ words, path, isCode }: Reference) => !words ? -1 : Math.min(12, wordCount(words)) / 12 + (AS_BASIS.test(words) ? 0.5 : 0) + (isCode ? 0.25 : 0) + (/^readme\b/i.test(path) ? 0.3 : IS_LOG.test(baseName(path)) ? -0.6 : 0);
  const ranked = [...works.values()].map((list) => {
    // The place that says most about it, then code before documents.
    const ordered = list.map((one) => ({ one, weight: weigh(one), says: telling(one) })).sort((a, b) => Number(b.one.isCode) - Number(a.one.isCode) || b.weight - a.weight || compareText(a.one.path, b.one.path) || a.one.startLine - b.one.startLine);
    const best = ordered.reduce((a, b) => b.says > a.says + 0.001 ? b : a);
    ordered.unshift(...ordered.splice(ordered.indexOf(best), 1));
    const { work } = ordered[0]!.one;
    const title = work.title ?? titles.get(work.id) ?? ordered.find(({ one }) => one.title)?.one.title ?? null;
    const worth = Math.max(...ordered.map(({ weight }) => weight)) + Math.min(1.5, Math.log2(ordered.length) * 0.5) + (title ? 0.4 : 0) - (work.kind === "article" ? 0.5 : 0);
    return { work, title, ordered: ordered.map(({ one }) => one), worth };
  }).filter(({ worth }) => worth >= 0.9).sort((a, b) => b.worth - a.worth || compareText(a.work.id, b.work.id));

  let articles = 0;
  return ranked.filter(({ work }) => work.kind !== "article" || (articles += 1) <= MOST_ARTICLES).slice(0, MOST).map(({ work, title, ordered }): StoryFoundation => {
    // Two lines of one file say less than one line each of two files.
    const seen = new Map<string, number>();
    const spread = ordered.map((one, at) => { const count = (seen.get(one.path) ?? 0) + 1; seen.set(one.path, count); return { one, at, count }; }).sort((a, b) => Number(b.at === 0) - Number(a.at === 0) || Number(a.count > 2) - Number(b.count > 2) || a.at - b.at).slice(0, MOST_CITATIONS).sort((a, b) => a.at - b.at);
    return { id: work.id, kind: work.kind, title: title && plainLine(title), url: work.url, citations: spread.map(({ one }) => citeLines(index, one.path, files.get(one.path)!, one.startLine, one.endLine)), words: ordered[0]!.words === title ? "" : ordered[0]!.words };
  });
}
