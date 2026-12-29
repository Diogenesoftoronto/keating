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
  const providerStatus = options.hasProvider === true
    ? "A configured provider is ready. Use :m or Ctrl+M to choose among authenticated models."
    : options.hasProvider === false
      ? "No provider was detected. Connect API-key or subscription providers directly from the model picker or `/settings`, including OpenAI Codex. For a five-minute, device-bound Not Organic capability, run `keating login`."
      : "Connect API-key or subscription providers directly from the model picker or `/settings`, including OpenAI Codex. Use `keating login` for hosted Not Organic inference.";
  return [
    {
      title: "Build understanding, not borrowed answers",
      body: [
        "Keating is a local-first hyperteacher. Ask questions, diagnose gaps, build lesson plans and maps, practise retrieval, review cards, and inspect the evidence behind your learning.",
        "Your sessions, learner history, and generated artifacts stay in this project's `.keating/` directory unless you explicitly export or share them.",
      ],
    },
    {
      title: "Connect a model safely",
      body: [
        providerStatus,
        "Provider secrets belong in Keating's dedicated login/configuration flows—not in the visible prompt. Not Organic capabilities expire after five minutes and do not store your password or a refresh token.",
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
      ],
    },
    {
      title: "Bring your own context",
      body: [
        "Reference a readable text file with `@path/to/file`; Keating previews and validates references before sending. Start a line with `!` only when you intentionally want to run a shell command.",
        "Tools can read/search and create teaching artifacts. This OpenTUI surface does not claim code mutation; `/shell` hands the exact session to the capable Pi surface when execution or source changes are needed.",
      ],
    },
    {
      title: "Open depth only when you need it",
      body: [
        "The main shell stays focused on the transcript and prompt. Ctrl+B reveals profile, activity, and session branches; Ctrl+P opens sessions, library, review, courses, models, settings, sharing, and setup.",
        "Use `/settings` for runtime queues and capability details, `/setup` for identity/provider defaults, and `/onboarding` to replay this tour.",
      ],
    },
    {
      title: "Extend the teacher deliberately",
      body: [
        "Keating runs on Pi prompts, skills, extensions, tools, and packages. Use `keating package recommended|add|remove` outside the TUI, then restart so Pi can sync the configured packages.",
        "Packages and process tools execute with local system access. Review third-party code before enabling it; inspect tool activity in the transcript and stop active work with Ctrl+X.",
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
        "Press Space to open Profile & setup. Choose the display name shown in the side panel, then use the built-in learner portrait, your initials, or a local PNG, JPEG, GIF, BMP, or TIFF image up to 5 MiB. Local images are read locally and never uploaded by setup.",
        "Change it later with `/setup`. From a terminal, use `keating profile --name=\"Ada Lovelace\" --image=./portrait.png`; `--learner` selects the built-in portrait and `--initials=AL` uses initials.",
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

const KEY_COLUMN = 10;

/** The whole page below its title: paragraphs, then the table of keys if it has one. */
export function tourText(page: TuiOnboardingPage): ChromeSpan[] {
  const paragraphs = page.body.flatMap((paragraph, index): ChromeSpan[] => [
    ...(index > 0 ? [{ text: "\n\n", ink: "text" } as const] : []), ...tourProse(paragraph),
  ]);
  const table = (page.keys ?? []).flatMap(([key, action], index): ChromeSpan[] => [
    { text: `${index === 0 ? "\n\n" : "\n"}${key.padEnd(KEY_COLUMN)}`, ink: "accent" }, { text: action, ink: "text" },
  ]);
  return [...paragraphs, ...table];
}

/** Lines the pages are set to. */
const TOUR_MEASURE = 58;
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
  /** False when the page cannot be read at this size and says so instead. */
  readonly readable: boolean;
}

/** Rows below the text: a blank one, the progress bar, another blank one, the keys. */
export const TOUR_FOOT = 4;

/** Fit the longest page, so nothing moves from one page to the next. */
export function tourLayout({ columns, height }: { columns: number; height: number }, pages: readonly TuiOnboardingPage[]): TourLayout {
  const rows = (text: string, width: number) => sacredWrapText(text, width).length;
  const longest = (width: number) => Math.max(...pages.map((page) => (
    rows(page.title, width) + rows(tourText(page).map((span) => span.text).join(""), width)
  )));
  const room = height - TOUR_FOOT;
  // The counter, and a blank row under the title.
  const needed = (width: number) => longest(width) + 2;
  for (const mark of [11, 9, 7]) {
    const width = Math.min(TOUR_MEASURE, columns - (mark * 2) - TOUR_GUTTER - 4);
    if (width >= 44 && needed(width) <= room) return { mark, beside: true, text: width, rows: Math.max(mark, needed(width)), readable: true };
  }
  const text = Math.max(1, Math.min(TOUR_MEASURE, columns - 4));
  const words = needed(text);
  if (text < 24 || words > room) return { mark: 0, beside: false, text, rows: Math.max(1, Math.min(room, rows(TOUR_TOO_SMALL, text))), readable: false };
  const mark = [9, 7, 5].find((rows) => words + rows + 1 <= room) ?? 0;
  return { mark, beside: false, text, rows: words + (mark > 0 ? mark + 1 : 0), readable: true };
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
    last ? "Space choose a name and portrait" : "Space next",
    ...(index > 0 ? ["← back"] : []),
    last ? "Esc start with a question" : "Esc skip",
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

/** Compact transcript summary retained for setup completion and non-tour surfaces. */
export function onboardingMarkdown(options: TuiOnboardingOptions = {}): string {
  const providerLine = options.hasProvider === false
    ? "3. **Inference** — connect Not Organic with **keating login**, or connect another provider directly from **/settings** or the model picker."
    : options.hasProvider === true
      ? "3. **Inference** — your configured provider is ready; choose its model."
      : "3. **Inference** — choose a connected provider and model.";
  return [
    "# Welcome to Keating",
    "",
    "A local-first teaching workspace where questions branch into sessions, evidence, study plans, and review.",
    "",
    "## One-minute setup",
    "",
    "1. **Name** — enter what Keating should call you.",
    "2. **Profile image** — use the built-in portrait, your initials, or a local image. The TUI reads it locally and never uploads it.",
    providerLine,
    "   Not Organic uses **keating login** for a five-minute, device-bound session.",
    "",
    "- Type a question and press **Enter**.",
    "- Use **@path/to/file** to attach a text file to your prompt; press **Tab** after `@` to browse project files.",
    "- Type **/** for commands, or **! command** for an explicit shell handoff.",
    "- Press **Ctrl+F** to search this transcript and **Ctrl+P** for the command palette.",
    "- Open **Courses** from the palette to continue a local course.",
    "",
    "Change your name or profile image later with **/setup**, or open **Profile** in the **Ctrl+B** side panel. The panel also holds the model, actions, and tree of forked sessions; **Ctrl+P** lists every command.",
  ].join("\n");
}

export async function hasOnboardingState(cwd: string): Promise<boolean> {
  try {
    await access(onboardingStatePath(cwd));
    return true;
  } catch {
    return false;
  }
}
