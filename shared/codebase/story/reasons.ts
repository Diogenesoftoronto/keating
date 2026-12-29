/**
 * Why a change was made, from what people wrote about it. The sentence that
 * carries the reason is picked and quoted as it stands. Only when nobody said
 * anything does the change itself speak, and then it is marked as a guess. A
 * wrong reason is worse than none, so a sentence that could mean something else
 * is left where it is.
 */
import { classifyPath } from "../classify.js";
import type { HistoryCommit, HistoryDiscussion, HistoryFile, HistorySession, StoryBasis, StoryQuote, StoryReason, StoryReasonKind, StorySource } from "../story-types.js";
import { ALSO, ASIDE, BECAUSE, CAUSE, codeShare, DANGLING, FASTER, HARM, HOW_SECTION, LACK, LIMITS, NO_TROUBLE, OPTIONS_SECTION, PROOF, RESTATES, SPEED, spoken, tellsBefore, TEMPLATE, TROUBLE, wasWeighed, WEIGHED_CUE, WHY_SECTION, WISH } from "./cues.js";
import { kindFromLabels, kindOfTitle, readMessage } from "./messages.js";
import { createSources, isSameQuote, type Sources } from "./sources.js";
import { fitQuote, holdsPrivate, isTornOff, quoteAround, readability, readable, sentencesOf, type Sentence } from "./text.js";
import { counted, inWords, span } from "./words.js";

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
  /** How much of what it added is still in the code, from 0 to 1, when enough time has passed for that to say something. */
  left?: number | null;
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

/** A text about the change, and how much its place says for it. */
interface Told {
  source: () => string;
  kind: StorySource["kind"];
  /** Written before the change, about how things were then: an issue, or what somebody asked for. Everything else tells of it afterwards. */
  isBefore: boolean;
  text: string;
  sentences: Sentence[];
  weight: number;
}

interface Found {
  told: Told;
  text: string;
  /** The sentence it was picked for. */
  said: string;
  score: number;
  /** It says what was wrong. */
  isTrouble: boolean;
}

const tokens = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);

/** How much of one text is already in another, from 0 to 1. */
function overlap(part: string, whole: string): number {
  const [small, large] = [tokens(part), tokens(whole)];
  return small.size ? [...small].filter((word) => large.has(word)).length / small.size : 1;
}

/** How many words that mean something two texts share. */
function shared(one: string, other: string): number {
  const about = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) ?? []).filter((word) => !/^(?:that|this|with|from|into|when|where|which|what|have|been|were|will|would|could|should|their|there|they|them|then|than|only|also|some|more|most|other|after|before|because|instead|rather|make|makes|made|using|used|does|each|every|over|under|about|same|such|like|just|still|your|because)$/.test(word)).map((word) => word.replace(/(?:ies|es|s|ing|ed)$/, "")));
  const known = about(other);
  return [...about(one)].filter((word) => known.has(word)).length;
}

