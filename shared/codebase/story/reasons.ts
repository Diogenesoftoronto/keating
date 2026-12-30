/**
 * Why a change was made, from what people wrote about it. The sentence that
 * carries the reason is picked and quoted as it stands. Only when nobody said
 * anything does the change itself speak, and then it is marked as a guess. A
 * wrong reason is worse than none, so a sentence that could mean something else
 * is left where it is.
 */
import { classifyPath } from "../classify.js";
import type { HistoryCommit, HistoryDiscussion, HistoryFile, HistorySession, StoryBasis, StoryQuote, StoryReason, StoryReasonKind, StorySource } from "../story-types.js";
import { ALSO, ASIDE, BECAUSE, BESIDE, CAUSE, codeShare, DANGLING, DETAIL, FASTER, HARM, HOW, HOW_SECTION, IS_NEW, LACK, LEADS_ON, LIMITS, NO_TROUBLE, OPTIONS_SECTION, PROOF, RESTATES, SPEED, spoken, tellsBefore, TEMPLATE, TROUBLE, TURNS, wasWeighed, WEIGHED_CUE, WHY_SECTION, WISH } from "./cues.js";
import { kindFromLabels, kindOfTitle, readMessage } from "./messages.js";
import { createSources, isSameQuote, type Sources } from "./sources.js";
import { fitQuote, holdsPrivate, isTornOff, quoteAround, readability, readable, sentencesOf, type Sentence } from "./text.js";
import { likeness, overlap, shared } from "./topics.js";
import { counted, inWords, span } from "./words.js";

