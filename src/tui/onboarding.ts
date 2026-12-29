import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stateDir } from "../core/paths.js";
import type { ChromeSpan } from "./chrome.js";
import type { TerminalGlyphMode } from "./design-contract.js";
import type { TuiPage } from "./page.js";
import { sacredWrapText } from "./sacred.js";

export interface TuiOnboardingState {
  schemaVersion: 1;
  completedAt?: string;
  lastSeenVersion?: string;
}

export interface TuiOnboardingOptions {
  version?: string;
  hasSavedSession?: boolean;
  hasProvider?: boolean;
}

export type TuiOnboardingOutcome = "active" | "completed" | "skipped";

export interface TuiOnboardingNavigation {
  pageIndex: number;
  outcome: TuiOnboardingOutcome;
}

export interface TuiOnboardingKey {
  name: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

export type TuiOnboardingAction = "next" | "back" | "skip" | null;

export interface TuiOnboardingPage {
  title: string;
  body: readonly string[];
  /** Printed under the body as a two-column table: a key and what it does. */
  keys?: readonly (readonly [key: string, action: string])[];
}

export const KEATING_RESOURCES = {
  home: "https://keating.help",
  repository: "https://github.com/Diogenesoftoronto/keating#readme",
  tutorial: "https://github.com/Diogenesoftoronto/keating/blob/main/docs/TUTORIAL.md",
  issues: "https://github.com/Diogenesoftoronto/keating/issues",
} as const;

export function tuiOnboardingPages(options: TuiOnboardingOptions = {}): readonly TuiOnboardingPage[] {
  const connect = "Sign in to a provider or paste an API key, directly from the model picker or `/settings`; OpenAI Codex is among them. In a terminal, `keating login` opens a hosted Not Organic model for five minutes at a time.";
  return [
    {
      title: "Build understanding, not borrowed answers",
      body: [
        "Keating is a local-first hyperteacher. It asks as much as it answers: it looks for the gap, plans the lesson, quizzes you on it, and brings a card back before you forget it.",
        "What you ask goes to the model you connect. Your sessions, your history, and what you make together stay in this project's `.keating/` directory unless you export or share them.",
      ],
    },
    {
      title: "Connect a model safely",
      body: [
        options.hasProvider === true ? "A configured provider is ready. `:m` or Ctrl+M chooses among its models."
          : options.hasProvider === false ? `No provider is connected yet. ${connect}` : connect,
        "A key belongs in the provider's own dialog, which hides it, and never in a message. What `keating login` is given works on this device alone; it keeps neither your password nor a refresh token.",
      ],
    },
    {
      title: "Everything important has a key",
      body: ["You never need the mouse. Type `:` before a letter for the same commands without holding Ctrl."],
      keys: [
        ["Enter", "send what you wrote"],
        ["Ctrl+P", "find any command"],
        ["Ctrl+M", "choose a model"],
        ["Ctrl+T", "change how long it thinks"],
        ["Ctrl+N", "start a new session"],
        ["Ctrl+B", "show or hide the side panel"],
        ["Ctrl+X", "stop a response"],
        ["Tab", "move to the transcript or panel"],
        ["Esc", "go back, or close a dialog"],
        ["Ctrl+C", "leave; the session stays saved"],
      ],
    },
    {
      title: "Bring your own context",
      body: [
        "`@path/to/file` sends a text file from this project along with your question. If it cannot be read, nothing is sent and your words stay where they are.",
        "A line that begins with `!` runs in your shell. The tutor itself reads, searches, and writes study material here; it runs no commands and changes no code. `/shell` carries the session over to Pi, which can.",
      ],
    },
    {
      title: "Open depth only when you need it",
      body: [
        "The page belongs to the lesson. Ctrl+B opens a panel beside it with your sessions and their branches. Ctrl+P finds everything else: the library, review, courses, models, sharing.",
        "`/settings` changes how Keating runs, `/setup` your name and your model, and `/onboarding` replays this tour.",
      ],
    },
    {
      title: "Extend the teacher deliberately",
      body: [
        "Keating is made of Pi prompts, skills, extensions, tools, and packages. Add more in a terminal with `keating package recommended|add|remove`, then start Keating again.",
        "A package can do on this computer whatever you can, so read other people's code before you enable it. The transcript shows the tools at work, and Ctrl+X stops them.",
      ],
    },
    {
      title: "Contribute your verse",
      body: [
        `Start with a real question. Learn in the browser: ${KEATING_RESOURCES.home}`,
        `Tutorial: ${KEATING_RESOURCES.tutorial}`,
        `Source and issues: ${KEATING_RESOURCES.repository} · ${KEATING_RESOURCES.issues}`,
      ],
    },
    {
      title: "Make Keating yours",
      body: [
        "Press Space to open Profile & setup. Choose the display name shown in the side panel, then the built-in learner portrait, your initials, or an image of your own: PNG, JPEG, GIF, BMP, or TIFF, up to 5 MiB. It is read on this computer and never uploaded.",
        "Change either later with `/setup`, or in a terminal with `keating profile --name=\"Ada Lovelace\" --image=./portrait.png`; `--learner` and `--initials=AL` choose the other two.",
      ],
    },
  ];
}

// --- how a page is set --------------------------------------------------------

/** Words that stand out in running text: code in backticks, keys and addresses. */
const NOTABLE = /`([^`]+)`|(https?:\/\/[^\s·]+)|\b(Ctrl\+[A-Z]|Space)\b/g;

/** A paragraph as spans. Backticks mark code in the source and are not printed. */
export function tourProse(paragraph: string): ChromeSpan[] {
  const spans: ChromeSpan[] = [];
  let from = 0;
  for (const match of paragraph.matchAll(NOTABLE)) {
    if (match.index > from) spans.push({ text: paragraph.slice(from, match.index), ink: "text" });
    const [whole, code, address] = match;
    spans.push({ text: code ?? whole, ink: code !== undefined || address !== undefined ? "info" : "accent" });
    from = match.index + whole.length;
  }
  if (from < paragraph.length) spans.push({ text: paragraph.slice(from), ink: "text" });
  return spans;
}

/** Cells for the name of a key, with the gap after it: usually, and where rows are scarce. */
const KEY_COLUMN = { usual: 10, tight: 8 } as const;

/** The keys, one to a row; side by side in two columns where rows are scarce and there is width for both. */
function keyTable(keys: NonNullable<TuiOnboardingPage["keys"]>, tight: number | null): ChromeSpan[] {
  const column = KEY_COLUMN[tight === null ? "usual" : "tight"];
  const cell = ([key, action]: (typeof keys)[number]): ChromeSpan[] => [{ text: key.padEnd(column), ink: "accent" }, { text: action, ink: "text" }];
  const width = (part: typeof keys) => column + Math.max(...part.map(([, action]) => action.length));
  const half = Math.ceil(keys.length / 2);
  const [left, right] = [keys.slice(0, half), keys.slice(half)];
  const paired = tight !== null && right.length > 0 && width(left) + TOUR_GUTTER + width(right) <= tight;
  return (paired ? left : keys).flatMap((entry, index): ChromeSpan[] => {
    const beside = paired ? right[index] : undefined;
    return [
      ...(index > 0 ? [{ text: "\n", ink: "text" } as const] : []),
      ...cell(entry),
      ...(beside ? [{ text: " ".repeat(width(left) + TOUR_GUTTER - column - entry[1].length), ink: "text" } as const, ...cell(beside)] : []),
    ];
  });
}

/** The whole page below its title: paragraphs, then the table of keys if it has one. `tight` is the width where rows are scarce. */
export function tourText(page: TuiOnboardingPage, tight: number | null = null): ChromeSpan[] {
  const paragraphs = page.body.flatMap((paragraph, index): ChromeSpan[] => [
    ...(index > 0 ? [{ text: "\n\n", ink: "text" } as const] : []), ...tourProse(paragraph),
  ]);
  return page.keys ? [...paragraphs, { text: "\n\n", ink: "text" }, ...keyTable(page.keys, tight)] : paragraphs;
}

/** Lines the pages are set to: a comfortable measure, and the longest one that saves rows and can still be read. */
const TOUR_MEASURE = { usual: 58, tight: 92 } as const;
/** Stands in for a page there is no room to read. */
export const TOUR_TOO_SMALL = "Make the window a little larger to read this page.";
export const TOUR_GUTTER = 4;

export interface TourLayout {
  /** Rows of the mark: beside the text, above it, or 0 where it would crowd the text out. */
  readonly mark: number;
  readonly beside: boolean;
  /** Width of the text column. */
  readonly text: number;
  /** Rows of mark and text together, the same for every page. */
  readonly rows: number;
  /** Rows below the text: the progress bar and the keys, each under a blank row while there is one to spare. */
  readonly foot: number;
  /** Rows are scarce: longer lines, the keys in two columns, and no counter, since the bar says as much. */
  readonly tight: boolean;
  /** False when the page cannot be read at this size and says so instead. */
  readonly readable: boolean;
}

const TOUR_FOOT = 4;

/** Fit the longest page, so nothing moves from one page to the next. */
export function tourLayout({ columns, height }: { columns: number; height: number }, pages: readonly TuiOnboardingPage[]): TourLayout {
  const rows = (text: string, width: number) => sacredWrapText(text, width).length;
  const longest = (width: number, tight: number | null = null) => Math.max(...pages.map((page) => (
    rows(page.title, width) + rows(tourText(page, tight).map((span) => span.text).join(""), width)
  )));
  const room = height - TOUR_FOOT;
  // The counter, and a blank row under the title.
  const needed = (width: number) => longest(width) + 2;
  const plain = { foot: TOUR_FOOT, tight: false, readable: true } as const;
  for (const mark of [11, 9, 7]) {
    const width = Math.min(TOUR_MEASURE.usual, columns - (mark * 2) - TOUR_GUTTER - 4);
    if (width >= 44 && needed(width) <= room) return { ...plain, mark, beside: true, text: width, rows: Math.max(mark, needed(width)) };
  }
  const text = Math.max(1, Math.min(TOUR_MEASURE.usual, columns - 4));
  const words = needed(text);
  if (text >= 24 && words <= room) {
    const mark = [9, 7, 5].find((rows) => words + rows + 1 <= room) ?? 0;
    return { ...plain, mark, beside: false, text, rows: words + (mark > 0 ? mark + 1 : 0) };
  }
  const wide = Math.min(TOUR_MEASURE.tight, columns - 4);
  const few = longest(Math.max(1, wide), wide) + 1;
  const foot = [4, 3, 2].find((rows) => few + rows <= height);
  if (wide >= 24 && foot) return { mark: 0, beside: false, text: wide, rows: few, foot, tight: true, readable: true };
  return { ...plain, mark: 0, beside: false, text, rows: Math.max(1, Math.min(room, rows(TOUR_TOO_SMALL, text))), readable: false };
}

/** One segment per page, the ones already read filled in. */
export function tourProgress(index: number, count: number, width: number, glyphMode: TerminalGlyphMode): ChromeSpan[] {
  const segment = Math.max(1, Math.min(5, Math.floor((width + 1) / Math.max(1, count)) - 1));
  const [read, unread] = glyphMode === "ascii" ? ["=", "-"] : ["━", "─"];
  return Array.from({ length: count }, (_, page): ChromeSpan => (page <= index
    ? { text: `${read.repeat(segment)} `, ink: "accent" }
    : { text: `${unread.repeat(segment)} `, ink: "border" }));
}

/** What the keys do on a page, in the notation of the status line. */
export function tourKeys(index: number, count: number): string {
  const last = index >= count - 1;
  return [
    last ? "Space name and portrait" : "Space next",
    ...(index > 0 ? ["← back"] : []),
    last ? "Esc start asking" : "Esc skip",
  ].join(" · ");
}

export function tuiOnboardingActionForKey(key: TuiOnboardingKey): TuiOnboardingAction {
  if (key.ctrl || key.meta) return null;
  const name = key.name.toLowerCase();
  if (name === " " || name === "space" || name === "return" || name === "enter" || name === "right" || name === "pagedown") return "next";
  if (name === "backspace" || name === "left" || name === "pageup") return "back";
  if (name === "escape" || name === "s") return "skip";
  return null;
}

export function navigateTuiOnboarding(
  pageIndex: number,
  action: Exclude<TuiOnboardingAction, null>,
  pageCount = tuiOnboardingPages().length,
): TuiOnboardingNavigation {
  const lastIndex = Math.max(0, pageCount - 1);
  const current = Math.min(lastIndex, Math.max(0, Math.floor(pageIndex)));
  if (action === "skip") return { pageIndex: current, outcome: "skipped" };
  if (action === "back") return { pageIndex: Math.max(0, current - 1), outcome: "active" };
  if (current >= lastIndex) return { pageIndex: lastIndex, outcome: "completed" };
  return { pageIndex: current + 1, outcome: "active" };
}

export function onboardingStatePath(cwd: string): string {
  return join(stateDir(cwd), "tui-onboarding.json");
}

export async function loadTuiOnboardingState(cwd: string): Promise<TuiOnboardingState> {
  try {
    const parsed = JSON.parse(await readFile(onboardingStatePath(cwd), "utf8")) as Partial<TuiOnboardingState>;
    return {
      schemaVersion: 1,
      ...(typeof parsed.completedAt === "string" ? { completedAt: parsed.completedAt } : {}),
      ...(typeof parsed.lastSeenVersion === "string" ? { lastSeenVersion: parsed.lastSeenVersion } : {}),
    };
  } catch {
    return { schemaVersion: 1 };
  }
}

export async function markTuiOnboardingSeen(cwd: string, version?: string): Promise<void> {
  const path = onboardingStatePath(cwd);
  await mkdir(stateDir(cwd), { recursive: true });
  await writeFile(path, `${JSON.stringify({
    schemaVersion: 1,
    completedAt: new Date().toISOString(),
    ...(version ? { lastSeenVersion: version } : {}),
  }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

export async function resetTuiOnboarding(cwd: string): Promise<void> {
  await rm(onboardingStatePath(cwd), { force: true });
}

/** First useful launch only: a saved session proves the shell has already been used. */
export function shouldShowTuiOnboarding(
  state: TuiOnboardingState,
  options: TuiOnboardingOptions = {},
): boolean {
  if (options.hasSavedSession) return false;
  if (options.version && state.lastSeenVersion === options.version) return false;
  return !state.completedAt;
}

export async function hasOnboardingState(cwd: string): Promise<boolean> {
  try {
    await access(onboardingStatePath(cwd));
    return true;
  } catch {
    return false;
  }
}