/** The sentences of a text that may carry the reason, the most telling first. */
function weigh(told: Told, title: string): Found[] {
  const { text, sentences, isBefore } = told;
  const items = new Set(sentences.filter(({ isItem }) => isItem).map(({ paragraph }) => paragraph)).size;
  /** Paragraphs that answer a question or a promise just before them: "Why?", "for three reasons:". */
  const answers = new Set<number>();
  sentences.forEach(({ text: line, paragraph, isItem }, at) => {
    if (!/^(?:but |so )?why\b.{0,80}\?$|\b(?:reasons?|factors|motivations?|advantages|benefits|problems)\b[^.]{0,40}:$/i.test(line)) return;
    for (const next of sentences.slice(at + 1, at + 40)) if (next.paragraph === paragraph || next.paragraph === paragraph + 1 || (next.isItem && !isItem)) answers.add(next.paragraph); else break;
  });
  return sentences.slice(0, 80).flatMap((sentence, at): Found[] => {
    const said = spoken(sentence.text);
    const clear = readability(sentence.text);
    if (!clear || TEMPLATE.test(said)) return [];
    const [isCause, isWish, isFaster] = [CAUSE.test(said), WISH.test(said), FASTER.test(said)];
    const hasTrouble = TROUBLE.test(said) && !NO_TROUBLE.test(said);
    const [before, previous] = [isBefore ? null : tellsBefore(said, at < 3), sentences[at - 1]];
    // "Before, we usually got it right. But with a path in front, …": the second sentence has the trouble, and is quoted with the first.
    const isTurn = !isBefore && previous?.paragraph === sentence.paragraph && /^(?:but|however|unfortunately|sadly|this|that|which)\b/i.test(said) && (hasTrouble || LACK.test(said)) && tellsBefore(spoken(previous.text), at < 4) !== null;
    const isTrouble = isBefore ? hasTrouble : before === "trouble" || isTurn;
    const isLack = isBefore && LACK.test(said);
    if (!isCause && !isTrouble && before === null && !isLack && !isWish && !isFaster) return [];
    let score = (BECAUSE.test(said) ? 2.8 : isCause ? 2 : 0) + (isTrouble ? isBefore ? 2 : 2.4 : before ? 1.2 : isLack ? 1 : 0) + (isWish ? 1.3 : 0) + (isFaster ? 1 : SPEED.test(said) ? 0.4 : 0);
    if (ASIDE.test(said)) score -= 4;
    if (!isBefore && PROOF.test(said) && !PROOF.test(title)) score -= 3;
    if (!isBefore && LIMITS.test(said)) score -= 2.5;
    if (ALSO.test(said)) score -= 1.6;
    if (RESTATES.test(said)) score -= isCause ? 0.8 : 2;
    if (overlap(said, title) > 0.75) score -= 3;
    // A sentence about what the title names is about the change; another may be about a detail of it.
    else if (!isBefore) score += [-0.5, 0.3, 0.7][shared(said, title)] ?? 0.9;
    score -= Math.max(0, codeShare(sentence.text) - 0.12) * 7;
    // A question, or a sentence whose end is a list or an example that the quote would leave out.
    if (/\?$/.test(said)) score -= 1.5; else if (/:$/.test(said)) score -= at < 2 ? 0.6 : 1.5;
    // One item of a long list is a detail of the change, not the reason for it.
    const isAnswer = answers.has(sentence.paragraph);
    if (sentence.isItem && items > 3 && !isAnswer) score -= isBefore ? 1 : 2.2;
    score += isAnswer || WHY_SECTION.test(sentence.section) ? 1.5 : HOW_SECTION.test(sentence.section) ? -1.5 : 0;
    // People say why at the beginning, and explain how further down.
    score += at < 2 ? 1.4 : at < 4 ? 0.8 : at < 7 || isAnswer ? 0 : at < 14 ? -0.9 : -2;
    const quote = quoteAround(text, sentences, at, isCause ? CAUSE : hasTrouble ? TROUBLE : LACK.test(said) ? LACK : isWish ? WISH : SPEED);
    if (quote === null) return [];
    // "If it isn't, …" says nothing without the sentence that names it.
    if (DANGLING.test(quote)) score -= 2.4; else if (isTornOff(quote, sentences, at)) score -= /^(?:otherwise|but|however|instead|neither|both)\b/i.test(quote) ? 3 : 1.6;
    if (/^[("'[]?(?:\(|@\w)/.test(quote)) score -= 1.5;
    score *= clear * told.weight;
    return score < 1.4 ? [] : [{ told, text: quote, said, score, isTrouble }];
  }).sort((a, b) => b.score - a.score);
}

const isCode = ({ path }: HistoryFile) => /^(?:source|test|docs|config|build)$/.test(classifyPath(path).category);

interface Measure { files: number; kinds: ReadonlySet<string>; added: number; removed: number; tests: number; isNew: boolean }

/** What a change did to the files that people write. */
function measure(files: readonly HistoryFile[]): Measure {
  const own = files.filter(isCode);
  const added = own.reduce((sum, file) => sum + file.additions, 0);
  return {
    files: own.length, kinds: new Set(own.map(({ path }) => classifyPath(path).category)), added, removed: own.reduce((sum, file) => sum + file.deletions, 0),
    tests: own.filter(({ path, additions }) => classifyPath(path).category === "test" && additions > 0).length,
    // Files that only gained lines are new ones, or as good as new.
    isNew: added > 60 && own.reduce((sum, file) => sum + (file.additions > 20 && file.deletions === 0 ? file.additions : 0), 0) > added * 0.6,
  };
}

/**
 * What a change was for: its label or its title says so, or the report it
 * answers does. The rest of its words do not count, because a new feature can
 * speak of failures in every line. Only a reason that is itself about speed or
 * about an attack is taken at its word.
 */
function kindOf(known: StoryReasonKind | null, quoted: readonly string[], issues: readonly HistoryDiscussion[], { added, removed, isNew }: Measure): StoryReasonKind {
  if (known !== null && known !== "need" && known !== "design") return known;
  if (quoted.some((text) => HARM.test(text))) return "security";
  if (quoted.some((text) => FASTER.test(text))) return "speed";
  if (known !== null) return known;
  for (const { kind, labels, title } of issues) { const reported = kind === "issue" ? kindFromLabels(labels) ?? kindOfTitle(title) : null; if (reported) return reported; }
  return isNew ? "need" : removed > 40 && removed > added * 2 ? "simplify" : "design";
}

/** What to call each kind of change. `@` is where the part of the code goes, as "in `parser`". */
const CALLED: Readonly<Record<StoryReasonKind, string>> = {
  bug: "A fix@", need: "Something new@", speed: "Work on speed@", security: "Work on security@", design: "A change@", simplify: "A clean-up@", upkeep: "Upkeep@", docs: "Work on the documents", undo: "An earlier change@, taken back",
};

/** What stands beside the quote: what the words leave out and a reader would have to look up, which is where it was done, how big it was, and how much of it is left. */
function besides(kind: StoryReasonKind, { files, added, removed, tests }: Measure, part: string | null | undefined, left: number | null | undefined): string {
  const what = CALLED[kind].replace("@", part && part !== "." ? ` in \`${part.replaceAll("`", "'")}\`` : "");
  if (!files) return `${what}.`;
  const isNew = added > 30 && added > removed * 4;
  const size = kind === "simplify" && removed > added ? `${counted(removed - added, "line")} fewer` : `${counted(isNew ? added : added + removed, "line")}${isNew ? "" : " changed"} in ${counted(files, "file")}`;
  const many = isNew && added > 60 && left != null && kind !== "undo";
  const today = many ? left > 0.75 ? ", most of them still there today" : left > 0.4 ? ", about half of them still there today" : left < 0.12 ? ", few of them still there today" : "" : "";
  return `${what}: ${size}${today || (tests && kind !== "upkeep" && kind !== "docs" && kind !== "undo" ? `, with ${tests === 1 ? "a test" : "tests"}` : "")}.`;
}

/** What stands beside the words of an issue: how long it had waited, and how much it was talked about. */
function reported({ openedAt, comments }: HistoryDiscussion, answered: string, kind: StoryReasonKind): string {
  const [from, to] = [Date.parse(openedAt), Date.parse(answered)];
  const verb = kind === "need" ? "Asked for" : "Reported";
  const when = Number.isNaN(from) || Number.isNaN(to) || to < from ? "" : to - from < 86_400_000 ? " the same day" : ` ${span(to - from)} earlier`;
  return `${verb}${when || " by someone"}${comments > 1 ? `, in an issue with ${counted(comments, "reply", "replies")}` : ""}.`;
}

/** The first words of a guess. */
const LOOKS: Readonly<Record<StoryReasonKind, string>> = {
  bug: "This looks like a fix", need: "This looks like something new", speed: "This looks like work on speed", security: "This looks like a security fix", design: "This looks like a change to how things are done",
  simplify: "This looks like tidying up", upkeep: "This looks like upkeep", docs: "This looks like work on the documents", undo: "It takes an earlier change back",
};

/** What the change itself suggests, as a modest sentence. Null when it suggests nothing. */
export function inferReason(kind: StoryReasonKind | null, changed: readonly HistoryFile[]): StoryReason | null {
  const { files, kinds, added, removed, tests } = measure(changed);
  const guess = kind ?? (files && kinds.size === 1 && kinds.has("docs") ? "docs" : files && kinds.size === 1 && kinds.has("test") ? "upkeep" : removed > 20 && removed > added * 2 ? "simplify" : null);
  if (guess === null) return null;
  const nobody = `${LOOKS.undo}, and nobody wrote down why.`;
  if (!files) return guess === "undo" ? { kind: guess, basis: "inferred", text: nobody, quotes: [] } : null;
  const size = `it changes ${counted(added + removed, "line")} in ${counted(files, "file")}`;
  const facts = guess === "docs" && kinds.size === 1 ? "it changes only documents" : guess === "simplify" && removed > added ? `it removes ${counted(removed, "line")} and adds ${inWords(added)}`
    : guess === "need" && added > removed * 3 ? `it adds ${counted(added, "line")} in ${counted(files, "file")}${tests ? `, ${tests === 1 ? "a test" : "tests"} among them` : ""}` : `${size}${tests && guess !== "upkeep" ? ` and adds to ${tests === 1 ? "a test" : "the tests"}` : ""}`;
  return { kind: guess, basis: "inferred", text: guess === "undo" ? nobody : `${LOOKS[guess]}: ${facts}.`, quotes: [] };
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
  const { commit, commits = [], pull = null, issues = [], sessions = [], notes = [], part = null, left = null } = change;
  const everyCommit = [commit, ...commits.filter(({ sha }) => sha !== commit.sha)];
  const message = readMessage(commit.message);
  const title = pull ? readMessage(pull.title).title || message.title : message.title;
  const known = (pull ? kindFromLabels(pull.labels) ?? kindOfTitle(title) : null) ?? message.kind;
  const size = measure(everyCommit.flatMap(({ files = [] }) => files));
  const quoteds = new Set<string>();
  const hear = (source: () => string, kind: Told["kind"], isBefore: boolean, raw: string, weight: number): Told => { const text = readable(raw); return { source, kind, isBefore, text, sentences: sentencesOf(text), weight }; };

  const own = new Set(everyCommit.map(({ sha }) => sha));
  const makers: Told[] = [
    ...sessions.filter((session) => own.has(session.commit)).slice(0, 4).map((session) => hear(() => sources.session(session), "session", true, session.prompts.slice(0, 6).join("\n\n"), 1.15)),
    ...(pull?.body ? [hear(() => sources.discussion(pull), "pull", false, pull.body, 1.1)] : []),
    ...everyCommit.slice(0, 40).flatMap((one, at) => { const body = wordsOf(one); return body ? [hear(() => sources.commit(one), "commit", false, body, at === 0 ? 1 : everyCommit.length < 5 ? 0.9 : 0.75)] : []; }),
    ...notes.slice(0, 6).map(({ text, source, weight = 0.9 }) => hear(source, "document", false, text, weight)),
  ];
  const askers: Told[] = issues.slice(0, 4).map((issue) => hear(() => sources.discussion(issue), "issue", true, issue.body, 1));
  const said = makers.map((told) => weigh(told, title));
  const asked = askers.map((told) => weigh(told, title));
  const quote = (found: Pick<Found, "told" | "text">): StoryQuote => { const source = found.told.source(); quoteds.add(source); return { text: found.text, source }; };

  /* The problem: whoever had it tells it best, and after them whoever mended it. */
  let problem: StoryQuote | null = null;
  let raised: HistoryDiscussion | null = null;
  const complaint = asked.map((list, at) => ({ found: list[0], issue: issues[at]! })).sort((a, b) => (b.found?.score ?? 0) - (a.found?.score ?? 0))[0];
  if (complaint?.found) { problem = quote(complaint.found); raised = complaint.issue; }
  else {
    raised = issues.find(({ title: line }) => titleQuote(line)) ?? null;
    if (raised) { const source = sources.discussion(raised); quoteds.add(source); problem = { text: titleQuote(raised.title)!, source }; }
  }
  const symptom = said.flat().filter(({ told, isTrouble, score }) => told.kind !== "document" && isTrouble && score >= 2).sort((a, b) => b.score - a.score)[0];

  /* The reasons: the most telling sentence, and one more when it adds something. */
  const reasons: StoryReason[] = [];
  const ranked = said.flatMap((list) => list.slice(0, 3)).sort((a, b) => b.score - a.score);
  const given: Found[] = [];
  for (const found of ranked) {
    if (given.length >= 2 || found.score < (given.length ? Math.max(3, given[0]!.score * 0.72) : 2.2)) break;
    // A second quote has to stand by itself.
    if (given[0] && /:$/.test(found.said)) continue;
    if ([problem, ...given].some((earlier) => isSameQuote(earlier, found)) || (given[0] && overlap(found.text, given[0].text) > 0.6)) continue;
    given.push(found);
  }
  const kind = kindOf(known, given.map(({ text }) => text), issues, size);
  if (!problem && symptom && given.length) {
    // Of two sentences, the one that tells what went wrong is the problem, and the other says what was done about it.
    const told = given.findIndex((found) => isSameQuote(found, symptom));
    if (told < 0 || given.length > 1) { problem = quote(symptom); if (told >= 0) given.splice(told, 1); }
  }
  if (given.length) reasons.push({ kind, basis: "stated", text: besides(kind, size, part, left), quotes: given.map(quote) });

  // A title can hold the whole reason: "Handle errors on sockets so a leaving client cannot crash the server".
  if (!reasons.length) {
    const lines: Array<readonly [string, () => string]> = [...(pull ? [[pull.title, () => sources.discussion(pull)] as const] : []), [commit.message, () => sources.commit(commit)]];
    for (const [line, source] of lines) {
      const text = titleQuote(line);
      if (!text || !BECAUSE.test(text) || message.isRoutine || isSameQuote(problem, { text })) continue;
      const id = source();
      quoteds.add(id);
      const told = kindOf(known, [text], issues, size);
      reasons.push({ kind: told, basis: "stated", text: besides(told, size, part, left), quotes: [{ text, source: id }] });
      break;
    }
  }
  // What the makers said comes first; without it, the problem they answered is the reason.
  if (!reasons.length && problem && raised) { const told = kindOf(known, [problem.text], issues, size); reasons.push({ kind: told, basis: "linked", text: reported(raised, commit.date, told), quotes: [problem] }); }
  if (!reasons.length) { const guess = inferReason(known, everyCommit.flatMap(({ files = [] }) => files)); if (guess) reasons.push(guess); }

  const turnedDown: StoryQuote[] = [];
  const talk = [...makers, ...askers, ...[pull, ...issues].flatMap((discussion) => (discussion?.replies ?? []).slice(0, 30).map(({ body }) => hear(() => sources.discussion(discussion!), discussion!.kind, true, body, 0.9)))];
  for (const told of talk) told.sentences.forEach((sentence, at) => {
    if (turnedDown.length >= 3 || !(wasWeighed(spoken(sentence.text)) || OPTIONS_SECTION.test(sentence.section)) || readability(sentence.text) < 0.7 || ASIDE.test(sentence.text) || TEMPLATE.test(sentence.text)) return;
    const text = quoteAround(told.text, told.sentences, at, WEIGHED_CUE);
    if (text === null || turnedDown.some((earlier) => isSameQuote(earlier, { text })) || reasons.some(({ quotes }) => quotes.some((one) => isSameQuote(one, { text }))) || isSameQuote(problem, { text })) return;
    turnedDown.push(quote({ told, text }));
  });
  return { problem, reasons, turnedDown, sources: sources.pick(quoteds) };
}

/** The strength of what is known about a change: 2 when its makers said why, 1 when it answers somebody, 0 for a guess. */
export function strengthOf(basis: StoryBasis | undefined): number {
  return basis === "stated" ? 2 : basis === "linked" ? 1 : 0;
}
