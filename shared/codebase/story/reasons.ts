/**
 * Why a change was made, from what people wrote about it. The sentence that
 * carries the reason is picked and quoted as it stands. Only when nobody said
 * anything does the change itself speak, and then it is marked as a guess.
 */
import { classifyPath } from "../classify.js";
import type { HistoryCommit, HistoryDiscussion, HistorySession, StoryBasis, StoryQuote, StoryReason, StoryReasonKind, StorySource } from "../story-types.js";
import { kindFromLabels, kindOfTitle, readMessage } from "./messages.js";
import { createSources, isSameQuote, type Sources } from "./sources.js";
import { fitQuote, holdsPrivate, quoteAround, readability, readable, sentencesOf, type Sentence } from "./text.js";

/** One change, with whatever was read about it. */
export interface Behind {
  /** The commit, or the merge of a pull request. */
  commit: HistoryCommit;
  /** The commits a pull request brought in. */
  commits?: readonly HistoryCommit[];
  pull?: HistoryDiscussion | null;
  /** The issues it settles. */
  issues?: readonly HistoryDiscussion[];
  /** Recorded sessions; those of other commits are passed over. */
  sessions?: readonly HistorySession[];
  /** What else was written about it by its makers, such as a decision record or a line of the changelog. */
  notes?: readonly Note[];
  /** Path of the part of the code it changed most, to be named in a sentence. */
  part?: string | null;
}

export interface Note {
  text: string;
  /** Holds the source, and gives its id. Called only when the note is quoted. */
  source: () => string;
  /** How far it is about this change alone, from 0 to 1. */
  weight?: number;
}

export interface Reasoning {
  /** What was wrong or missing, in the words of whoever had it. */
  problem: StoryQuote | null;
  /** The best evidence first; at most 3. */
  reasons: StoryReason[];
  /** What was considered and not done; at most 3. */
  turnedDown: StoryQuote[];
  /** Everything the quotes were taken from. */
  sources: StorySource[];
}

