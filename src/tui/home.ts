/**
 * The home screen: what there is to do before the first word of a session. It
 * offers only what is really there (a session to pick up, cards that are due, a
 * course on disk) and always a question to start from. Everything comes from
 * local files, and nothing here nags: days without study are left blank, never
 * counted against anyone.
 */
import { planLogo, type LogoPlan } from "./brand/logo.js";
import type { CellEncoding } from "./brand/cells.js";
import type { ChromeSpan } from "./chrome.js";
import type { TuiPage } from "./page.js";
import { menuHeight, menuLines, type SacredMenuRow } from "./sacred-menu.js";
import { relativeAge } from "./session-browser.js";
import type { TranscriptEntry } from "./view-model.js";

export interface HomeSession {
  readonly path: string;
  readonly title: string;
  readonly modified: Date;
}

export interface HomeCodebase {
  /** What opens it. */
  readonly name: string;
  readonly title: string;
  /** Questions to answer again. */
  readonly due: number;
}

export interface HomeFacts {
  readonly now: Date;
  /** False when no provider is connected; null while that is still unknown. */
  readonly hasModel: boolean | null;
  /** Sessions worth returning to, most recent first. */
  readonly sessions: readonly HomeSession[];
  readonly dueCards: number;
  /** Topics the due cards are about, or topics that are fading when no card is due. */
  readonly dueTopics: readonly string[];
  readonly courses: readonly string[];
  /** The project the learner is in, when it can be studied and has not been, and the codebases they study, the latest first. */
  readonly codebases: { readonly here: string | null; readonly studied: readonly HomeCodebase[] };
  /** Days on which something was studied, as `dayKey` strings. */
  readonly studied: ReadonlySet<string>;
}

export const NO_HOME_FACTS: Omit<HomeFacts, "now"> = {
  hasModel: null, sessions: [], dueCards: 0, dueTopics: [], courses: [], codebases: { here: null, studied: [] }, studied: new Set(),
};

export type HomeAction =
  | { readonly kind: "resume"; readonly path: string }
  | { readonly kind: "review" }
  | { readonly kind: "courses" }
  /** Study a codebase: the one named, or choose one. */
  | { readonly kind: "codebase"; readonly name?: string }
  | { readonly kind: "connect" }
  /** Put a question in the composer, for the learner to change or send. */
  | { readonly kind: "ask"; readonly question: string };

export interface HomeRow extends SacredMenuRow {
  readonly action: HomeAction;
}

/** Questions worth an evening, one field after another. */
const OPENERS = [
  "Why does ice float?",
  "What does a derivative actually measure?",
  "What makes an argument convincing?",
  "Why is the night sky dark?",
  "How can two readings of one poem both be right?",
  "What does entropy count?",
  "Why do we need negative numbers?",
  "What keeps a bicycle upright?",
  "How does a price carry information?",
  "What did Galileo see that Aristotle did not?",
  "Why does a mirror swap left and right, but not up and down?",
  "When is a guess a good estimate?",
  "How does a cell know what to become?",
  "What makes a proof a proof?",
  "Why do languages change?",
] as const;

const DAY_MS = 86_400_000;

/** A calendar day where the learner is, not in Greenwich. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Noon of the day `days` before `now`, so that no clock change moves it to another date. */
export function daysAgo(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12);
}

/** The openers for a day. They change overnight, not on every visit. */
export function openersFor(now: Date, count: number): string[] {
  const day = Math.floor(daysAgo(now, 0).getTime() / DAY_MS);
  return Array.from({ length: Math.min(count, OPENERS.length) }, (_, index) => OPENERS[((day * 3) + index) % OPENERS.length]!);
}

