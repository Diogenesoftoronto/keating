/**
 * Why a change was made, from whatever has been read about it: what was asked
 * for in a recorded session, what its makers wrote, and the trouble it answers.
 * The note beside the code, the review of a change, the tutor and the command
 * line all say it from here, so that they never disagree.
 */
import type { AskedSession } from "../entire.js";
import { normaliseNewlines } from "../hash.js";
import { cleanWords, clip } from "../plain.js";
import type { RepoChange } from "../source.js";
import type { HistoryCommit, HistoryDiscussion, StoryQuote, StoryReason, StorySource, StorySourceKind } from "../story-types.js";
import { readMessage } from "../story/messages.js";
import { reasonsBehind, wordsOf, type Reasoning } from "../story/reasons.js";
import { createSources, isSameQuote } from "../story/sources.js";
import { fitQuote, holdsPrivate, MAX_QUOTE, readability, readable, sentencesOf } from "../story/text.js";
import type { Discussion } from "./reader.js";

/** What has been read about one change. All of it can be missing. */
export interface Evidence {
  sessions?: readonly AskedSession[];
  discussion?: Discussion;
  /** The commits it is made of, for a pull request. */
  commits?: readonly HistoryCommit[];
}

/** Exact words, and whether the sentence they are from began before them or goes on after them. */
export interface CutQuote extends StoryQuote {
  isCutBefore?: true;
  isCutAfter?: true;
}

export interface WhyChange extends Reasoning {
  commit: HistoryCommit;
  /** The first line of its message as a title. */
  title: string;
  /** Who made it. Where the forge made the commit itself, whoever opened its pull request, once that was read. Null when that is not known. */
  by: string | null;
  /** The file it is told for, by the name that it left the file with. */
  path?: string;
  problem: CutQuote | null;
  reasons: Array<StoryReason & { quotes: CutQuote[] }>;
  turnedDown: CutQuote[];
  /** What was asked for, in the words of whoever asked: the first request of each recorded session, at most 2. */
  asked: CutQuote[];
  /**
   * How the pull request, the commit and the issues begin, one quote from each.
   * A pull request without words of its own is spoken for by its first commit
   * that has some. They are told where no reason was found: a reason can be put
   * in more ways than anyone can list, and whoever reads the words will see it.
   */
  openings: CutQuote[];
  /** Nobody wrote more than a title, in anything that was read. */
  isBare: boolean;
  /** Other changes in the list that the same request led to. */
  also: HistoryCommit[];
  /** Nothing anyone would ask about, such as formatting or a version number. */
  isRoutine: boolean;
}

const MOST_REQUESTS = 2;

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Nothing in it was taken out, and nothing in it is anyone's address or key. */
const plainQuote = (words: string) => !words.includes("\u0000") && !holdsPrivate(words);

/** Says only the same as the title, with a word more or less. */
function isEcho(text: string, title: string): boolean {
  const known = new Set(bare(title).split(" "));
  const words = bare(text).split(" ").filter((word) => word.length > 2);
  return words.filter((word) => known.has(word)).length >= words.length * 0.75;
}

