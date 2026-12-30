/**
 * Two units of a course about the people and the reasons behind a repository.
 * One comes early: what it was made for, who makes it, how to join in. The other
 * comes late: how it got here and where it is going. Each asks before it tells,
 * and its checkpoint asks about changes that no lesson told of. A repository of
 * which too little is on record gets one of them, or none.
 */
import { markdownHeadings, restructuredHeadings } from "../analyse/markdown.js";
import { citeLines } from "../cite.js";
import { givesAway, minutesFor } from "../course-check.js";
import { SMALLEST_SET, type AccountActivity, type CheckpointSet, type CodeActivity, type CourseLesson, type CourseUnit, type ExplainActivity, type Grounds, type PlacedUnit, type QuestionActivity, type ReadActivity } from "../course-types.js";
import { compareText, shortHash } from "../hash.js";
import { splitLines } from "../lex.js";
import { sentenceList } from "../modules.js";
import { clip } from "../plain.js";
import { subjectOf } from "../subject.js";
import type { CodebaseStory, StoryBasis, StoryChange, StoryPerson, StoryQuote, StoryReason, StorySource } from "../story-types.js";
import type { CodebaseIndex, CodebaseQuestion, FileTexts, QuestionQuote } from "../types.js";
import { DAY, monthOf, tick, upper } from "./words.js";

/** Most questions in one set of a checkpoint. */
const LARGEST_SET = 5;
const MOST_LESSON_QUESTIONS = 3;
const MOST_PEOPLE = 12;

/** A turning point or a run of work, as an account tells it. */
interface Told {
  id: string;
  title: string;
  /** Milliseconds. */
  time: number;
  /** "came in May 2014", "was decided in May 2014". */
  when: string;
  isDecision: boolean;
  reasons: readonly StoryReason[];
  problem: StoryQuote | null;
  turnedDown: readonly StoryQuote[];
  /** Ids of whoever made it. */
  makers: readonly string[];
  change: StoryChange | null;
}
/** A question of the bank, and what it is about; null when it is about the whole or a part. */
interface Asked { question: CodebaseQuestion; about: Told | null }

