/**
 * Questions about the reasons behind a repository. The right answer is always
 * something people wrote about that very change, and every wrong one is what
 * they wrote about another change of the same repository: a real problem, a real
 * reason. So neither the tone nor the length of an answer gives it away. Words
 * would, because people name a thing when they say why they changed it, so every
 * answer leaves out the words it shares with the title of its own change, the
 * wrong ones too. What was only guessed is never asked.
 */
import { compareText, seededRandom, shortHash, shuffled } from "../hash.js";
import { sentenceList } from "../modules.js";
import { stepStart } from "../story-time.js";
import type { CodebaseStory, StoryMoment, StoryQuote, StorySource } from "../story-types.js";
import type { Citation, CodebaseIndex, CodebaseQuestion, CodebaseQuestionPayload, QuestionDifficulty, QuestionQuote } from "../types.js";
import { BECAUSE, codeShare, FASTER, LACK, NO_TROUBLE, spoken, tellsBefore, TROUBLE } from "./cues.js";
import { readability, sentencesOf } from "./text.js";
import { isTop } from "./places.js";
import { likeness, topics } from "./topics.js";
import { DAY, monthOf, tick, upper } from "./words.js";

export interface BuildStoryQuestionsOptions {
  /** Decides which wrong answers are offered, and their order. */
  seed?: string;
  /** Most questions to return, the best first. */
  count?: number;
}

/* ── What people said ────────────────────────────────────────────────────── */

/** Longest answer to choose from: four of them have to fit on a phone. */
const LONGEST = 230;

/** Words that can stand among the answers, and the quote they are from. */
interface Said { text: string; quote: StoryQuote }

/** Stands for words that are left out. */
const GAP = "[…]";

/** A change or a run of changes, and what was said about it. */
interface Subject {
  id: string;
  title: string;
  /** Milliseconds. */
  time: number;
  modules: readonly string[];
  /** An earlier change was taken back. */
  isUndo: boolean;
  /** The project wrote a decision down. */
  isDecision: boolean;
  /** That is all a document is about, so what it begins with is what there was to solve. */
  isRecord: boolean;
  /** What was wrong before it; for a decision, what its record says there was to solve. */
  trouble: Said | null;
  /** What it was for. */
  aim: Said | null;
  /** Other ways that were weighed. */
  instead: readonly Said[];
  /** The way that was taken, when a decision record names it. */
  chosen: Said | null;
  /** Everything it was read from. */
  sources: ReadonlySet<string>;
  /** One sentence about it that is no quote. */
  about: string;
  /** Files it changed are still here. */
  isHere: boolean;
}

/** These go on from a sentence that is not shown. */
const GOES_ON = /^(?:however|instead|but|so|also|then|otherwise|additionally|furthermore|moreover|therefore|thus|hence|and|or|nor|yet|which|as a result|for example|e\.g\.|namely|in particular|specifically|the (?:latter|former|other)|both|neither|another|as mentioned|in part|partly|again|likewise|similarly|besides|finally|lastly|firstly|note|(?:it|they|those|that) (?:never|was|were|did|had|has|also|still))\b/i;
/** Links and pictures have no place in an answer. */
const NOT_WORDS = /\]\(|:\/\/|<[a-z/!]|&\w+;/i;
/** "This fixes a bug on Windows where …": what was wrong begins behind it. */
const LEAD = /^[^.!?]{0,90}?\b(?:bugs?|issues?|problems?|errors?|cases?|regressions?|cause of (?:this|the) (?:bug|issue|problem))\b[^.!?,;:]{0,50}? (?:where|in which|(?:is|was|being) that|that)\s+(?=\S+ \S+ \S+)/i;
/** A sentence that says what something is good for, and not only how it is used. */
const GOOD_FOR = /\b(?:allow(?:s|ed|ing)?|lets|enabl(?:es|ing)|help(?:s|ful)?|mak(?:es?|ing) (?:\S+ ){1,8}?(?:possible|easy|easier|simpler|clear(?:er)?|faster|safer|sense)|(?:easier|simpler|cleaner|safer|faster|clearer|smaller|less|fewer|better|more (?:robust|flexible|readable|reliable|obvious|secure))|(?:we|i|you|users?|people|which) (?:do |really |also |still )*(?:needs?|wants?|needed|wanted)|too (?:large|slow|hard|big|many|much|complex|long)|burden|annoying|motivation|desired?|benefits?)\b/i;
/** How a thing is used, what was done, or how hard that was. */
const NOT_A_REASON = /^(?:you can|one (?:was|is)|it (?:sets|is now possible)|we (?:now )?(?:remove|add|move)\b)|\btrick(?:y|ier)\b/i;
/** "Chosen option: "…", because …": the reason follows. */
const CHOSEN = /^Chosen option:\s*["“]([^"”]{4,200})["”]/i;
const CHOSEN_BECAUSE = /^Chosen option:\s*["“][^"”]{4,200}["”],?\s*(?:because|since|as)\s+/i;

/** One line that can stand on its own, or null. */
function standing(text: string): string | null {
  const plain = text.replace(/^\s*(?:[-*+•]|\d{1,3}[.)]|[a-z]\))\s+/, "").replace(/\s+/g, " ").trim();
  if (plain.length < 24 || plain.length > LONGEST || plain.split("`").length % 2 === 0 || GOES_ON.test(plain) || NOT_WORDS.test(plain) || readability(plain) < 0.8 || codeShare(plain) > 0.34) return null;
  return plain;
}