/** One change, with whatever was read about it. */
export interface Behind {
  /** The commit, or the merge of a pull request. Null when only the page of the pull request was read. */
  commit: HistoryCommit | null;
  /** What kind of change it was, when more is known about that than its title, its labels and its issues say. */
  kind?: StoryReasonKind | null;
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
  /** Whoever wrote it had a part in the change. */
  isByMaker: boolean;
  /** Whether it tells of the whole change, of the step that did most of the work, of one of only two, or of one among several, which may have been taken for a reason of its own. */
  step: "whole" | "main" | "half" | "part";
  /** Where its first line ends, when that is the title of a commit. */
  titleEnd: number;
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

/** Announces reasons: "Why?", "I did this for a couple of reasons:". */
const LEAD = /^(?:but |so )?why\b.{0,80}\?$|\b(?:reasons?|factors|motivations?)\b[^.]{0,40}:$/i;

/** The paragraphs that answer a question or a promise just before them, and how directly: 2 for the points of a list that was announced. */
function answersIn(sentences: readonly Sentence[]): ReadonlyMap<number, number> {
  const found = new Map<number, number>();
  sentences.forEach(({ text, paragraph, isItem }, at) => {
    if (!LEAD.test(text)) return;
    for (const next of sentences.slice(at + 1, at + 40)) if (next.isItem && !isItem) found.set(next.paragraph, 2); else if (next.paragraph === paragraph || next.paragraph === paragraph + 1) found.set(next.paragraph, 1); else break;
  });
  return found;
}

/** The sentences of a text that may carry the reason, the most telling first. */
function weigh(told: Told, title: string): Found[] {
  const { text, sentences, isBefore, step, titleEnd } = told;
  const items = new Set(sentences.filter(({ isItem }) => isItem).map(({ paragraph }) => paragraph)).size;
  const answers = answersIn(sentences);
  return sentences.slice(0, 80).flatMap((sentence, at): Found[] => {
    const said = spoken(sentence.text);
    const clear = readability(sentence.text);
    // Counted from behind the title.
    const place = titleEnd ? at - 1 : at;
    const following = sentences[at + 1]?.paragraph === sentence.paragraph ? spoken(sentences[at + 1]!.text) : "";
    // "We need something like it. However, this was all wrong": the first of them speaks for the other side.
    const isGranted = !isBefore && TURNS.test(following);
    if (isGranted && tellsBefore(following) === "trouble") return [];
    // The title of a commit says what was done. It is heard only when it gives the reason too.
    if (!clear || TEMPLATE.test(said) || (sentence.end <= titleEnd && !BECAUSE.test(said))) return [];
    const previous = sentences[at - 1]?.paragraph === sentence.paragraph ? sentences[at - 1] : undefined;
    // "So we solved this by …" gives the reason near the beginning, where the trouble has just been told, and further down it goes on with what was done.
    const [isCause, isWish, isFaster] = [CAUSE.test(said) || (place < 4 && previous !== undefined && /^(?:so|thus)\b/i.test(said)), WISH.test(said), FASTER.test(said)];
    const hasTrouble = TROUBLE.test(said) && !NO_TROUBLE.test(said);
    // "Currently only …" in the message of a new feature tells what it cannot do yet.
    const before = isBefore ? null : tellsBefore(said, place < 3 && !(/^(?:add|support|introduc|implement|new)/i.test(title) && /\bonly\b/i.test(said)));
    // "Before, we usually got it right. But with a path in front, …": the second sentence has the trouble, and is quoted with the first.
    const isTurn = !isBefore && previous !== undefined && ((/^(?:but|however|unfortunately|sadly|this|that|which)\b/i.test(said) && (hasTrouble || LACK.test(said)) && tellsBefore(spoken(previous.text), place < 4) !== null) || (TURNS.test(said) && tellsBefore(said, true) === "trouble"));
    const isTrouble = isBefore ? hasTrouble : before === "trouble" || isTurn;
    const isLack = isBefore && LACK.test(said);
    if (!isCause && !isTrouble && before === null && !isLack && !isWish && !isFaster) return [];
    const isGiven = BECAUSE.test(said);
    let score = (isGiven ? 2.8 : isCause ? 2 : 0) + (isTrouble ? isBefore ? 2 : 2.4 : before ? 1.2 : isLack ? 1 : 0) + (isWish ? 1.3 : 0) + (isFaster ? 1 : SPEED.test(said) ? 0.4 : 0);
    if (ASIDE.test(said)) score -= 4;
    if (!isBefore && PROOF.test(said) && !PROOF.test(title)) score -= 3;
    // "Probably not the best result" is a verdict on how it was, and no limit of the new.
    if (!isBefore && LIMITS.test(said) && before === null) score -= 3.5;
    if (ALSO.test(said)) score -= 1.6;
    if (DETAIL.test(said)) score -= /^in order/i.test(said) ? 3.5 : 1.4;
    if (!isBefore && (HOW.test(said) || (previous && HOW.test(spoken(previous.text))))) score -= 4;
    // "Note that … . This means they cannot be moved": the second belongs to the note.
    if (!isBefore && previous && /^(?:note|nb|btw|by the way)\b/i.test(previous.text) && /^(?:this|that|so|it)\b/i.test(said)) score -= 2;
    if (RESTATES.test(said.replace(/^(?:[\w./-]+ ){0,2}[\w./-]+: (?=\S)/, "")) && !isTrouble) score -= isGiven ? 0.6 : isCause ? 1.2 : 2;
    if (isGranted && !isTrouble) score -= 1.8;
    const about = shared(said, title);
    if (overlap(said, title) > 0.75) score -= 3;
    // A sentence about what the title names is about the change; another may be about a detail of it.
    else if (!isBefore) score += about || isTrouble ? [-0.6, 0.3, 0.7][about] ?? 0.9 : place < 3 ? -0.6 : -1.6;
    // "The web now reads turns through it, which needs …": what the new one does is no wish of anybody's.
    if (!isBefore && !isCause && !isTrouble && isWish && IS_NEW.test(said)) score -= 1.5;
    score -= Math.max(0, codeShare(sentence.text) - 0.12) * 7;
    // A question, or a sentence whose end is a list or an example that the quote would leave out.
    if (LEADS_ON.test(said)) { if (said.length < 90) return []; score -= 2; } else if (/\?$/.test(said)) score -= 1.5; else if (/:$/.test(said)) score -= place < 2 ? 0.6 : 1.5;
    // One item of a long list is a detail of the change, not the reason for it.
    const answer = answers.get(sentence.paragraph) ?? 0;
    if (sentence.isItem && !answer && (items > 3 || (!isBefore && !about))) score -= isBefore ? 1 : 2.2;
    score += answer ? answer + 0.3 : WHY_SECTION.test(sentence.section) ? 1.5 : HOW_SECTION.test(sentence.section) ? -1.5 : 0;
    // People say why at the beginning, and explain how further down.
    score += place < 2 ? 1.6 : place < 4 ? 0.8 : answer ? 0 : place < 7 ? -0.2 : place < 14 ? -1.2 : -2.2;
    const quote = quoteAround(text, sentences, at, isCause ? CAUSE : hasTrouble ? TROUBLE : LACK.test(said) ? LACK : isWish ? WISH : SPEED);
    if (quote === null) return [];
    // "If it isn't, …" says nothing without the sentence that names it.
    const isTorn = isTornOff(quote, sentences, at);
    if (step !== "whole" && (isTorn || (step === "part" && about < 2))) return [];
    const plain = quote.replace(/\s+/g, " ");
    // "But I didn't remove every one, as it is sometimes needed" explains an exception and not the change.
    if (!isBefore && BESIDE.test(plain)) return [];
    if (DANGLING.test(plain)) score -= 2.4; else if (isTorn) score -= /^(?:otherwise|but|however|instead|neither|both|this is because|(?:i|we) \w+ (?:this|that|it))\b/i.test(plain) ? 3 : 1.6;
    if (/\b(?:avoid|prevent|fix|solve|address|because of|due to) (?:this|that|it)[.!]?$/i.test(plain) && quote.length < sentence.text.length + 20) score -= 1.6;
    if (/^[("'[]?(?:\(|@\w)/.test(plain)) score -= 1.5;
    score *= clear * told.weight;
    return score < (step === "part" || step === "half" ? about > 2 ? 2.6 : 3.2 : 1.4) ? [] : [{ told, text: quote, said, score, isTrouble }];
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
  if (!files) return `${what}${kind === "undo" ? "" : ", in the words of its makers"}.`;
  const isNew = added > 30 && added > removed * 4;
  const size = kind === "simplify" && removed > added * 1.3 ? `${counted(removed - added, "line")} fewer` : `${counted(isNew ? added : added + removed, "line")}${isNew ? "" : " changed"} in ${counted(files, "file")}`;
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
  const { files, kinds, added, removed, tests, isNew } = measure(changed);
  const guess = kind ?? (files && kinds.size === 1 && kinds.has("docs") ? "docs" : files && kinds.size === 1 && kinds.has("test") ? "upkeep" : removed > 20 && removed > added * 2 ? "simplify" : isNew ? "need" : null);
  if (guess === null) return null;
  const nobody = `${LOOKS.undo}. Keating found no reason for that in what was written.`;
  if (!files) return guess === "undo" ? { kind: guess, basis: "inferred", text: nobody, quotes: [] } : null;
  // A line that was edited is one added and one removed, and is not called two.
  const parts = [added > 0 && `adds ${counted(added, "line")}`, removed > 0 && (added > 0 ? `removes ${inWords(removed)}` : `removes ${counted(removed, "line")}`)].filter((part) => part !== false);
  const size = `it ${parts.join(" and ") || "changes no line"} in ${counted(files, "file")}`;
  const among = `, ${tests === 1 ? "a test" : "tests"} among them`;
  const facts = guess === "docs" && kinds.size === 1 ? "it changes only documents" : guess === "simplify" && removed > added ? `it removes ${counted(removed, "line")} and adds ${inWords(added)}`
    : guess === "need" && added > removed * 3 ? `it adds ${counted(added, "line")} in ${counted(files, "file")}${tests ? among : ""}` : `${size}${tests && guess !== "upkeep" ? among : ""}`;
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
  const everyCommit = [...(commit ? [commit] : []), ...commits.filter(({ sha }) => sha !== commit?.sha)];
  const message = readMessage(commit?.message ?? pull?.title ?? "");
  const title = pull ? readMessage(pull.title).title || message.title : message.title;
  const known = (pull ? kindFromLabels(pull.labels) ?? kindOfTitle(title) : null) ?? message.kind ?? change.kind ?? null;
  const linesOf = ({ files = [] }: HistoryCommit) => files.filter(isCode).reduce((sum, { additions, deletions }) => sum + additions + deletions, 0);
  const lines = everyCommit.reduce((sum, one) => sum + linesOf(one), 0) || 1;
  const size = measure(everyCommit.flatMap(({ files = [] }) => files));
  const quoteds = new Set<string>();
  const hear = (source: () => string, kind: Told["kind"], raw: string, weight: number, more: Partial<Pick<Told, "isBefore" | "isByMaker" | "step" | "titleEnd">> = {}): Told => {
    const text = readable(raw);
    return { source, kind, text, weight, sentences: sentencesOf(text, kind === "document"), isBefore: false, isByMaker: true, step: "whole", titleEnd: 0, ...more };
  };

  const own = new Set(everyCommit.map(({ sha }) => sha));
  const accounts = new Set([pull?.author, ...everyCommit.map(({ handle }) => handle)].flatMap((account) => account ? [account.toLowerCase()] : []));
  const isMaker = (account: string | null) => account !== null && accounts.has(account.toLowerCase());
  const makers: Told[] = [
    ...sessions.filter((session) => own.has(session.commit)).slice(0, 4).map((session) => hear(() => sources.session(session), "session", session.prompts.slice(0, 6).join("\n\n"), 1.15, { isBefore: true })),
    ...(pull?.body ? [hear(() => sources.discussion(pull), "pull", pull.body, 1.1)] : []),
    ...everyCommit.slice(0, 60).flatMap((one, at) => {
      const words = wordsOf(one);
      if (!words) return [];
      const titleEnd = words === one.message ? Math.max(0, words.indexOf("\n")) : 0;
      if (at === 0 || (everyCommit.length === 2 && commits.length === 1)) return [hear(() => sources.commit(one), "commit", words, 1, { titleEnd })];
      const step = readMessage(one.message);
      // One about its tests or its documents, or one that takes back another, never speaks for the whole.
      if (step.isRoutine || step.reverts || ((step.kind === "upkeep" || step.kind === "docs" || PROOF.test(step.title)) && known !== step.kind)) return [];
      // The commit named like the change, and the one that did most of it, do.
      const like = likeness(step.title, title);
      const isMain = like >= 0.5 || linesOf(one) > lines / 2;
      return isMain || everyCommit.length < 30 ? [hear(() => sources.commit(one), "commit", words, isMain ? 0.75 + like * 0.25 : 0.7, { titleEnd, step: isMain ? "main" : everyCommit.length < 4 ? "half" : "part" })] : [];
    }),
    ...notes.slice(0, 6).map(({ text, source, weight = 0.9 }) => hear(source, "document", text, weight)),
  ];
  const askers: Told[] = issues.slice(0, 4).map((issue) => hear(() => sources.discussion(issue), "issue", issue.body, 1, { isBefore: true, isByMaker: isMaker(issue.author) }));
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

  /* The reasons: the most telling sentence, and one more when it adds something. */
  const reasons: StoryReason[] = [];
  const isNews = (found: Found, given: readonly Pick<Found, "text">[]) => ![problem, ...given].some((earlier) => isSameQuote(earlier, found)) && ![problem, ...given].some((earlier) => earlier && overlap(found.text, earlier.text) > 0.6);
  const ranked = said.flatMap((list) => list.slice(0, 4)).filter(({ score }) => score >= 2.2).sort((a, b) => b.score - a.score);
  // Of two sentences, the one that tells what went wrong is the problem, and the other says what was done about it.
  const symptom = problem ? undefined : ranked.find(({ told, isTrouble }) => told.kind !== "document" && isTrouble);
  const answer = symptom && ranked.find((found) => found !== symptom && !found.isTrouble && found.score >= symptom.score * 0.5 && isNews(found, [symptom]));
  if (symptom && answer) problem = quote(symptom);
  const given: Found[] = [];
  for (const found of ranked) {
    if (given.length >= 2) break;
    // Two people who each say why are both heard; a second sentence of the same text has to be as good as the first.
    const isOther = given[0] !== undefined && found.told !== given[0].told;
    if (given[0] && (found.score < (isOther ? Math.max(2.6, given[0].score * 0.5) : Math.max(3, given[0].score * 0.72)) || found.told.step !== "whole" || /:$/.test(found.said))) continue;
    if (isNews(found, given)) given.push(found);
  }
  const kind = kindOf(known, given.map(({ text }) => text), issues, size);
  if (given.length) reasons.push({ kind, basis: "stated", text: besides(kind, size, part, left), quotes: given.map(quote) });

  // A title can hold the whole reason: "Handle errors on sockets so a leaving client cannot crash the server".
  if (!reasons.length) {
    const lines: Array<readonly [string, () => string]> = [...(pull ? [[pull.title, () => sources.discussion(pull)] as const] : []), ...(commit ? [[commit.message, () => sources.commit(commit)] as const] : [])];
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
  if (!reasons.length && problem && raised) { const told = kindOf(known, [problem.text], issues, size); reasons.push({ kind: told, basis: "linked", text: reported(raised, commit?.date ?? pull?.closedAt ?? "", told), quotes: [problem] }); }
  if (!reasons.length) { const guess = inferReason(known, everyCommit.flatMap(({ files = [] }) => files)); if (guess) reasons.push(guess); }

  const turnedDown: StoryQuote[] = [];
  const talk = [...makers, ...askers, ...[pull, ...issues].flatMap((discussion) => (discussion?.replies ?? []).slice(0, 30).map(({ author, body }) => hear(() => sources.discussion(discussion!), discussion!.kind, body, 0.9, { isBefore: true, isByMaker: isMaker(author) })))];
  for (const told of talk) told.sentences.forEach((sentence, at) => {
    if (turnedDown.length >= 3 || !(wasWeighed(spoken(sentence.text), told.isByMaker) || OPTIONS_SECTION.test(sentence.section)) || readability(sentence.text) < 0.7 || ASIDE.test(sentence.text) || TEMPLATE.test(sentence.text)) return;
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