const flat = (text: string) => text.replace(/\s+/g, " ").trim();
/** Words without the addresses they link to. */
const plain = (text: string) => flat(text.replace(/!?\[([^\]\n]*)\]\([^()\s]*\)/g, "$1").replace(/\*\*|__/g, ""));
const quoted = (title: string) => `“${title}”`;
const formOf = ({ id }: CodebaseQuestion) => id.split("-").slice(1, -1).join("-");
const keyOf = ({ text, title, date }: QuestionQuote) => [text, title, date ?? ""].join("\n");
const idOf = (name: string, about: string) => `story-${name}-${shortHash(about).slice(0, 10)}`;
/** A name as part of a sentence in Markdown. */
const nameOf = ({ name }: StoryPerson) => name.replace(/[`*_[\]<>\\]/g, " ").replace(/\s+/g, " ").trim() || "somebody";
const OTHERS = " Of the others, ";
/** Where a guide says what to do about a mistake, then where it says how to send a change. */
const GUIDE_PARTS = [/\b(?:report\w*|bugs?|issues?|problems?)\b/i, /\b(?:pull requests?|patch(?:es)?|submit\w*|propos\w+|first|start\w*|before you|how to)\b/i];
const MOST_GUIDE_LINES = 24;

/**
 * Units for `withUnits`. `questions` are those of `buildStoryQuestions` for the
 * same story. With `files`, a lesson also shows the lines of the contributing
 * guide that say what to do first.
 */
export function buildStoryUnits(story: CodebaseStory, index: CodebaseIndex, questions: readonly CodebaseQuestion[], files?: FileTexts): PlacedUnit[] {
  const teller = new Teller(story, index, questions, files);
  const both = [teller.why(false), teller.way()];
  if (both[0] && both[1]) return [{ place: "after-first", unit: both[0] }, { place: "before-last", unit: both[1] }];
  const all = teller.why(true);
  return all ? [{ place: "after-first", unit: all }] : [];
}

class Teller {
  private readonly name: string;
  private readonly sources: ReadonlyMap<string, StorySource>;
  private readonly people: ReadonlyMap<string, StoryPerson>;
  /** About one change each, the best first; those for the late unit apart. */
  private readonly changes: readonly Asked[];
  private readonly late: ReadonlySet<Asked>;
  /** In what order things came, and which part is moving. */
  private readonly whole: readonly Asked[];
  /** What somebody wrote and a question rests on, so that no introduction shows it first. */
  private readonly asked: ReadonlySet<string>;

  constructor(private readonly story: CodebaseStory, private readonly index: CodebaseIndex, questions: readonly CodebaseQuestion[], private readonly files?: FileTexts) {
    this.name = subjectOf(index.repo);
    this.sources = new Map(story.sources.map((source) => [source.id, source]));
    this.people = new Map(story.people.map((person) => [person.id, person]));
    const told = new Map<string, Told>();
    for (const one of this.#told()) for (const quote of [one.problem, ...one.reasons.flatMap(({ quotes }) => quotes), ...one.turnedDown]) if (quote) { const key = keyOf(this.#quote(quote)); if (!told.has(key)) told.set(key, one); }
    const asked = questions.map((question): Asked => ({ question, about: ["order", "moving", "settled"].includes(formOf(question)) ? null : told.get(keyOf(question.quotes?.[0] ?? { text: "", title: "", url: null, date: null })) ?? null }));
    this.changes = asked.filter(({ about }) => about);
    this.whole = asked.filter(({ about }) => !about);
    this.asked = new Set(questions.flatMap(({ quotes = [] }) => quotes.map(({ text }) => text)));
    // The late unit asks for the order of some changes, and could not ask about those by name afterwards.
    const order = this.whole.find(({ question }) => formOf(question) === "order");
    const free = [...this.changes].sort((a, b) => a.about!.time - b.about!.time || compareText(a.about!.id, b.about!.id)).filter(({ question }) => !order || !givesAway([activityOf(order.question)], activityOf(question)));
    this.late = new Set(free.slice(-Math.floor(this.changes.length / 2) || free.length));
  }

  /** Why it exists, who makes it and what was solved early. The whole story when there is too little for two units. */
  why(isAll: boolean): CourseUnit | null {
    const pool = isAll ? [...this.changes, ...this.whole] : this.changes.filter((one) => !this.late.has(one));
    const lessons = (used: readonly Asked[]) => [this.#purpose(), this.#joining(), this.#turning("Why some changes were made", used), ...(isAll ? [this.#way(used), this.#going(used)] : [])];
    return this.#unit("story-why", `Why ${this.name} exists`, pool, lessons, (done) => [
      ...(done.has("What it is for") ? [`say what ${this.name} was made for`] : done.has("What it is for, and who makes it") ? [`say what ${this.name} was made for and who makes it`] : []),
      ...(done.has("Who makes it, and how to join in") ? ["say who makes it and how somebody new joins in"] : []),
      "connect a change with the reason that was given for it",
    ]);
  }

  /** How it got here, and where it is going. */
  way(): CourseUnit | null {
    return this.#unit("story-way", `How ${this.name} got here, and where it is going`, [...this.changes.filter((one) => this.late.has(one)), ...this.whole], (used) => [this.#way(used), this.#turning("More changes and their reasons", used), this.#going(used)], (done) => [
      `tell how ${this.name} came to be what it is`, ...(done.has("Where it is going") ? ["say which parts are moving and which have settled"] : []), "say what a change was the answer to",
    ]);
  }

  /**
   * A unit from the questions of `pool`: some are asked in its lessons, and the
   * rest in its checkpoint. Null when too few are left to decide anything.
   */
  #unit(id: string, title: string, pool: readonly Asked[], make: (used: readonly Asked[]) => Array<Omit<CourseLesson, "id" | "minutes"> | null>, outcome: (done: ReadonlySet<string>) => string[]): CourseUnit | null {
    const about = pool.filter((one) => one.about);
    const telling = ({ about: told, question }: Asked) => (told!.problem ? 1 : 0) + told!.reasons.flatMap(({ quotes }) => quotes).length * 0.4 + told!.turnedDown.length * 0.6 + (formOf(question) === "change" ? 0 : 0.5);
    const wanted = Math.max(0, Math.min(MOST_LESSON_QUESTIONS, Math.floor((about.length - SMALLEST_SET) / 2)));
    const chosen = [...about].sort((a, b) => telling(b) - telling(a) || compareText(a.about!.id, b.about!.id)).slice(0, wanted);
    const whole = pool.filter((one) => !one.about);
    const first = (forms: readonly string[]) => whole.find(({ question }) => forms.includes(formOf(question)));
    const used = [...chosen, ...[first(["order"]), first(["moving", "settled"])].flatMap((one) => one ?? [])];
    // An answer tells where the other choices belong, unless that is asked somewhere else.
    const asked = pool.map(({ about: told }) => told?.title).filter((one) => one !== undefined);
    const ready = (all: readonly Asked[]) => all.map(({ question, about: told }): Asked => ({ about: told, question: quietly(question, asked) }));
    const lessons = make(ready(used)).flatMap((lesson) => lesson && lesson.activities.some(({ kind }) => kind !== "read" && kind !== "account") ? [lesson] : [])
      .map((lesson, at): CourseLesson => ({ id: `${id}-${at + 1}`, ...lesson, minutes: Math.max(1, Math.min(60, Math.round(lesson.activities.reduce((sum, activity) => sum + minutesFor(activity), 0)))) }));
    const told = lessons.flatMap(({ activities }) => activities);
    const left: QuestionActivity[] = [];
    for (const { question } of ready(pool.filter((one) => !told.some((activity) => activity.id === one.question.id)))) {
      const next = activityOf(question);
      if (!givesAway([...told, ...left], next) && !left.some((one) => givesAway([next], one))) left.push(next);
    }
    // The order of some changes gives away the names of others. With few questions the names matter more.
    const order = pool.filter(({ question }) => formOf(question) === "order");
    if (left.length < SMALLEST_SET && order.length) return this.#unit(id, title, pool.filter((one) => !order.includes(one)), make, outcome);
    if (!lessons.length || left.length < SMALLEST_SET) return null;
    const size = left.length >= SMALLEST_SET * 2 ? Math.min(LARGEST_SET, Math.ceil(left.length / 2)) : LARGEST_SET;
    const checkpoint = [left.slice(0, size), left.slice(size, size * 2)].filter((set) => set.length >= SMALLEST_SET).map((activities, at): CheckpointSet => ({ id: `${id}-check-${at + 1}`, activities }));
    const able = outcome(new Set(lessons.map((lesson) => lesson.title)));
    return { id, kind: "story", title, outcome: able.length > 1 ? `${able.slice(0, -1).join(", ")}, and ${able.at(-1)}` : able[0]!, modules: [], lessons, checkpoint };
  }

  /* ── Lessons ───────────────────────────────────────────────────────────── */

  #purpose(): Omit<CourseLesson, "id" | "minutes"> | null {
    const { purpose, moments } = this.story;
    if (!purpose.length) return null;
    const beginning = moments.find(({ kind }) => kind === "beginning");
    const makers = this.#named(beginning?.people.map(({ person }) => person) ?? []);
    const account = this.#account(idOf("told", "purpose"), "In the words of its makers", [
      `This is what ${this.name} says about itself.`, ...(beginning ? [`Its record begins in ${monthOf(Date.parse(beginning.date))}${makers.length ? `, with a change by ${sentenceList(makers.map(nameOf))}` : ""}.`] : []),
    ].join(" "), "stated", purpose);
    if (!account) return null;
    // Without a word on how to join in, there is nothing to ask about the people. They are introduced here.
    const people = this.#joining() ? null : this.#makers();
    const explain: ExplainActivity = {
      id: idOf("say", "purpose"), kind: "explain", prompt: `A friend asks what ${this.name} is, and why anybody would want it. What do you say?`,
      points: purpose.map((quote) => ({ text: plain(quote.text), citation: null, quote: this.#quote(quote) })),
    };
    return { title: people ? "What it is for, and who makes it" : "What it is for", aim: `Read how ${this.name} introduces itself, then say in your own words what it is for.`, activities: [account, ...(people ? [people] : []), explain] };
  }

  #joining(): Omit<CourseLesson, "id" | "minutes"> | null {
    const { decisions, firstIssues } = this.story.takingPart;
    const guide = this.#guide();
    const points: ExplainActivity["points"] = [
      ...(guide ? [{ text: `The guide comes first: it says what its makers ask of you, in the part “${guide.title}”.`, citation: guide.citation }] : []),
      ...(decisions ? [{ text: `How it is decided: ${plain(decisions.text)}`, citation: null, quote: this.#quote(decisions) }] : []),
      ...firstIssues.slice(0, 2).map((id) => { const source = this.sources.get(id)!; return { text: `Somebody new can begin with an open issue that its makers marked for that, such as ${quoted(plain(source.title))}.`, citation: null, quote: this.#quote({ text: source.title, source: id }) }; }),
    ];
    const people = this.#makers();
    if (!points.length || !people) return null;
    const explain: ExplainActivity = { id: idOf("say", "joining"), kind: "explain", prompt: `You have found a mistake in ${this.name} and know how to mend it. What do you do first, and who has to agree?`, points };
    return { title: "Who makes it, and how to join in", aim: "Meet the people behind the code, and find out what to do when you want to change something.", activities: [people, ...(guide ? [guide] : []), explain] };
  }

  /** One change after another: first the question, then what was written at the time. */
  #turning(title: string, used: readonly Asked[]): Omit<CourseLesson, "id" | "minutes"> | null {
    const activities: CodeActivity[] = [];
    const points: ExplainActivity["points"] = [];
    for (const { question, about } of [...used].filter((one) => one.about).sort((a, b) => a.about!.time - b.about!.time)) {
      const next = activityOf(question);
      const account = this.#tell(about!);
      if (!account || givesAway(activities, next)) continue;
      activities.push(next, account);
      const quote = about!.problem ?? about!.reasons.flatMap(({ quotes }) => quotes)[0];
      if (quote) points.push({ text: `${quoted(about!.title)}: ${plain(quote.text)}`, citation: null, quote: this.#quote(quote) });
    }
    if (!activities.length) return null;
    if (points.length > 1) activities.push({ id: idOf("say", points.map(({ text }) => text).join("\n")), kind: "explain", points, prompt: "Choose the change you find most telling. What was missing or wrong before it, and how did it answer that?" });
    return { title, aim: "Work out for each change which reason was behind it. Then read what was written at the time.", activities };
  }

  /** What came after what. */
  #way(used: readonly Asked[]): Omit<CourseLesson, "id" | "minutes"> | null {
    const order = used.find(({ question }) => formOf(question) === "order");
    const { eras } = this.story;
    if (!order) return null;
    const chapters = eras.map(({ from, to, title }) => {
      const [first, last] = [monthOf(Date.parse(from)), monthOf(Date.parse(to) - 1)];
      return `${first === last ? first : `${first} to ${last}`}: ${title}.`;
    });
    // How the time is divided is nobody's word but Keating's.
    const account = eras.length > 1 && this.#account(idOf("told", "way"), `The chapters of ${this.name}`, ["Keating divides the record into chapters by where the work went.", ...chapters].join(" "), "inferred", []);
    return { title: "The way so far", aim: `Put turning points in the order they came${account ? ", then read how the work moved from one thing to the next" : ""}.`, activities: [activityOf(order.question), ...(account ? [account] : [])] };
  }

  /** What is moving, what has settled, and what its makers and users want next. */
  #going(used: readonly Asked[]): Omit<CourseLesson, "id" | "minutes"> | null {
    const { direction, threads } = this.story;
    const moving = used.find(({ question }) => ["moving", "settled"].includes(formOf(question)));
    const latest = threads.filter(({ open, title }) => open && !/^(?:work on|additions to|fixes in)\b/i.test(title)).slice(0, 3);
    const wanted = direction.wanted.slice(0, 2).map((id): StoryQuote => ({ text: this.sources.get(id)!.title, source: id }));
    /** A change that shows work on a part: its title, as it was written. */
    const worked = (module: string): StoryQuote | null => { const source = threads.find(({ modules }) => modules[0] === module)?.changes.map((id) => this.sources.get(id)).find((one) => one?.title); return source ? { text: source.title, source: source.id } : null; };
    const parts = direction.parts.slice(0, 5);
    const said = [
      ...parts.map(({ module, text }) => `${tick(module)}: ${text}`),
      ...(latest.length ? [`Worked on when the record ends: ${sentenceList(latest.map(({ title }) => quoted(title)))}.`] : []),
      ...(direction.planned.length ? ["Its makers have written down what comes next: the words below begin with that."] : []),
      ...(wanted.length ? ["Among the words below are the titles of issues that many people support or discuss."] : []),
    ];
    if (!said.length) return null;
    const quotes = [...direction.planned.slice(0, 3), ...wanted, ...parts.flatMap(({ module, trend }) => trend === "busy" || trend === "new" ? worked(module) ?? [] : [])].slice(0, 6);
    const account = this.#account(idOf("told", "going"), "What is moving now", said.join("\n\n"), quotes.length ? "stated" : "inferred", quotes);
    const points: ExplainActivity["points"] = [
      ...parts.flatMap(({ module, trend }) => {
        const quote = trend === "busy" || trend === "new" ? worked(module) : null;
        return quote ? [{ text: `Work is going on in ${tick(module)}, so somebody may be changing the same lines: look at what is open before you begin.`, citation: null, quote: this.#quote(quote) }] : [];
      }).slice(0, 2),
      ...direction.planned.slice(0, 1).map((quote) => ({ text: `Its makers have said what comes next: ${plain(quote.text)}`, citation: null, quote: this.#quote(quote) })),
      ...wanted.slice(0, 1).map((quote) => ({ text: `People are asking for something already: ${quoted(plain(quote.text))}.`, citation: null, quote: this.#quote(quote) })),
    ];
    const explain: ExplainActivity[] = points.length ? [{ id: idOf("say", "going"), kind: "explain", points, prompt: `You have an idea for ${this.name}. Which part would it touch, and what do you look at before you begin?` }] : [];
    if (!account || (!moving && !explain.length)) return null;
    return { title: "Where it is going", aim: "See which parts are moving now, and hold an idea of your own against that.", activities: [...(moving ? [activityOf(moving.question)] : []), account, ...explain] };
  }

  /* ── Accounts ──────────────────────────────────────────────────────────── */

  #told(): Told[] {
    const { moments, threads } = this.story;
    return [
      ...moments.map(({ id, kind, title, date, reasons, problem, turnedDown, people, change }): Told => ({
        id, title: upper(title.replace(/^Taken back:\s*/, "")), time: Date.parse(date), reasons, problem, turnedDown, makers: people.filter(({ part }) => part === "made").map(({ person }) => person), change, isDecision: kind === "decision",
        when: `${kind === "undo" ? "was taken back" : kind === "decision" ? "was decided" : "came"} in ${monthOf(Date.parse(date))}`,
      })),
      ...threads.map(({ id, title, from, to, reasons, people }): Told => {
        const [first, last] = [monthOf(Date.parse(from)), monthOf(Date.parse(to))];
        return { id, title, time: Date.parse(to), reasons, problem: null, turnedDown: [], makers: people, change: null, isDecision: false, when: first === last ? `was worked on in ${first}` : `was worked on from ${first} to ${last}` };
      }),
    ];
  }

  /** What happened, why, and what else was thought of, with the words of that time. */
  #tell({ id, title, when, isDecision, reasons, problem, turnedDown, makers, change }: Told): AccountActivity | null {
    const by = this.#named(makers).map(nameOf);
    const given = reasons.filter(({ basis }) => basis !== "inferred").flatMap(({ quotes }) => quotes);
    const quotes = [...(problem ? [problem] : []), ...given.slice(0, 3), ...turnedDown.slice(0, 2)];
    const text = [
      `${quoted(title)}${by.length ? ` by ${sentenceList(by.length > 3 ? [...by.slice(0, 2), "others"] : by)}` : ""} ${when}.`, reasons[0]?.text ?? "", problem && given.length ? `The first words below say what ${isDecision ? "had to be decided" : "led to it"}.` : "",
      turnedDown.length ? "The last ones say what was thought of and not done." : "",
    ].filter(Boolean).join(" ");
    const account = this.#account(idOf("told", id), title, text, reasons.find(({ basis }) => basis !== "inferred")?.basis ?? "stated", quotes);
    return account && { ...account, change: isReachable(change) ? change : null };
  }

  /** Who started it, who looks after it now, and what they wrote about their work. */
  #makers(): AccountActivity | null {
    const { coverage, takingPart, moments, threads, readAt } = this.story;
    const end = Date.parse(coverage.to ?? readAt);
    const isLate = ({ latest }: StoryPerson) => latest !== null && end - Date.parse(latest) < 365 * DAY;
    const everyone = this.story.people;
    const humans = everyone.filter(({ kind }) => kind === "person");
    const owners = new Set(takingPart.owners.flatMap(({ people }) => people));
    const started = humans.filter(({ roles }) => roles.includes("started"));
    const keepers = humans.filter((one) => owners.has(one.id) || (one.roles.includes("maintains") && isLate(one)));
    const others = humans.filter((one) => !started.includes(one) && !keepers.includes(one) && isLate(one)).slice(0, 5);
    const programs = everyone.filter((one) => one.kind !== "person" && isLate(one)).slice(0, 3);
    const listed = (some: readonly StoryPerson[]) => sentenceList([...some.slice(0, 5).map(nameOf), ...(some.length > 5 ? ["others"] : [])]);
    const now = keepers.filter((one) => !started.includes(one));
    const stayed = started.filter((one) => keepers.includes(one));
    const beginning = moments.find(({ kind }) => kind === "beginning");
    const shown = [...new Set([...started, ...keepers, ...others, ...programs])].slice(0, MOST_PEOPLE);
    if (!shown.length) return null;
    const quotes: StoryQuote[] = [];
    const speakers: StoryPerson[] = [];
    for (const one of shown.filter(({ kind }) => kind === "person")) {
      const words = [...moments, ...threads].flatMap(({ reasons }) => reasons.filter(({ basis }) => basis !== "inferred").flatMap((reason) => reason.quotes)).reverse().find(({ text, source }) => !this.asked.has(text) && this.sources.get(source)?.by === one.id);
      if (words && quotes.length < 3) { quotes.push(words); speakers.push(one); }
    }
    const first = beginning ? this.sources.get(beginning.sources[0] ?? "") : undefined;
    if (!quotes.length && first?.title) quotes.push({ text: first.title, source: first.id });
    if (!quotes.length) return null;
    const text = [
      ...(started.length ? [`${listed(started)} started ${this.name}${beginning ? ` in ${monthOf(Date.parse(beginning.date))}` : ""}${stayed.length === started.length ? ` and still ${started.length === 1 ? "looks" : "look"} after it` : ""}.`] : []),
      ...(now.length ? [`${listed(now)} ${now.length === 1 ? "looks" : "look"} after it now${stayed.length && stayed.length < started.length ? `, together with ${listed(stayed)}` : ""}.`] : []),
      ...(!keepers.length && !others.length ? [`The latest change on record is from ${monthOf(everyone.reduce((latest, one) => Math.max(latest, Date.parse(one.latest ?? "") || -Infinity), -Infinity))}.`] : []),
      ...(others.length ? [`${listed(others)} worked on it in the last year of the record.`] : []),
      ...(programs.length ? [`Some of the changes come from programs: ${listed(programs)}.`] : []),
      ...(speakers.length ? [`Below is what ${listed(speakers)} wrote about ${speakers.length === 1 ? "a change" : "changes"} of their own.`] : []),
    ].join(" ");
    // Of somebody who has left, only the beginning is still true.
    return this.#account(idOf("told", "people"), "The people behind it", text, "stated", quotes, shown.map((one) => keepers.includes(one) || isLate(one) ? one : { ...one, roles: one.roles.filter((role) => role === "started"), areas: [] }));
  }

  #account(id: string, title: string, text: string, basis: StoryBasis, quotes: readonly StoryQuote[], people: readonly StoryPerson[] = []): AccountActivity | null {
    if (basis !== "inferred" && !quotes.length) return null;
    return { id, kind: "account", title, text: clip(text, 4000), basis, quotes: quotes.slice(0, 6).map((quote) => this.#quote(quote)), ...(people.length ? { people: people.slice(0, MOST_PEOPLE).map((one) => ({ ...one, areas: [...one.areas], roles: [...one.roles] })) } : {}), citation: null, change: null };
  }

  /** The part of the contributing guide that says what to do first. */
  #guide(): (ReadActivity & Grounds) | null {
    const { guide } = this.story.takingPart;
    const raw = guide ? this.files?.get(guide) : undefined;
    if (!guide || raw === undefined) return null;
    const lines = splitLines(raw);
    const headings = /\.rst$/i.test(guide) ? restructuredHeadings(raw) : markdownHeadings(raw);
    const part = GUIDE_PARTS.map((words) => headings.find(({ title, level }) => level > 1 && words.test(title))).find((heading) => heading);
    const from = part?.line ?? lines.findIndex((line) => line.trim()) + 1;
    let to = Math.min(lines.length, part?.endLine ?? lines.length, from + MOST_GUIDE_LINES);
    while (to > from && !lines[to - 1]!.trim()) to -= 1;
    if (from < 1 || to - from < 1) return null;
    return { id: idOf("read", "guide"), kind: "read", stopId: null, title: plain(part?.title ?? headings[0]?.title ?? guide).slice(0, 200) || guide, why: "Its makers wrote down what they ask of somebody new. Read this part before you change anything.", symbols: [], citation: citeLines(this.index, guide, raw, from, to) };
  }

  #named(ids: readonly string[]): StoryPerson[] {
    return [...new Set(ids)].flatMap((id) => this.people.get(id) ?? []);
  }

  #quote({ source, ...words }: StoryQuote): QuestionQuote {
    const { title, url, date } = this.sources.get(source)!;
    return { ...words, title, url, date };
  }
}

const activityOf = (question: CodebaseQuestion): QuestionActivity => ({ id: question.id, kind: "question", question });
/** Whether the walkthrough of a change can open it: a commit, or a pull request with a number. */
const isReachable = (change: StoryChange | null): change is StoryChange => change !== null && ("pull" in change ? typeof change.pull === "number" : /^[0-9a-f]{40}$/.test(change.commit));

/** A question whose answer does not tell where the other choices belong, when one of those is asked about as well. */
function quietly(question: CodebaseQuestion, asked: readonly string[]): CodebaseQuestion {
  const { explanation = "" } = question.question;
  const at = explanation.lastIndexOf(OTHERS);
  if (at < 0 || !asked.some((title) => explanation.slice(at).includes(quoted(title)))) return question;
  return { ...question, question: { ...question.question, explanation: explanation.slice(0, at) } };
}