function names(topics: readonly string[]): string {
  return topics.length <= 2 ? topics.join(" and ") : `${topics[0]}, ${topics[1]} and ${topics.length - 2} more`;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** At most `limit` rows, the most useful first to be kept, in the order they are read. */
export function homeRows(facts: HomeFacts, limit: number): HomeRow[] {
  const { now, sessions, dueCards, dueTopics, courses, codebases } = facts;
  const resume = sessions.slice(0, 3).map(({ path, title, modified }): HomeRow => ({
    group: "Continue", label: title, hint: relativeAge(modified, now), action: { kind: "resume", path },
  }));
  const review: HomeRow[] = dueCards > 0
    ? [{ group: "Review", label: `${plural(dueCards, "card")} due`, detail: names(dueTopics), action: { kind: "review" } }]
    : dueTopics.length > 0
      ? [{ group: "Revisit", label: names(dueTopics), action: { kind: "ask", question: `Let's revisit ${dueTopics[0]}. Ask me what I remember before you explain anything.` } }]
      : [];
  const course: HomeRow[] = courses.length === 0 ? [] : [{
    group: "Courses", label: names(courses), action: { kind: "courses" },
  }];
  const [studied] = codebases.studied;
  const code: HomeRow[] = [
    ...(studied ? [{ group: "Code", label: studied.title, detail: "go on studying it", ...(studied.due > 0 ? { hint: `${studied.due} due` } : {}), action: { kind: "codebase", name: studied.name } } as const] : []),
    ...(codebases.here ? [{ group: "Code", label: `Learn ${codebases.here}`, detail: "the project you are in", action: { kind: "codebase", name: "." } } as const] : []),
  ];
  const ask = openersFor(now, 3).map((question): HomeRow => ({ group: "Start", label: question, action: { kind: "ask", question } }));
  const connect: HomeRow[] = facts.hasModel === false
    ? [{ group: "First", label: "Connect a model", detail: "nothing can answer until one is", action: { kind: "connect" } }]
    : [];
  const order = [connect, resume, review, code, course, ask];
  const priority = [connect[0], resume[0], review[0], code[0], ask[0], course[0], resume[1], code[1], ask[1], ask[2], resume[2]];
  const kept = new Set(priority.filter((row) => row !== undefined).slice(0, Math.max(1, limit)));
  return order.flat().filter((row) => kept.has(row));
}

/**
 * Whether an entry is only an aside: a line about the interface, not part of a
 * lesson. Asides are read in the status line and leave the home screen up.
 */
export function isAside({ kind, body, detail }: TranscriptEntry): boolean {
  return kind === "notice" && !detail && body.length <= 96 && !body.trim().includes("\n");
}

// --- the week -----------------------------------------------------------------

/** Days in a row up to today; yesterday's run still stands while today is open. */
export function studyRun(studied: ReadonlySet<string>, now: Date): number {
  const first = studied.has(dayKey(now)) ? 0 : 1;
  let run = 0;
  while (studied.has(dayKey(daysAgo(now, first + run)))) run += 1;
  return run;
}

/** Initials of the days, from Sunday. */
export const WEEKDAYS = "SMTWTFS";

/**
 * The last seven days by their initials, the studied ones lit, set in the
 * columns of the list above: `indent` is where its labels start. Null when
 * there is nothing to show.
 */
export function weekSpans(studied: ReadonlySet<string>, now: Date, indent = 0): ChromeSpan[] | null {
  const days = Array.from({ length: 7 }, (_, index) => daysAgo(now, 6 - index));
  const count = days.filter((day) => studied.has(dayKey(day))).length;
  if (count === 0) return null;
  return [
    { text: "  Studied  ".padEnd(indent), ink: "muted" },
    ...days.map((day): ChromeSpan => (studied.has(dayKey(day))
      ? { text: `${WEEKDAYS[day.getDay()]} `, ink: "accent", bold: true }
      : { text: `${WEEKDAYS[day.getDay()]} `, ink: "rule" })),
    { text: `  ${count} of the last seven days`, ink: "muted" },
  ];
}

// --- layout -------------------------------------------------------------------

export interface HomeLayout {
  /** Blank rows above everything. */
  readonly top: number;
  /** Null where even one line of it would cost a row the list needs. */
  readonly logo: LogoPlan | null;
  /** The box the logo is centred in; its light spills into the rows around it. */
  readonly stage: { readonly width: number; readonly height: number };
  readonly rows: readonly HomeRow[];
  readonly list: { readonly width: number; readonly height: number; readonly dense: boolean };
  /** The week, a blank row under the list; null when it does not fit or has nothing to show. */
  readonly week: readonly ChromeSpan[] | null;
}

const LIST_COLUMNS = 72;
/** Rows of light around the logo, which double as the space between it and its neighbours. */
const SPILL = 2;
/** Rows of the logo on a page of ordinary height, and how far it grows with a taller one: as wide as the list below it. */
const LOGO_ROWS = { usual: 14, most: 18 } as const;

/**
 * Share the reading area between the logo and the list. The list decides first,
 * because it is what the learner came to use; the logo takes what is left, up to
 * a size that still leaves the page some air.
 */
export function homeLayout(page: Pick<TuiPage, "columns" | "rows">, facts: HomeFacts, encoding: CellEncoding): HomeLayout {
  const { columns, rows: room } = page;
  const airy = room >= 26;
  const rows = homeRows(facts, airy ? 8 : room >= 15 ? 5 : room >= 10 ? 4 : Math.max(1, Math.min(4, room)));
  const list = { width: Math.min(LIST_COLUMNS, columns), height: menuHeight(rows, !airy), dense: !airy };
  const { words } = menuLines(rows, { width: list.width, glyphMode: encoding === "ascii" ? "ascii" : "unicode" });
  const week = room >= 20 ? weekSpans(facts.studied, facts.now, words) : null;
  const spare = room - list.height - (week ? 2 : 0);
  // One blank row parts the logo from the list even where there is no room for its light.
  const tallest = Math.min(LOGO_ROWS.most, Math.max(LOGO_ROWS.usual, Math.floor(spare * 0.7)));
  const logo = spare >= 3 ? planLogo(columns - (columns >= 60 ? 8 : 0), Math.min(tallest, spare - 1), encoding) : null;
  const above = logo ? Math.min(SPILL, Math.floor((spare - logo.height) / 2)) : 0;
  const stage = logo
    ? { width: Math.min(columns, logo.width + 12), height: logo.height + (2 * Math.max(1, above)) }
    : { width: 0, height: 0 };
  const height = Math.min(spare, stage.height);
  return {
    top: Math.floor((spare - height) * 0.45),
    logo,
    stage: { ...stage, height },
    rows,
    list,
    week,
  };
}