/** Words that only ever lead to a reason, even in a title. */
const BECAUSE = /\b(?:because|so that|so (?:we|you|it|they|users?|people|a|an|the|that|no|every|any|one|all)\b|in order to|to (?:avoid|prevent|ensure|make sure|stop|allow|let|help)\b|otherwise|turns? out|turned out|due to|caused by|motivated by|therefore|given that|since (?:the|it|we|this|that|there|they|not|most|many|some)\b|reason)/i;
/** Words that lead to a reason. */
const CAUSE = /\b(?:because|so that|so (?:we|you|it|they|users?|people|a|an|the|that|no|every|any|one|all)\b|in order to|to (?:avoid|prevent|ensure|make sure|stop|allow|let|reduce|help|make it|fix)\b|instead of|rather than|otherwise|the (?:\w+ )?(?:reason|motivation|problem|issue|trouble|idea|goal|aim|point|rationale|purpose) (?:is|was|here|being|behind|for|with)|turns? out|turned out|which (?:means?|meant|causes?|caused|leads?|led|makes?|made|breaks?|broke|results?|resulted|lets?|allows?|can|could|is why|was)|this (?:way|means|lets|allows|makes|fixes(?! (?:#|gh-|issue)?\d)|avoids|prevents|ensures|helps|breaks|caused|causes|leads|led|results)|means? (?:that|you|we|a|an|the|no|every)|meant|mak(?:es?|ing) \S+(?: \S+){0,6} (?:faster|easier|simpler|possible|clearer|smaller|safer|cheaper|quicker)|due to|caused by|leads? to|result(?:s|ed)? in|for (?:this|that) reason|motivated by|hence|therefore|given that|since (?:the|it|we|this|that|there|they|you|not|most|many|some)|as (?:it|we|this|that|there|the) (?:is|was|are|were|would|can|could|does|do)|even (?:though|when|if)|whenever)\b/i;
/** Words for something that goes wrong. */
const TROUBLE = /\b(?:fail(?:s|ed|ing|ures?)?|crash\w*|wrong(?:ly)?|incorrect(?:ly)?|broken|breaks?|broke|bugs?|buggy|regress\w+|leak(?:s|ed|ing|age)?|hangs?|hung|los(?:t|es|ing)|misses|unable|(?:unhandled|uncaught) \w*(?:exceptions?|errors?)|panic(?:s|ked|king)?|surpris\w+|unexpected(?:ly)?|impossible|painful|vulnerab\w+|corrupt\w*|silently|deadlock\w*|race condition|flaky|spurious|bogus|(?:did|do|does)(?: not|n['’]?t) (?:work|run|build|compile|match|handle|support|respect|get|show|load|start|find|update|close)|infinite(?:ly)?|cve-\d+|errors? (?:out|when|if|on|in|was|were|about)|(?:an?|this|these|such|type|import|syntax) errors?)\b/i;
/** How things were, and what was done or might be done about it: a problem is told in the first way, not in the second. */
const BEFORE = /\b(?:previously|before (?:this|that|now)|used to|currently|at the moment|until now|so far|today)\b/i;
const REMEDY = /\b(?:fix(?:es|ed)|improv\w+|clean(?:s|ed)? up|we (?:now|add|fix|instead|could|should|might)|now|instead|if we|we['’]d|i (?:think|believe)|got this)\b/i;
/** Trouble that was looked for and not found. */
const NO_TROUBLE = /\b(?:no|any|without|not an?|zero|avoids?|prevents?) (?:\w+ )?(?:errors?|bugs?|problems?|issues?|failures?|warnings?|regressions?|crashes|exceptions?)\b/i;
/** Words that may tell of something missing or hard, and may as well describe how a thing works. */
const LACK = /\b(?:slow(?:er|ly|ness)?|missing|doesn['’]?t|does not|didn['’]?t|did not|isn['’]?t|is not|aren['’]?t|are not|wasn['’]?t|cannot|can['’]?t|couldn['’]?t|could not|won['’]?t|no longer|never|errors?|confus\w+|annoy\w*|unfortunately|hard(?:er)? to|difficult|tedious|pain|too (?:slow|many|much|big|large|long|easy|late|early)|only (?:works?|worked|handles?|handled|supports?|supported|looks?|checks?)|not (?:possible|supported|clear|obvious|enough|safe)|no way to|unsafe|twice|ignored|race|stale|problem|trouble|limit(?:ed|ation)s?|lack(?:s|ed|ing)?|frowned|useless|redundant|duplicate[sd]?|deprecated|end of life|unmaintained|abandoned)\b/i;
/** Words for something people want. */
const WISH = /\b(?:allow(?:s|ed|ing)?|lets?|mak(?:es?|ing) it (?:possible|easy|easier|simpler|clear)|(?:users?|people|you|we|one|callers|developers|they|everyone|anyone|others) can\b|useful|helpful|handy|want(?:s|ed)? to|wants?|need(?:s|ed)?|would like|would be (?:nice|great|useful|good|better|helpful)|asked for|requested|easier|convenien\w+|helps?|handle|enables?|possible to|able to|support for)\b/i;
/** Only a change that says so was made for speed. */
const SPEED = /\b(?:faster|slow(?:er|ly|ness)?|speed(?:s|up)?|performance|perf|latency|throughput|memory (?:use|usage)|allocations?|\d+(?:\.\d+)?x (?:faster|slower|quicker)|quicker|overhead)\b/i;
const HARM = /\b(?:security|vulnerab\w+|attack\w*|exploit\w*|malicious|cve-\d+|untrusted|injection|denial of service)\b/i;
/** Talk about the work rather than about the reason for it. */
const ASIDE = /\b(?:invasive (?:change|commit|patch|refactor\w*)|(?:big|huge|large|giant) (?:commit|diff|patch|pr)|a bit (?:strange|weird|odd|ugly|hacky|gross)|(?:i|we) (?:never|haven['’]?t|have not|didn['’]?t) (?:investigat|look|test|try|bother)\w*|i (?:have )?no idea|left (?:for|as an)|(?:in|for) (?:a )?(?:follow[- ]?up|subsequent|later|future) (?:commits?|prs?|patch\w*|change|work)|(?:next|previous|last|following) commit|locally|blocked (?:by|on|locally)|let me know|please (?:review|let|merge|see|note|check|feel)|thanks?|thank you|lgtm|my first|first (?:pr|contribution|time)|sorry|feel free|happy to|i(?:'ve| have) (?:read|added|updated|tested|run|also|signed)|tests? (?:pass|passing|added|are included)|todo|wip|screenshots?|steps to reproduce|expected behaviou?r|actual behaviou?r|to reproduce|this pr is|code of conduct|contributing guide|(?:on|in) my (?:machine|system|laptop)|ping|bump(?:ing)?|reviewers?|merge conflicts?|rebased?|not sure|any (?:thoughts|feedback|ideas)|what do you think|hope this|hi all|hello)\b|^(?:hi|hey|note|nb|ps|edit|update|disclaimer)\b/i;
/** One thing more, after the reason has been given. */
const ALSO = /^(?:also|additionally|furthermore|moreover|besides|finally|lastly|while (?:we['’]re|i['’]m|here|at it)|in addition|note that|(?:we|i|it) also|by the way|btw|(?:un)?like \w+|for example|e\.g\.|see\b)/i;
/** A condition on something named before: "If it isn't, …". */
const DANGLING = /^(?:if|when|since|because|although|though|while|whenever|unless|until|once|even if|even though|as)\s+(?:it|this|that|they|these|those|so|not|he|she|both|neither|one)\b/i;
const RESTATES = /^(?:(?:this|the|my) (?:commit|pr|pull request|patch|change|changeset|mr|diff|branch|series)\b|(?:also|then|and|we|i|it)?\s*(?:now\s+|also\s+)?(?:add(?:s|ed|ing)?|remov(?:e[sd]?|ing)|updat(?:e[sd]?|ing)|us(?:e[sd]?|ing)|mov(?:e[sd]?|ing)|renam(?:e[sd]?|ing)|refactor(?:s|ed|ing)?|chang(?:e[sd]?|ing)|implement(?:s|ed|ing)?|introduc(?:e[sd]?|ing)|bump(?:s|ed)?|replac(?:e[sd]?|ing)|extract(?:s|ed)?|switch(?:es|ed)?|convert(?:s|ed)?|clean(?:s|ed)?|regenerate[sd]?|document(?:s|ed)?|test(?:s|ed)?|bring(?:s)?|includes?|creates?d?|wir(?:e[sd]?|ing)|mak(?:e|es|ing)|made)\b)/i;
/** Something thought of, tried or proposed that did not happen. */
const TURNED_DOWN = /\b(?:alternatives?(?:ly)?\b|considered (?:\w+ing|a|an|the|using|to|instead|and|but|other)|(?:could|might) (?:also )?have|(?:another|other|one|a different) (?:options?|approach(?:es)?|way|possibilit(?:y|ies)|idea|solution|alternative)|(?:i|we) (?:first|initially|originally|also|briefly|had) ?(?:tried|thought|considered|wanted|attempted)|tried (?:to|using|a|an|the|with|making|having)|decided (?:not to|against|to not)|reject(?:ed|ing)|ruled out|not worth|opted (?:for|not|to)|chose .{3,80} over|in favou?r of|at first|one (?:could|might) (?:argue|also|think|instead)|would (?:have (?:been|required|meant)|require .{3,60} but)|(?:didn['’]?t|did not|doesn['’]?t|wouldn['’]?t) (?:work out|work well|help|seem|pan out)|down ?sides?|drawbacks?|trade-?offs?|instead of (?:\w+ing|a|an|the)\b.{0,120}\b(?:because|since|as|would|but))\b/i;
const WHY_SECTION = /\b(?:why|motivation|problem|background|context|rationale|reason|purpose|goal|issue|need|what(?:'s| is) wrong|current behaviou?r|pain|use case)\b/i;
const HOW_SECTION = /\b(?:test\w*|checklist|how|steps?|environment|screenshots?|todo|to do|changes?|files?|usage|examples?|api|version|logs?|reproduc\w*|validation|verification|qa|deploy\w*|type of change|migration|release notes?)\b/i;

type Voice = "maker" | "asker";

/** A text about the change, and how much its place says for it. */
interface Told {
  source: () => string;
  kind: StorySource["kind"];
  voice: Voice;
  text: string;
  sentences: Sentence[];
  weight: number;
}

interface Found {
  told: Told;
  text: string;
  score: number;
  /** Its words are about something that went wrong. */
  isTrouble: boolean;
  /** The paragraph it stands in. */
  paragraph: string;
}

const tokens = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);

/** How much of one text is already in another, from 0 to 1. */
function overlap(part: string, whole: string): number {
  const [small, large] = [tokens(part), tokens(whole)];
  return small.size ? [...small].filter((word) => large.has(word)).length / small.size : 1;
}

function weigh(told: Told, title: string): Found[] {
  const { text, sentences } = told;
  const items = new Set(sentences.filter(({ isItem }) => isItem).map(({ paragraph }) => paragraph)).size;
  return sentences.slice(0, 80).flatMap((sentence, at): Found[] => {
    const said = sentence.text;
    const clear = readability(said);
    if (!clear) return [];
    const [isCause, isTrouble, isLack, isWish] = [CAUSE.test(said), TROUBLE.test(said) && !NO_TROUBLE.test(said), LACK.test(said), WISH.test(said)];
    const isMeasured = SPEED.test(said);
    if (!isCause && !isTrouble && !isLack && !isWish && !isMeasured) return [];
    let score = (BECAUSE.test(said) ? 2.8 : isCause ? 2 : 0) + (isTrouble ? 2 : isLack ? 1 : 0) + (isWish ? 1.3 : 0) + (isMeasured ? 0.8 : 0);
    if (ASIDE.test(said)) score -= 4;
    if (ALSO.test(said)) score -= 1.6;
    if (RESTATES.test(said)) score -= isCause ? 0.8 : 2;
    if (overlap(said, title) > 0.75) score -= 3;
    // A question, or a sentence whose end is a list or an example that the quote would leave out.
    if (/\?$/.test(said)) score -= 1.5; else if (/:$/.test(said)) score -= at < 2 ? 0.6 : 1.5;
    // One item of a long list is a detail of the change, not the reason for it.
    if (sentence.isItem && items > 4) score -= 1.4;
    score += WHY_SECTION.test(sentence.section) ? 1.5 : HOW_SECTION.test(sentence.section) ? -1.5 : 0;
    // People say why at the beginning, and explain how further down.
    score += at < 2 ? 1.4 : at < 4 ? 0.8 : at < 7 ? 0 : at < 14 ? -0.9 : -2;
    const quote = quoteAround(text, sentences, at, isCause ? CAUSE : isTrouble ? TROUBLE : isLack ? LACK : isWish ? WISH : SPEED);
    if (quote === null) return [];
    // "If it isn't, …" says nothing without the sentence that names it.
    if (DANGLING.test(quote)) score -= 2.4;
    if (/^[("'[]?(?:\(|@\w)/.test(quote)) score -= 1.5;
    score *= clear * told.weight;
    return score < 1.4 ? [] : [{ told, text: quote, score, isTrouble, paragraph: sentences.filter(({ paragraph }) => paragraph === sentence.paragraph).map((one) => one.text).join(" ") }];
  }).sort((a, b) => b.score - a.score);
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const counted = (count: number, one: string, many = `${one}s`) => `${NUMBERS[count] ?? count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

/** What to say about each kind of reason. `@` is where the part of the code goes, as "in `parser`". */
const SENTENCES: Readonly<Record<StoryReasonKind, { stated: string; linked: string; inferred: string }>> = {
  bug: { stated: "It mends something@ that was going wrong.", linked: "It answers a problem@ that someone had reported.", inferred: "This looks like a fix" },
  need: { stated: "It makes something possible@ that was not before.", linked: "It answers something that people had asked for@.", inferred: "This looks like something new" },
  speed: { stated: "It was meant to make things@ faster or lighter.", linked: "Someone had found things@ too slow, and this answers that.", inferred: "This looks like work on speed" },
  security: { stated: "It closes a way to do harm@.", linked: "It closes a security problem@ that had been reported.", inferred: "This looks like a security fix" },
  design: { stated: "It changes how things are done@.", linked: "It changes how things are done@, after someone had raised it.", inferred: "This looks like a change to how things are done" },
  simplify: { stated: "It makes the code@ simpler to work with.", linked: "It makes the code@ simpler, after someone had raised it.", inferred: "This looks like tidying up" },
  upkeep: { stated: "It keeps the tools and packages around the code in order.", linked: "It keeps the tools and packages around the code in order, after someone ran into trouble.", inferred: "This looks like upkeep" },
  docs: { stated: "It explains something that was not clear.", linked: "It explains something that someone had not found clear.", inferred: "This looks like work on the documents" },
  undo: { stated: "It takes an earlier change@ back.", linked: "It takes an earlier change@ back, after someone ran into trouble.", inferred: "It takes an earlier change back" },
};
const sentence = (kind: StoryReasonKind, basis: "stated" | "linked", part: string | null | undefined) => SENTENCES[kind][basis].replace("@", part && part !== "." ? ` in \`${part.replaceAll("`", "'")}\`` : "");

/** What a change was for, judged from its title and labels first and from the words of its reasons after that. */
function kindOf(known: StoryReasonKind | null, words: readonly string[]): StoryReasonKind {
  if (known !== null && known !== "need" && known !== "design") return known;
  const says = (pattern: RegExp) => words.some((text) => pattern.test(text));
  if (says(HARM)) return "security";
  if (says(SPEED)) return "speed";
  return known ?? (says(TROUBLE) ? "bug" : says(WISH) && !says(LACK) ? "need" : "design");
}

/** What the change itself suggests, as a modest sentence. Null when it suggests nothing. */
export function inferReason(kind: StoryReasonKind | null, files: NonNullable<HistoryCommit["files"]>): StoryReason | null {
  const own = files.filter(({ path }) => /^(?:source|test|docs|config|build)$/.test(classifyPath(path).category));
  const [added, removed] = [own.reduce((sum, file) => sum + file.additions, 0), own.reduce((sum, file) => sum + file.deletions, 0)];
  const kinds = new Set(own.map(({ path }) => classifyPath(path).category));
  const tests = own.filter(({ path, additions }) => classifyPath(path).category === "test" && additions > 0).length;
  const guess = kind ?? (own.length && kinds.size === 1 && kinds.has("docs") ? "docs" : own.length && kinds.size === 1 && kinds.has("test") ? "upkeep" : removed > 20 && removed > added * 2 ? "simplify" : null);
  if (guess === null) return null;
  if (!own.length) return guess === "undo" ? { kind: guess, basis: "inferred", text: `${SENTENCES.undo.inferred}, and nobody wrote down why.`, quotes: [] } : null;
  const size = `it changes ${counted(added + removed, "line")} in ${counted(own.length, "file")}`;
  const facts = guess === "docs" && kinds.size === 1 ? "it changes only documents" : guess === "simplify" && removed > added ? `it removes ${counted(removed, "line")} and adds ${NUMBERS[added] ?? added.toLocaleString("en-GB")}`
    : guess === "need" && added > removed * 3 ? `it adds ${counted(added, "line")} in ${counted(own.length, "file")}${tests ? `, ${tests === 1 ? "a test" : "tests"} among them` : ""}` : `${size}${tests && guess !== "upkeep" ? ` and adds to ${tests === 1 ? "a test" : "the tests"}` : ""}`;
  return { kind: guess, basis: "inferred", text: guess === "undo" ? `${SENTENCES.undo.inferred}, and nobody wrote down why.` : `${SENTENCES[guess].inferred}: ${facts}.`, quotes: [] };
}

/** What a message says after its title. Without an empty line between them the title runs on, and the whole message is one text. */
export function wordsOf({ message }: HistoryCommit): string {
  return /^[^\n]*\n[^\S\n]*\S/.test(message) && !/^Merge /.test(message) ? message : readMessage(message).body;
}

/** The first line of a message or the title of a discussion, when it can be quoted as it stands. */
function titleQuote(raw: string): string | null {
  const line = readable(raw).split("\n")[0]!.trim();
  return line && !holdsPrivate(line) && !line.includes("\u0000") && readability(line) ? fitQuote(line) : null;
}

/**
 * The reasons behind one change, the best evidence first: what was asked for in
 * a recorded session, the text of the pull request, the message of the commit,
 * the issue it settles, and what else its makers wrote about it.
 */
export function reasonsBehind(change: Behind, sources: Sources = createSources()): Reasoning {
  const { commit, commits = [], pull = null, issues = [], sessions = [], notes = [], part = null } = change;
  const everyCommit = [commit, ...commits.filter(({ sha }) => sha !== commit.sha)];
  const message = readMessage(commit.message);
  const title = pull ? readMessage(pull.title).title || message.title : message.title;
  const known = (pull ? kindFromLabels(pull.labels) ?? kindOfTitle(title) : null) ?? message.kind;
  const quoteds = new Set<string>();
  const hear = (source: () => string, kind: Told["kind"], voice: Voice, raw: string, weight: number): Told => { const text = readable(raw); return { source, kind, voice, text, sentences: sentencesOf(text), weight }; };

  const own = new Set(everyCommit.map(({ sha }) => sha));
  const makers: Told[] = [
    ...sessions.filter((session) => own.has(session.commit)).slice(0, 4).map((session) => hear(() => sources.session(session), "session", "maker", session.prompts.slice(0, 6).join("\n\n"), 1.15)),
    ...(pull?.body ? [hear(() => sources.discussion(pull), "pull", "maker", pull.body, 1.1)] : []),
    ...everyCommit.slice(0, 40).flatMap((one, at) => { const body = wordsOf(one); return body ? [hear(() => sources.commit(one), "commit", "maker", body, at === 0 ? 1 : everyCommit.length < 5 ? 0.9 : 0.75)] : []; }),
    ...notes.slice(0, 6).map(({ text, source, weight = 0.9 }) => hear(source, "document", "maker", text, weight)),
  ];
  const askers: Told[] = issues.slice(0, 4).map((issue) => hear(() => sources.discussion(issue), "issue", "asker", issue.body, 1));
  const said = makers.map((told) => weigh(told, title));
  const asked = askers.map((told) => weigh(told, title));

  const best = (lists: readonly Found[][]) => lists.flat().sort((a, b) => b.score - a.score);
  const quote = (found: Pick<Found, "told" | "text">): StoryQuote => { const source = found.told.source(); quoteds.add(source); return { text: found.text, source }; };

  /* The problem: whoever had it tells it best, and after them whoever mended it. */
  let problem: StoryQuote | null = null;
  const complaint = best(asked)[0] ?? null;
  const symptom = said.flat().filter(({ told }) => told.kind !== "document").map((found) => ({ found, worth: found.score + (BEFORE.test(found.text) ? 1 : 0) - (REMEDY.test(found.text) ? 2.5 : 0) })).filter(({ found, worth }) => found.isTrouble && worth >= 2.6).sort((a, b) => b.worth - a.worth)[0]?.found ?? null;
  if (complaint) problem = quote(complaint);
  else {
    const issue = issues.find(({ title: line }) => titleQuote(line));
    if (issue) { const source = sources.discussion(issue); quoteds.add(source); problem = { text: titleQuote(issue.title)!, source }; }
  }

  /* The reasons: the most telling sentence, and one more when it adds something. */
  const reasons: StoryReason[] = [];
  const give = (kind: StoryReasonKind, basis: "stated" | "linked", quotes: StoryQuote[]) => reasons.push({ kind, basis, text: sentence(kind, basis, part), quotes });
  const ranked = said.flatMap((list) => list.slice(0, 3)).sort((a, b) => b.score - a.score);
  const given: Found[] = [];
  for (const found of ranked) {
    if (given.length >= 2 || found.score < (given.length ? Math.max(3, given[0]!.score * 0.72) : 2.2)) break;
    if ([problem, ...given].some((earlier) => isSameQuote(earlier, found)) || (given[0] && overlap(found.text, given[0].text) > 0.6)) continue;
    given.push(found);
  }
  const kind = kindOf(known, given.flatMap(({ text, paragraph }) => [text, paragraph]));
  if (!problem && symptom && given.length) {
    // Of two sentences, the one that tells what went wrong is the problem, and the other says what was done about it.
    const told = given.findIndex((found) => isSameQuote(found, symptom));
    if (told < 0 || given.length > 1) { problem = quote(symptom); if (told >= 0) given.splice(told, 1); }
  }
  if (given.length) give(kind, "stated", given.map(quote));

  // A title can hold the whole reason: "Handle errors on sockets so a leaving client cannot crash the server".
  if (!reasons.length) {
    const lines: Array<readonly [string, () => string]> = [...(pull ? [[pull.title, () => sources.discussion(pull)] as const] : []), [commit.message, () => sources.commit(commit)]];
    for (const [line, source] of lines) {
      const text = titleQuote(line);
      if (!text || !BECAUSE.test(text) || message.isRoutine || isSameQuote(problem, { text })) continue;
      const id = source();
      quoteds.add(id);
      give(kindOf(known, [text]), "stated", [{ text, source: id }]);
      break;
    }
  }
  // What the makers said comes first; without it, the problem they answered is the reason.
  if (!reasons.length && problem && sources.get(problem.source)?.kind === "issue") give(kindOf(known ?? kindFromLabels(issues[0]!.labels), [problem.text]), "linked", [problem]);
  if (!reasons.length) { const guess = inferReason(known, everyCommit.flatMap(({ files = [] }) => files)); if (guess) reasons.push(guess); }

  const turnedDown: StoryQuote[] = [];
  const talk = [...makers, ...askers, ...[pull, ...issues].flatMap((discussion) => (discussion?.replies ?? []).slice(0, 30).map(({ body }) => hear(() => sources.discussion(discussion!), discussion!.kind, "asker", body, 0.9)))];
  for (const told of talk) told.sentences.forEach((sentence, at) => {
    if (turnedDown.length >= 3 || !TURNED_DOWN.test(sentence.text) || readability(sentence.text) < 0.7 || ASIDE.test(sentence.text)) return;
    const text = quoteAround(told.text, told.sentences, at, TURNED_DOWN);
    if (text === null || turnedDown.some((earlier) => isSameQuote(earlier, { text })) || reasons.some(({ quotes }) => quotes.some((one) => isSameQuote(one, { text }))) || isSameQuote(problem, { text })) return;
    turnedDown.push(quote({ told, text }));
  });
  return { problem, reasons, turnedDown, sources: sources.pick(quoteds) };
}

/** The strength of what is known about a change: 2 when its makers said why, 1 when it answers somebody, 0 for a guess. */
export function strengthOf(basis: StoryBasis | undefined): number {
  return basis === "stated" ? 2 : basis === "linked" ? 1 : 0;
}