/** The words of a quote that `fits` finds telling, in one line that can stand on its own. All of the quote, when it is short enough. */
function wordsOf(quote: StoryQuote, fits: (sentence: string) => boolean): Said[] {
  const flat = quote.text.replace(/\s+/g, " ").trim();
  const sentences = sentencesOf(flat).map(({ text }) => text);
  const parts = [...(flat.length <= LONGEST && sentences.some(fits) ? [flat] : []), ...sentences.filter(fits)];
  return [...new Set(parts)].flatMap((part) => { const text = standing(part); return text ? [{ text, quote }] : []; });
}

/** No trouble, "this has proven to not be much of an issue", or only the announcement of some: "it had two defects that this fixes". */
const HARDLY = /\bnot (?:\w+ ){0,4}(?:issues?|problems?|bugs?)\b|\b(?:two|three|four|five|several|some|a few|many|the following) (?:\w+ )?(?:defects|issues|problems|bugs)\b/i;

/** Says what has to be there or be found out. In a decision record that is the problem, though nothing was broken. */
const TO_SOLVE = /\b(?:needs?|needed|must|should|has to|have to|had to|requires?|required|wants?|wanted|how (?:do|does|can|should|will)|currently|at the moment|today|no longer|only)\b/i;

type Fits = (sentence: string) => boolean;
const isTrouble = (kind: StorySource["kind"] | undefined): Fits => (sentence) => {
  const said = spoken(sentence);
  return !NO_TROUBLE.test(said) && !HARDLY.test(said) && (kind === "issue" || kind === "session" ? TROUBLE.test(said) || LACK.test(said) : tellsBefore(said) === "trouble");
};
const isAim: Fits = (sentence) => {
  const said = spoken(sentence);
  return !NOT_A_REASON.test(said) && (BECAUSE.test(said) || GOOD_FOR.test(said) || FASTER.test(said));
};

/** The rest of a sentence, marked as such. */
const without = (lead: RegExp, { text, quote }: Said): Said | null => {
  const [cut] = lead.exec(text) ?? [];
  return cut && text.length - cut.length > 30 ? { text: `…${text.slice(cut.length)}`, quote } : null;
};
/** What was wrong, without the words that lead up to it, as long as the rest still says so. */
function bare(said: Said): Said {
  const rest = without(LEAD, said);
  return rest && (TROUBLE.test(rest.text) || LACK.test(rest.text) || tellsBefore(rest.text) === "trouble") ? rest : said;
}