/** "Fixes #12", "Refs: https://…" and what git writes about a revert say where to look, and nothing else. */
const POINTERS = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|see|pr|address(?:es)?|amends|follow(?:s|ed)?[- ]?up (?:on|to|of)|this reverts commit):?\s*(?:(?:(?:[\w.-]+\/[\w.-]+)?#\d+|https?:\S+|[0-9a-f]{7,40}\b)[\s,.]*(?:and\s+)?)+|https?:\S+/gi;

/** Whether a text says anything beyond what it is linked to. */
export function saysMore(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.replace(POINTERS, ""));
}

/**
 * How a text begins: whole sentences from its first paragraph, as far as a
 * quote goes, or else the first item of its list. Words too few for a sentence
 * will do when there are no others: "too specific" can be all there is to say
 * about a removal. Null when nothing in it can be quoted.
 */
function openingOf(raw: string, title: string): string | null {
  const text = readable(raw);
  const sentences = sentencesOf(text);
  // What a colon announces is a list or an example, which a quote would leave out.
  const own = sentences.filter((one) => saysMore(one.text) && !/(?::|\bsee)$/i.test(one.text) && !isEcho(one.text, title));
  const isClear = (words: string) => readability(words) > 0;
  const clear = own.filter((one) => isClear(one.text));
  const first = clear.find(({ isItem }) => !isItem) ?? clear[0] ?? own.find((one) => /\p{L}{2}\S*\s+\S*\p{L}{2}/u.test(one.text) && plainQuote(one.text));
  if (!first) return null;
  let { end } = first;
  for (const next of sentences.slice(sentences.indexOf(first) + 1)) {
    if (next.paragraph !== first.paragraph || next.end - first.start > MAX_QUOTE || !isClear(next.text)) break;
    end = next.end;
  }
  const words = text.slice(first.start, end);
  return fitQuote(plainQuote(words) ? words : first.text);
}

/** Finds out whether a quote was cut in the middle of a sentence, from the text it was taken from. */
function marked(quote: StoryQuote, whole: string): CutQuote {
  const at = whole.indexOf(quote.text);
  if (at < 0) return quote;
  // Someone's own line breaks are no end. An empty line and the next item of a list are.
  const isCutBefore = /[\p{L}\p{N},][^\S\n]*(?:\n|[^\S\n])$/u.test(whole.slice(Math.max(0, at - 80), at));
  const isCutAfter = !/[.!?…:;。！？]["'”’)\]*_`]*$/.test(quote.text) && /^[^\S\n]*\n?[^\S\n]*(?![-*+•] |\d+[.)] )[^\s]/.test(whole.slice(at + quote.text.length, at + quote.text.length + 80));
  return { ...quote, ...(isCutBefore ? { isCutBefore } : {}), ...(isCutAfter ? { isCutAfter } : {}) };
}

/** A quote as it is shown, with a mark where the sentence goes on without it. */
export function asShown({ text, isCutBefore, isCutAfter }: CutQuote): string {
  return `${isCutBefore ? "… " : ""}${text}${isCutAfter ? " …" : ""}`;
}

/**
 * Puts together why one change was made. With `path`, which is what the file
 * was called then, only sessions that changed that file count, or whose record
 * does not say what they changed. The sources carry the names of whoever wrote
 * them in `by`, because there is no list of people here to look them up in, and
 * a session is called by whom its requests were put to: the record does not say
 * who typed them.
 */
export function whyChange(commit: HistoryCommit, { sessions = [], discussion, commits = [] }: Evidence = {}, path?: string): WhyChange {
  // A forge names whoever opened a discussion by account alone. Whoever also made one of the commits has a name there.
  const names = new Map([commit, ...commits].map(({ handle, author }) => [handle, author]));
  const sources = createSources({ personOf: (name, handle) => name || (handle && names.get(handle)) || handle });
  const made = new Set([commit, ...commits].map(({ sha }) => sha));
  const own = sessions.filter((session) => made.has(session.commit) && (!path || !session.files.length || session.files.includes(path)));
  const requests = new Map(own.map((session) => [session.prompts[0]!, session]));
  const asked = [...requests].slice(0, MOST_REQUESTS).map(([request, session]): StoryQuote => ({ text: clip(request, MAX_QUOTE), source: sources.session(session) }));
  const agents = new Map(own.map((session) => [sources.session(session), session.agent]));
  const { title, isRoutine } = readMessage(commit.message);
  const { pull = null, issues = [] } = discussion ?? {};
  const reasoning = reasonsBehind({ commit, commits, pull, issues }, sources);
  const opening = (text: string, source: () => string, heading = title): StoryQuote[] => { const words = openingOf(text, heading); return words ? [{ text: words, source: source() }] : []; };
  const proposed = pull ? opening(pull.body, () => sources.discussion(pull)) : [];
  // Where a pull request says nothing itself, the first of its commits that does speaks for it.
  const speaker = proposed.length ? undefined : commits.find((one) => openingOf(wordsOf(one), readMessage(one.message).title));
  const openings = [
    ...proposed, ...opening(wordsOf(commit), () => sources.commit(commit)), ...(speaker ? opening(wordsOf(speaker), () => sources.commit(speaker), readMessage(speaker.message).title) : []),
    ...issues.flatMap((issue) => opening(issue.body, () => sources.discussion(issue))),
  ];
  const texts = [pull?.body ?? "", ...[commit, ...commits].map(wordsOf), ...issues.map(({ body }) => body)];
  const wholes = new Map([
    ...own.map((session) => [sources.session(session), session.prompts.join("\n\n")] as const),
    ...[commit, ...commits].map((one) => [sources.commit(one), one.message] as const),
    ...[pull, ...issues].flatMap((one) => one ? [[sources.discussion(one), [one.body, ...(one.replies ?? []).map(({ body }) => body)].join("\n\n")] as const] : []),
  ].map(([id, text]) => [id, normaliseNewlines(text)]));
  const mark = (quote: StoryQuote) => marked(quote, wholes.get(quote.source) ?? "");
  const reasons = reasoning.reasons.map((reason) => ({ ...reason, quotes: reason.quotes.map(mark) }));
  return {
    commit, title: title || commit.sha.slice(0, 7), by: commit.author || pull?.author || null, ...(path ? { path } : {}), problem: reasoning.problem && mark(reasoning.problem), turnedDown: reasoning.turnedDown.map(mark),
    asked: asked.map(mark), openings: openings.map(mark), isBare: !texts.some((text) => saysMore(authorsWords(text))), also: [], isRoutine,
    // Whoever asked has said it better than any guess could.
    reasons: asked.length ? reasons.filter(({ basis }) => basis !== "inferred") : reasons,
    sources: sources.pick(new Set([...asked, ...openings].map(({ source }) => source).concat(reasoning.sources.map(({ id }) => id))))
      .map((source) => source.kind === "session" ? { ...source, title: `Asked of ${agents.get(source.id) ?? "an AI agent"}` } : source),
  };
}

/** The same for a change that is open for review. What its author wrote is in it already; `evidence` adds the issue and the requests, once they have been read. */
export function whyReview(change: RepoChange, { sessions, discussion }: Evidence = {}): WhyChange {
  const { kind, number, title, body, author, date, url, state, to, files, commits = [] } = change;
  const itself: HistoryCommit = (kind === "commit" && commits.find(({ sha }) => sha === to)) || {
    sha: to, message: [title, body].filter(Boolean).join("\n\n"), author: author ?? "", handle: null, coAuthors: [], date: date ?? "", parents: 1, url,
  };
  const touched = files.map(({ path, previousPath, additions, deletions }) => ({ path, ...(previousPath ? { previousPath } : {}), additions, deletions }));
  if (kind === "commit") return whyChange({ ...itself, files: touched }, { sessions, discussion });
  const pull: HistoryDiscussion = {
    kind: "pull", number: number!, title, body: body ?? "", author, url, openedAt: date ?? "", closedAt: state === "open" ? null : date, state: state ?? "open", labels: [], comments: 0, support: 0,
  };
  // It is no commit itself, so nothing made up for it here may be quoted as one, or stand in the way of its last commit, whose id it has.
  const whole = whyChange({ ...itself, sha: `pull:${number}`, message: title, files: touched }, { sessions, commits, discussion: { pull, issues: discussion?.issues ?? [] } });
  return { ...whole, commit: itself };
}

/** What a commit is called: the first line of its message. A merge goes by the title of what it brought in, where the lines below tell that. */
export function headingOf(message: string): string {
  const [line = ""] = message.split("\n", 1);
  const { title } = readMessage(message);
  return /^Merge/.test(line) && title && message.includes(title) ? title : line;
}

/** The same for a change that is open for review. */
export function titleOf({ kind, title, body, commits = [] }: RepoChange): string {
  return kind === "pull" ? title : headingOf(commits[0]?.message ?? [title, body].filter(Boolean).join("\n\n"));
}

/** Somebody wrote down why, as far as can be told from the words: a guess does not count, and neither does an opening. */
export function isTold({ asked, problem, reasons }: Pick<WhyChange, "asked" | "problem" | "reasons">): boolean {
  return asked.length > 0 || problem !== null || reasons.some(({ basis }) => basis !== "inferred");
}

/**
 * The same changes, newest first, except that a request which led to several of
 * them is told once, with the earliest: that is the one it was made for. The
 * others are named in its `also`, unless they have words of their own.
 */
export function tellOnce(changes: readonly WhyChange[]): WhyChange[] {
  const earliest = new Map<string, WhyChange>();
  for (const change of changes) if (change.asked[0]) earliest.set(change.asked[0].text, change);
  const also = new Map<WhyChange, HistoryCommit[]>();
  const told = changes.flatMap((change) => {
    const teller = change.asked[0] ? earliest.get(change.asked[0].text)! : change;
    if (teller === change) return [change];
    const rest = { ...change, asked: change.asked.slice(1) };
    if (isTold(rest)) return [rest];
    also.set(teller, [...(also.get(teller) ?? []), change.commit]);
    return [];
  });
  return told.map((change) => also.has(change) ? { ...change, also: also.get(change)! } : change);
}

/** A change in a list that keeps them all. */
export interface ToldChange {
  change: WhyChange;
  /** Title of the earlier change that tells the request behind both. */
  askedWith?: string;
}

/** The same for changes that all have to stay, because each of them wrote some of the lines: the later ones name the one that tells the request. Newest first. */
export function tellApart(changes: readonly WhyChange[]): ToldChange[] {
  const tellers = new Map(changes.map((change) => [change.asked[0]?.text, change]));
  return changes.map((change) => {
    const [request, ...asked] = change.asked;
    const teller = request ? tellers.get(request.text)! : change;
    return teller === change ? { change } : { change: { ...change, asked }, askedWith: teller.title };
  });
}

/** Nobody wrote anything about why that could be shown, not even something it could be read out of. */
export function isSilent(change: WhyChange): boolean {
  return !isTold(change) && !whatWasSaid(change).length;
}

/**
 * What to say of a change when there are no words to show. That nobody wrote
 * down why is said only of a change under review (`under`) that nothing is
 * linked to: what was not read may say it, and so may the comments on a pull
 * request that was opened with only a title.
 */
export function silenceOf({ isBare }: Pick<WhyChange, "isBare">, { discussion, under, proposal = "pull request" }: { discussion?: Discussion; under?: RepoChange; proposal?: string } = {}): string {
  if (!isBare) return "Keating found no reason in what was written.";
  const isProposed = under?.kind === "pull";
  const linked = discussion?.pull ? proposal : discussion?.issues.length ? "issue" : null;
  if (under && !isProposed && discussion && !linked) return "Nobody wrote down why this was done.";
  return `The ${isProposed ? proposal : "commit"} says no more than that${linked ? `, and the ${linked} was opened with only a title` : isProposed && under.commits?.length ? ", and neither does any of its commits" : ""}.`;
}

/** Words about a change from one source, ready to be shown. */
export interface Said {
  /** What to call them, so that a request is never taken for a commit message, or the other way round. */
  label: string;
  quotes: CutQuote[];
  source: StorySource;
}

export interface SaidOptions {
  /** Begins with the trouble, as a review does. Otherwise whoever asked for the change or made it speaks first. */
  problemFirst?: boolean;
  /** What the forge calls a change that is put forward: "pull request" when absent. */
  proposal?: string;
}

/** How people write the number of an issue: "#12". Radicle has ids in place of numbers, and those go by their first digits. */
export const shortNumber = (number: number | string) => /^\d{1,9}$/.test(String(number)) ? `#${number}` : String(number).slice(0, 7);

/** Who said it, in the order they are heard: whoever asked for the change, whoever made it, and whoever had the trouble. */
const TURNS: readonly StorySourceKind[] = ["session", "pull", "commit", "issue"];

/** Who said what about why a change was made, one entry for each source. What only repeats its title is left out. Where nobody is found to say why, it is how each of them began. */
export function whatWasSaid({ asked, problem, reasons, openings, sources, title, commit }: WhyChange, { problemFirst = false, proposal = "pull request" }: SaidOptions = {}): Said[] {
  const labels: Partial<Record<StorySourceKind, string>> = { session: "What was asked for", pull: `The ${proposal} says`, commit: "The commit message says", issue: "The problem it answers" };
  const heading = [title, commit.message.split("\n", 1)[0]!].map(bare);
  const said = new Map<string, Said>();
  const told: CutQuote[] = [];
  const say = (quote: CutQuote) => {
    const source = sources.find(({ id }) => id === quote.source);
    if (!source || heading.some((line) => line.includes(bare(quote.text))) || told.some((earlier) => isSameQuote(earlier, quote))) return;
    told.push(quote);
    const known = said.get(source.id);
    if (known) known.quotes.push(quote);
    else said.set(source.id, { label: labels[source.kind] ?? source.title, quotes: [quote], source });
  };
  // What was wrong comes before what was done about it, when one person tells both.
  [...(problem ? [problem] : []), ...asked, ...reasons.flatMap(({ quotes }) => quotes)].forEach(say);
  if (!said.size) openings.forEach(say);
  const turn = ({ id, kind }: StorySource) => problemFirst && id === problem?.source ? -1 : TURNS.indexOf(kind);
  return [...said.values()].sort((a, b) => turn(a.source) - turn(b.source));
}

/** A line such as `Signed-off-by:` or `Change-Id:`, which is there for programs. */
const TRAILER = /^(?:[A-Z][A-Za-z]*(?:-[A-Za-z]+)+|co-authored-by|signed-off-by):/;

/** What the author of a change wrote, whole: without the trailers at the end, addresses or keys. Empty when nothing is left. */
export function authorsWords(body: string | null): string {
  const lines = cleanWords(body ?? "").trim().split("\n");
  let end = lines.length;
  for (let at = end - 1; at >= 0; at -= 1) {
    if (TRAILER.test(lines[at]!)) end = at;
    // A long trailer goes on in the next line, further in.
    else if (/^\S/.test(lines[at]!)) break;
  }
  return lines.slice(0, end).join("\n").trim();
}