function subjectsOf(story: CodebaseStory, { veil }: Echoes): Subject[] {
  const sources = new Map(story.sources.map((source) => [source.id, source]));
  /** Of several ways to say it, the one that needs the fewest gaps. */
  const least = (named: string, all: readonly Said[]) => all.flatMap(({ text, quote }, at) => { const veiled = veil(text, named); return veiled ? [{ one: { text: veiled.text, quote }, score: veiled.gaps + at * 0.4 }] : []; }).sort((a, b) => a.score - b.score)[0]?.one ?? null;
  const describe = ({ id, title, problem, reasons, turnedDown, ...rest }: Pick<StoryMoment, "id" | "title" | "modules" | "problem" | "reasons" | "turnedDown" | "sources"> & { date: string; isHere: boolean; isUndo: boolean; isDecision: boolean; isRecord: boolean }): Subject => {
    const quotes = reasons.filter(({ basis }) => basis !== "inferred").flatMap((reason) => reason.quotes);
    const wrong = [...(problem ? [problem] : []), ...quotes].flatMap((quote) => wordsOf(quote, isTrouble(sources.get(quote.source)?.kind)).map(bare));
    const troubles = rest.isRecord && problem ? [...wrong.filter(({ quote }) => quote === problem), ...wordsOf(problem, (sentence) => TO_SOLVE.test(spoken(sentence)))] : wrong;
    const aims = quotes.flatMap((quote) => wordsOf(quote, isAim).flatMap((one) => CHOSEN.test(one.text) ? without(CHOSEN_BECAUSE, one) ?? [] : one));
    const named = `${title} ${rest.modules[0] ?? ""}`;
    const chosen = quotes.flatMap((quote) => { const [, option] = CHOSEN.exec(quote.text) ?? []; return option ? [{ text: option.replace(/\s+/g, " "), quote }] : []; });
    return {
      id, title, time: Date.parse(rest.date), modules: rest.modules, isUndo: rest.isUndo, isDecision: rest.isDecision, isRecord: rest.isRecord, isHere: rest.isHere, trouble: least(named, troubles), aim: least(named, aims), chosen: chosen[0] ?? null,
      instead: turnedDown.flatMap((quote) => { const text = quote.text.replace(/\s+/g, " ").trim(); return text.length <= LONGEST && text.length > 8 && !NOT_WORDS.test(text) ? [{ text, quote }] : []; }),
      sources: new Set([...rest.sources, ...quotes.map(({ source }) => source), ...(problem ? [problem.source] : [])]), about: reasons[0]?.text ?? "",
    };
  };
  return [
    ...story.moments.filter(({ kind }) => kind !== "release" && kind !== "beginning").map((moment) => describe({ ...moment, isHere: moment.paths.length > 0, isUndo: moment.kind === "undo", isDecision: moment.kind === "decision", isRecord: moment.id.startsWith("record-") })),
    // A run of changes has a title of its own, so only what was said of the change it is named after may be asked about.
    ...story.threads.map(({ reasons, to, changes, ...thread }) => describe({
      ...thread, date: to, problem: null, turnedDown: [], sources: changes, isHere: true, isUndo: false, isDecision: false, isRecord: false,
      reasons: reasons.map((reason) => ({ ...reason, quotes: reason.quotes.filter(({ source }) => likeness(sources.get(source)?.title ?? "", thread.title) >= 0.6) })),
    })),
  ];
}

/* ── Words that would give it away ───────────────────────────────────────── */

const apart = (text: string) => text.replace(/[_\-./]+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2");
/** "config" and "configure", "register" and "registration". */
const isSameRoot = (one: string, other: string) => one === other || (Math.min(one.length, other.length) >= 5 && (one.startsWith(other) || other.startsWith(one)));

/** What the texts of a story share. */
interface Echoes {
  /** How much of what one text says is in another as well: a rare word counts for more than one that everything here is about. */
  sum(one: string, other: string): number;
  /** A text without the telling words it shares with what is named beside it. Null when too little would be left. */
  veil(text: string, named: string): { text: string; gaps: number } | null;
}

/** A word that every fourth text has gives nothing away. */
const FAINT = Math.log(4);
const MOST_GAPS = 3;
/** A piece of code, or a word with the names it is joined to. */
const PIECE = /(`+)[^`]*\1|[\p{L}\p{N}_$@]+(?:[-./'’:]+[\p{L}\p{N}_$@]+)*(?:\(\))?/gu;

function echoes(story: CodebaseStory): Echoes {
  const known = new Map<string, readonly string[]>();
  const topicsOf = (text: string) => { let found = known.get(text); if (!found) known.set(text, found = [...topics(apart(text))]); return found; };
  const texts = [...story.moments, ...story.threads].flatMap(({ title, reasons }) => [title, ...reasons.flatMap(({ quotes }) => quotes.map(({ text }) => text))]);
  const seen = new Map<string, number>();
  for (const text of texts) for (const word of topicsOf(text)) seen.set(word, (seen.get(word) ?? 0) + 1);
  const weight = (word: string) => Math.log((texts.length + 1) / (seen.get(word) ?? 1));
  const isIn = (word: string, other: string) => topicsOf(other).some((one) => isSameRoot(one, word));
  return {
    sum: (one, other) => topicsOf(one).reduce((sum, word) => sum + (isIn(word, other) ? weight(word) : 0), 0),
    veil(text, named) {
      let hidden = 0;
      const all = text.match(PIECE)?.length ?? 0;
      const veiled = text.replace(PIECE, (piece) => { if (!topicsOf(piece).some((word) => weight(word) > FAINT && isIn(word, named))) return piece; hidden += 1; return GAP; })
        .replace(/\[…\](?:[\s/&-]*(?:and |or |of |the )?\[…\])+/g, GAP);
      const gaps = veiled.split(GAP).length - 1;
      return gaps > MOST_GAPS || hidden > all * 0.3 || all - hidden < 5 ? null : { text: veiled, gaps };
    },
  };
}

/* ── Asking ──────────────────────────────────────────────────────────────── */

type Form = "problem" | "loss" | "aim" | "change" | "choice" | "other-way" | "order" | "moving" | "settled";

/** A question before it is given an id. */
interface Draft {
  form: Form;
  /** What it asks about, by id; with the form it makes the question what it is. */
  about: string;
  /** Changes and sources about which nothing else is asked once this is. */
  spends: readonly string[];
  module: string;
  value: number;
  difficulty: QuestionDifficulty;
  question: Omit<CodebaseQuestionPayload, "id">;
  quotes: readonly StoryQuote[];
}
/** An answer and the change it was said about. */
interface Option { text: string; of: Subject }

/** What a gap is, where there is one. */
const aboutGaps = (texts: readonly string[]) => texts.some((text) => text.includes(GAP)) ? ` Where you see ${GAP}, a word is left out that would give it away.` : "";
const quoted = (words: string) => `“${words.replace(/^“|”$/g, "")}”`;
const ORDINALS = ["first", "second", "third", "fourth"];
/** Whether a title says what was done, to somebody who sees nothing else. */
const isTelling = (title: string) => title.split(/\s+/).filter((word) => /\p{L}{3}/u.test(word)).length >= 3 && !/^(?:work on|additions to|fixes in)\b/i.test(title);
/** Whether the name of an option says what it is, unlike "Compromise 2". */
const isNamed = (option: string) => !/^(?:option|compromise|variant|alternative|proposal|solution|approach)?\s*(?:\d+|[a-z])?$/i.test(option);
const TAKEN_BACK = /^Taken back:\s*/;
const bareTitle = ({ title }: Subject) => upper(title.replace(TAKEN_BACK, ""));
const SAID_IN: Partial<Record<StorySource["kind"], string>> = {
  pull: "The pull request says so", issue: "An issue tells of it", document: "A document of the project says so",
  code: "A comment in the code says so", session: "Whoever asked for it said so", release: "The release notes say so",
};

/** Drafts questions about one story. The same story and seed always give the same ones. */
class Asker {
  private readonly sources: ReadonlyMap<string, StorySource>;
  private readonly echoes: Echoes;
  private readonly subjects: readonly Subject[];
  /** How often each wrong answer was offered. */
  private readonly offered = new Map<string, number>();

  constructor(private readonly story: CodebaseStory, private readonly index: CodebaseIndex, private readonly seed: string) {
    this.sources = new Map(story.sources.map((source) => [source.id, source]));
    this.echoes = echoes(story);
    this.subjects = subjectsOf(story, this.echoes);
  }

  drafts(): Draft[] {
    return [...this.subjects.flatMap((own) => [...this.about(own), ...this.decisions(own)]), ...this.orders(), ...this.parts()];
  }

  /** Where and when, so that there is something to reason from: "In April 2020 this change was made in `crates/ignore`: “…”." */
  private setting(own: Subject): string {
    const [module] = own.modules;
    if (own.isDecision) return `In ${monthOf(own.time)} this was decided: ${quoted(bareTitle(own))}.`;
    return `In ${monthOf(own.time)} this change was ${own.isUndo ? "taken back" : "made"}${module && !isTop(this.index, module) ? ` in ${tick(module)}` : ""}: ${quoted(bareTitle(own))}.`;
  }

  private told({ source }: StoryQuote, rest: string): string {
    return `${SAID_IN[this.sources.get(source)?.kind ?? "commit"] ?? "The commit message says so"}, in the words below. ${rest}`.trim();
  }

  /** Whether two changes may have been about the same thing, so that what was said of one could be true of the other. */
  private isNear(one: Subject, other: Subject): boolean {
    return one.id === other.id || likeness(one.title, other.title) >= 0.5 || [...one.sources].some((id) => other.sources.has(id)) || (Math.abs(one.time - other.time) < 14 * DAY && one.modules[0] === other.modules[0]);
  }

  /**
   * Wrong answers about other changes, as close to what is asked as there are:
   * three, or two when there are no more. Null when the length of the right one
   * would make it stand out.
   */
  private against(asked: string, right: string, own: Subject, pool: readonly Option[], random: () => number): Option[] | null {
    const known = pool.filter(({ text, of }) => text !== right && !this.isNear(own, of) && likeness(text, right) < 0.5)
      .map((one) => ({ ...one, score: Math.min(this.echoes.sum(asked, one.text), 6) * 0.6 + (one.of.modules[0] === own.modules[0] ? 1 : 0) - Math.abs(one.text.length - right.length) / 40 - (this.offered.get(one.text) ?? 0) * 0.6 + random() * 1.5 }))
      .sort((a, b) => b.score - a.score || compareText(a.text, b.text));
    const chosen: typeof known = [];
    for (const one of known) if (chosen.length < 3 && chosen.every(({ text, of }) => of.id !== one.of.id && text !== one.text && likeness(text, one.text) < 0.6)) chosen.push(one);
    if (chosen.length < 2) return null;
    const lengths = chosen.map(({ text }) => text.length);
    if (right.length > Math.max(...lengths) * 1.3 || right.length < Math.min(...lengths) * 0.7) return null;
    for (const { text } of chosen) this.offered.set(text, (this.offered.get(text) ?? 0) + 1);
    return chosen.map(({ text, of }) => ({ text, of }));
  }

  private choose(form: Form, own: Subject, prompt: string, how: Pick<Draft, "value" | "difficulty"> & { level: NonNullable<CodebaseQuestionPayload["level"]> }, right: Said, wrong: ReadonlyArray<Partial<Option> & { text: string }>, random: () => number, explain: (rest: string) => string): Draft {
    const shown = shuffled([{ text: right.text, of: undefined as Subject | undefined }, ...wrong], random);
    const choices = shown.map(({ text }, at) => ({ id: "abcdef"[at]!, label: quoted(text) }));
    // Whoever chose another one learns what that one belongs to.
    const others = shown.flatMap(({ of }, at) => of ? [{ at, title: quoted(bareTitle(of)) }] : []);
    const rest = others.length ? `Of the others, ${sentenceList(others.map(({ at, title }, place) => `the ${ORDINALS[at]} ${place ? "to" : "belongs to"} ${title}`))}.` : "";
    return {
      form, about: own.id, spends: [own.id, right.quote.source], module: own.modules[0] ?? ".", value: how.value, difficulty: how.difficulty, quotes: [right.quote],
      question: { prompt: `${prompt}${aboutGaps([prompt, ...choices.map(({ label }) => label)])}`, kind: "multiple_choice", level: how.level, choices, correctAnswer: choices[shown.findIndex(({ text }) => text === right.text)]!.id, explanation: explain(rest) },
    };
  }

  /** What led to a change, and what it was for; and the other way round, which change came of it. */
  private about(own: Subject): Draft[] {
    if (!isTelling(bareTitle(own))) return [];
    const random = seededRandom(`${this.seed}\n${own.id}`);
    const asked = `${own.title} ${own.modules[0] ?? ""}`;
    const pool = (pick: (of: Subject) => Said | null) => this.subjects.flatMap((of): Option[] => { const said = pick(of); return said ? [{ text: said.text, of }] : []; });
    const found: Draft[] = [];
    const { trouble, aim } = own;
    if (trouble) {
      const wrong = this.against(asked, trouble.text, own, pool((of) => of.trouble), random);
      const explain = (rest: string) => this.told(trouble.quote, rest);
      if (wrong) found.push(this.choose("problem", own, own.isRecord ? `${this.setting(own)} What did its record say there was to solve?` : `${this.setting(own)} Which of these problems did that answer?`, { level: "comprehension", difficulty: "medium", value: 2 }, trouble, wrong, random, explain));
      if (wrong && own.isHere && !own.isUndo) found.push(this.choose("loss", own, `${this.setting(own)} If ${own.isRecord ? "its makers went back on that" : "somebody took it out again"}, which of these ${own.isRecord ? "" : "problems "}would they have to solve another way?`, { level: "analysis", difficulty: "hard", value: 2.1 }, trouble, wrong, random, explain));
    }
    if (aim && aim.text !== trouble?.text) {
      const wrong = this.against(asked, aim.text, own, pool((of) => of.aim), random);
      if (wrong) found.push(this.choose("aim", own, `${this.setting(own)} Which of these reasons was given for it?`, { level: "comprehension", difficulty: "medium", value: 1.8 }, aim, wrong, random, (rest) => this.told(aim.quote, rest)));
    }
    if (!own.isUndo) for (const said of [trouble, aim]) {
      const wrong = said && this.against(said.text, own.title, own, this.subjects.flatMap((of) => isTelling(of.title) && !of.isUndo ? [{ text: of.title, of }] : []), random);
      if (!wrong) continue;
      const [module] = own.modules;
      const prompt = said === trouble && own.isRecord ? `This is what a decision record says there was to solve: ${quoted(said.text)} Which of these was the answer to it?` : said === trouble ? `Something was wrong: ${quoted(said.text)} Which change was the answer to it?` : `This was said about one of these changes: ${quoted(said.text)} Which one was it?`;
      found.push(this.choose("change", own, prompt, { level: "analysis", difficulty: "medium", value: said === trouble ? 1.9 : 1.5 }, { text: own.title, quote: said.quote }, wrong.map(({ text }) => ({ text })), random,
        () => `It was ${own.isDecision ? "decided" : "made"} in ${monthOf(own.time)}${module && !isTop(this.index, module) && !own.isDecision ? `, in ${tick(module)}` : ""}. ${own.about}`.trim()));
    }
    return found;
  }

  /** The first way that was weighed and not taken. */
  private elsewhere({ title, instead }: Subject): Said | null {
    for (const { text, quote } of instead) { const veiled = this.echoes.veil(text, title); if (veiled) return { text: veiled.text, quote }; }
    return null;
  }

  /** What was decided, among the ways the record says were weighed. */
  private decisions(own: Subject): Draft[] {
    const random = seededRandom(`${this.seed}\n${own.id}\nweighed`);
    const problem = this.story.moments.find(({ id }) => id === own.id)?.problem?.text.replace(/\s+/g, " ").trim();
    const found: Draft[] = [];
    const chosen = own.chosen && isNamed(own.chosen.text) ? own.chosen : null;
    const other = this.elsewhere(own);
    const ways = chosen ? own.instead.filter(({ text }) => likeness(text, chosen.text) < 0.9).slice(0, 3) : [];
    if (chosen && problem && ways.length >= 2 && !NOT_WORDS.test(problem) && likeness(chosen.text, problem) < 0.7) {
      found.push(this.choose("choice", own, `Its makers had something to decide: ${quoted(problem)} Which of these ways did they take?`, { level: "analysis", difficulty: "hard", value: 2.6 }, chosen, ways.map(({ text }) => ({ text })), random, () => "The decision is on record, and so is the reason for it. All of these ways were weighed."));
    }
    if (other && isTelling(bareTitle(own))) {
      const wrong = this.against(own.title, other.text, own, this.subjects.flatMap((of) => { const said = this.elsewhere(of); return said ? [{ text: said.text, of }] : []; }), random);
      if (wrong) found.push(this.choose("other-way", own, `${this.setting(own)} Which other way was weighed and turned down?`, { level: "analysis", difficulty: "hard", value: 1.7 }, other, wrong, random, (rest) => this.told(other.quote, rest)));
    }
    return found;
  }

  /** Turning points to be put in order, far enough apart that it is about what built on what and not about dates. */
  private orders(): Draft[] {
    const { eras } = this.story;
    const life = Date.parse(eras.at(-1)?.to ?? "") - Date.parse(eras[0]?.from ?? "") || 0;
    const gap = Math.max(life * 0.05, 3 * DAY);
    // A change under its own name, with its date and where to read it, is what shows when it came.
    const proofs = new Map(this.story.moments.flatMap(({ id, problem, reasons, sources: [first] }) => {
      const source = this.sources.get(first ?? "");
      return source?.title && source.date && !source.title.endsWith("…") && (problem || reasons.some(({ basis }) => basis !== "inferred")) ? [[id, { text: source.title, source: source.id }] as const] : [];
    }));
    const known = this.subjects.filter(({ id, title, isUndo }) => proofs.has(id) && !isUndo && isTelling(title) && !/[,\d]|…$/.test(title));
    const found: Draft[] = [];
    const parts = [...new Set(known.map(({ modules }) => modules[0] ?? "."))].sort(compareText);
    for (const [at, pool] of [known, ...parts.map((part) => known.filter(({ modules }) => (modules[0] ?? ".") === part))].entries()) {
      const random = seededRandom(`${this.seed}\norder ${at}`);
      const chosen = this.apartInTime(pool, gap, random);
      if (chosen.length < 3 || found.some(({ about }) => chosen.filter(({ id }) => about.split("\n").includes(id)).length > 2)) continue;
      const items = chosen.map(({ title }) => title);
      let mixed = shuffled(items, random);
      for (let tries = 0; mixed.join() === items.join() && tries < 8; tries += 1) mixed = shuffled(items, random);
      if (mixed.join() === items.join()) mixed.reverse();
      const module = at ? parts[at - 1]! : ".";
      found.push({
        form: "order", about: chosen.map(({ id }) => id).join("\n"), spends: [], module, value: at ? 1.8 : 2.2, difficulty: "medium", quotes: chosen.map(({ id }) => proofs.get(id)!),
        question: {
          prompt: `${at && module !== "." ? `These changes were all made in ${tick(module)}. ` : ""}Put these turning points in the order they came, the earliest first.`,
          kind: "ordering", level: "analysis", items: mixed, correctAnswers: items, hint: "Something has to be there before it can be changed or replaced.",
          explanation: `${sentenceList(chosen.map(({ title, time }, place) => `${quoted(title)} ${place ? "" : "came "}in ${monthOf(time)}`))}.`,
        },
      });
    }
    return found;
  }

  /** Up to four of them, no two closer than `gap`: two about the same thing, whose order can be reasoned out, and what has most to do with those. */
  private apartInTime(pool: readonly Subject[], gap: number, random: () => number): Subject[] {
    const chance = new Map(pool.map((one) => [one, random()]));
    const chosen: Subject[] = [];
    while (chosen.length < 4) {
      const next = pool.filter((one) => chosen.every(({ time, title }) => Math.abs(time - one.time) >= gap && title !== one.title && likeness(title, one.title) < 0.8))
        .map((one) => ({ one, score: Math.max(0, ...(chosen.length ? chosen : pool).filter((other) => Math.abs(other.time - one.time) >= gap).map((other) => this.echoes.sum(one.title, other.title))) + chance.get(one)! }))
        .sort((a, b) => b.score - a.score || compareText(a.one.id, b.one.id))[0];
      if (!next) break;
      chosen.push(next.one);
    }
    return chosen.sort((a, b) => a.time - b.time);
  }

  /** Which part is moving now, and which one others lean on although it came to rest. */
  private parts(): Draft[] {
    const { direction, pulse, moments } = this.story;
    const { modules } = this.index;
    if (!pulse.modules.length || pulse.modules.length !== modules.length) return [];
    const lately = Math.max(pulse.filesFrom ?? 0, pulse.all.length - (pulse.step === "month" ? 3 : 13));
    const recent = new Map(modules.map(({ path, kind }, at) => [path, kind === "source" ? pulse.modules[at]!.slice(lately).reduce((sum, count) => sum + count, 0) : -1]));
    const since = monthOf(stepStart(pulse, lately));
    const isInside = (one: string, other: string) => one === "." || other === "." || one.startsWith(`${other}/`) || other.startsWith(`${one}/`);
    /** What was last said about a change to this part. */
    const lastWords = (module: string) => [...moments].reverse().find((moment) => moment.modules[0] === module && moment.reasons.some(({ basis, quotes }) => basis !== "inferred" && quotes.length))?.reasons.find(({ quotes }) => quotes.length)?.quotes[0]
      ?? this.story.threads.find((thread) => thread.modules[0] === module && thread.reasons.some(({ quotes }) => quotes.length))?.reasons.find(({ quotes }) => quotes.length)?.quotes[0];
    const ask = (form: "moving" | "settled", module: string, text: string, others: readonly string[], prompt: string): Draft[] => {
      const random = seededRandom(`${this.seed}\n${form} ${module}`);
      const quote = lastWords(module);
      const wrong = shuffled(others, random).slice(0, 3);
      if (!quote || wrong.length < 2) return [];
      const choices = shuffled([module, ...wrong], random).map((path, at) => ({ id: "abcdef"[at]!, label: tick(path), path }));
      return [{
        form, about: module, spends: [], module, value: 2.3, difficulty: form === "moving" ? "easy" : "medium", quotes: [quote],
        question: { prompt, kind: "multiple_choice", level: "comprehension", choices: choices.map(({ id, label }) => ({ id, label })), correctAnswer: choices.find(({ path }) => path === module)!.id, explanation: `${tick(module)}: ${text} The words below are the latest that say why it was changed.` },
      }];
    };
    const busy = direction.parts.find(({ trend }) => trend === "busy");
    const settled = direction.parts.filter(({ trend }) => trend === "settled");
    const now = busy ? recent.get(busy.module) ?? 0 : 0;
    return [
      ...(busy && now >= 5 ? ask("moving", busy.module, busy.text, [...recent].filter(([path, count]) => count >= 0 && count * 2 <= now && !isInside(path, busy.module)).map(([path]) => path), `One of these parts has been changed much more often than the others since ${since}. Where is the work going on?`) : []),
      ...settled.flatMap(({ module, text }) => ask("settled", module, text, [...recent].filter(([path, count]) => count >= Math.max(3, (recent.get(module) ?? 0) * 3) && !isInside(path, module) && !settled.some((other) => other.module === path)).map(([path]) => path), "Other parts lean on one of these, and yet nobody has had to change what it does for a long time. Which one has settled?")),
    ];
  }
}

/* ── The questions ───────────────────────────────────────────────────────── */

/**
 * Questions of kind `why`, the best first: which problem led to a change, what
 * it was for, what was chosen and what was turned down, in what order things
 * came, and which part is moving. Few when little was said, and none when
 * nothing was: a story without reasons has nothing to ask about.
 */
export function buildStoryQuestions(story: CodebaseStory, index: CodebaseIndex, { seed = "keating", count = 24 }: BuildStoryQuestionsOptions = {}): CodebaseQuestion[] {
  return choose(new Asker(story, index, seed).drafts(), Math.max(0, Math.min(200, Math.floor(count) || 0))).map((draft) => write(draft, story, seed));
}

/** Of some forms a few are enough. */
const MOST: Partial<Record<Form, number>> = { order: 3, "other-way": 2, settled: 2 };

/** The best of them, spread over the forms and the parts of the code, and only one about each change. */
function choose(drafts: readonly Draft[], count: number): Draft[] {
  const used = new Map<string, number>();
  const times = (key: string) => used.get(key) ?? 0;
  const score = ({ value, form, module }: Draft) => value - times(`form ${form}`) * (form === "order" ? 0.8 : 0.3) - times(`module ${module}`) * 0.12;
  const isFull = (form: Form) => times(`form ${form}`) >= (MOST[form] ?? Infinity);
  const chosen: Draft[] = [];
  let left = [...drafts];
  while (chosen.length < count && left.length) {
    const best = left.reduce((a, b) => score(b) > score(a) + 1e-9 ? b : a);
    chosen.push(best);
    for (const key of [`form ${best.form}`, `module ${best.module}`]) used.set(key, times(key) + 1);
    left = left.filter((one) => one !== best && !isFull(one.form) && !one.spends.some((id) => best.spends.includes(id)));
  }
  return chosen;
}

function write({ form, about, module, difficulty, question, quotes }: Draft, { sources }: CodebaseStory, seed: string): CodebaseQuestion {
  const id = `why-${form}-${shortHash(`${seed}\n${form}\n${about}`).slice(0, 10)}`;
  const known = new Map(sources.map((source) => [source.id, source]));
  return {
    id, kind: "why", difficulty, question: { id, ...question }, stopId: null, module,
    citations: quotes.flatMap(({ source }): Citation[] => { const { citation } = known.get(source)!; return citation ? [citation] : []; }),
    quotes: quotes.map(({ source, ...words }): QuestionQuote => { const { title, url, date } = known.get(source)!; return { ...words, title, url, date }; }),
  };
}
