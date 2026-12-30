/**
 * What the interface says about itself: the header and the status line, laid
 * out as coloured spans. Pure text; `chromeText` in `host/theme.ts` hands the
 * spans to OpenTUI.
 */
import { activityNote, formatElapsed, type Activity } from "./activity.js";
import { headerMark } from "./brand/logo.js";
import type { TerminalGlyphMode } from "./design-contract.js";
import { signalInk } from "./motion/signal.js";
import { PAGE_GLYPH, PAGE_MARGIN, PAGE_WORDS } from "./page.js";
import type { TuiColorRole } from "./palette.js";
import { asciiText, sacredTextWidth, sacredTruncateText, sacredWrapText } from "./sacred.js";
import { NO_MODEL, type TranscriptEntry } from "./view-model.js";

/** A run of words in one colour role. */
export interface ChromeSpan {
  readonly text: string;
  readonly ink: TuiColorRole;
  readonly bold?: boolean;
}

export function spansWidth(spans: readonly ChromeSpan[]): number {
  return spans.reduce((width, span) => width + sacredTextWidth(span.text), 0);
}

/** Spans in the glyphs this terminal can draw. */
export function spansFor(glyphMode: TerminalGlyphMode, spans: readonly ChromeSpan[]): ChromeSpan[] {
  return glyphMode === "ascii" ? spans.map((span) => ({ ...span, text: asciiText(span.text) })) : [...spans];
}

/** Spans broken into lines of at most `width` cells, and only at spaces: a path or a flag stays in one piece. */
export function wrapSpans(spans: readonly ChromeSpan[], width: number): ChromeSpan[] {
  const text = spans.map((span) => span.text).join("");
  const wrapped: ChromeSpan[] = [];
  let end = 0;
  sacredWrapText(text, width).forEach((line, index) => {
    // The spaces a line was broken at belong to neither of its halves.
    const from = text.indexOf(line, end);
    end = from + line.length;
    if (index > 0) wrapped.push({ text: "\n", ink: "text" });
    let start = 0;
    for (const span of spans) {
      const piece = span.text.slice(Math.max(0, from - start), Math.max(0, end - start));
      if (piece) wrapped.push({ ...span, text: piece });
      start += span.text.length;
    }
  });
  return wrapped;
}

// --- header -------------------------------------------------------------------

const PI_SESSION_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f-]{8,}$/i;

/**
 * What to call the open session: its name, else the question it began with.
 * Pi names unnamed sessions after a timestamp and a UUID; that is storage, not
 * a title.
 */
export function sessionTitle(session: string, entries: readonly TranscriptEntry[]): string {
  const name = session.trim();
  if (name && name !== "new session" && !PI_SESSION_FILE.test(name)) return name;
  const question = entries.find((entry) => entry.kind === "user")?.body.replace(/\s+/g, " ").trim();
  return question || "New session";
}

/** Where on disk this is, the way a shell prompt would say it; the end of a long path matters most. */
export function placeName(cwd: string, home: string, room = 44): string {
  const short = home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd;
  if (sacredTextWidth(short) <= room) return short;
  const parts = short.split("/");
  while (parts.length > 1 && sacredTextWidth(parts.join("/")) > room - 2) parts.shift();
  return `…/${parts.join("/")}`;
}

export interface HeaderFacts {
  /** What the session is about, or on the home screen where it would be saved. */
  readonly title: string;
  /** `provider/model`, or empty while the tutor is still starting. */
  readonly model: string;
  readonly thinking: string;
  /** False on the home screen, which draws the mark itself, large. */
  readonly mark: boolean;
}

/** The facts on the right of the header, richest first; the first that leaves the title room is used. */
function headerFacts({ model, thinking }: HeaderFacts): ChromeSpan[][] {
  if (!model) return [[{ text: "starting…", ink: "muted" }], []];
  if (model === NO_MODEL) return [[{ text: "no model yet · :m connects one", ink: "warning" }], [{ text: "no model", ink: "warning" }], []];
  const slash = model.indexOf("/");
  const provider: ChromeSpan[] = slash > 0 ? [{ text: model.slice(0, slash + 1), ink: "border" }] : [];
  const name: ChromeSpan = { text: model.slice(slash + 1), ink: "muted" };
  // A thinking level of "off" is the default and goes unsaid.
  const level: ChromeSpan[] = thinking && thinking !== "off" ? [{ text: ` · ${thinking}`, ink: "muted" }] : [];
  return [[...provider, name, ...level], [name, ...level], [name], []];
}

/** One line: the mark and what this session is about, then the model that is answering. */
export function headerSpans(facts: HeaderFacts, columns: number, glyphMode: TerminalGlyphMode): ChromeSpan[] {
  const room = Math.max(1, columns - PAGE_WORDS - PAGE_MARGIN);
  const titleWidth = sacredTextWidth(facts.title);
  const right = headerFacts(facts)
    .map((spans) => spansFor(glyphMode, spans))
    .find((spans) => spans.length === 0 || spansWidth(spans) + Math.min(titleWidth, 24) + 3 <= room) ?? [];
  const rightWidth = spansWidth(right);
  const title = sacredTruncateText(facts.title, rightWidth > 0 ? room - rightWidth - 3 : room, glyphMode);
  const mark = facts.mark ? headerMark(glyphMode) : "";
  const markWidth = sacredTextWidth(mark);
  return [
    // The mark ends where a turn's glyph does, one cell before the words.
    { text: `${" ".repeat(PAGE_GLYPH + 1 - markWidth)}${mark}${" ".repeat(PAGE_WORDS - PAGE_GLYPH - 1)}`, ink: "accent" },
    { text: title, ink: facts.mark ? "text" : "muted" },
    ...(rightWidth > 0 ? [{ text: " ".repeat(room - sacredTextWidth(title) - rightWidth), ink: "text" } as const, ...right] : []),
  ];
}

// --- composer frame -----------------------------------------------------------

export interface ActivityCaption {
  /** The state, starting at the page's words. Opens and closes with a blank cell that parts it from the line. */
  readonly state: readonly ChromeSpan[];
  /** How long the turn has taken, against the right corner. Empty where time says nothing. */
  readonly clock: readonly ChromeSpan[];
}

/**
 * What the composer's upper edge says about the work in hand. The note goes
 * first where there is no room, then the clock, then the end of the label.
 */
export function activityCaption(activity: Activity, elapsed: number, columns: number, glyphMode: TerminalGlyphMode): ActivityCaption {
  // Two cells of line and a corner stay visible at the right end.
  const room = columns - PAGE_WORDS - 4;
  const held = activity.phase === "waiting" || activity.phase === "error";
  const time = held ? "" : ` ${formatElapsed(elapsed)} `;
  const label = sacredTruncateText(activity.label, Math.max(1, room), glyphMode);
  const labelWidth = sacredTextWidth(label);
  const clock: ChromeSpan[] = time && labelWidth + time.length + 2 <= room ? [{ text: time, ink: "muted" }] : [];
  const left = room - labelWidth - (clock.length > 0 ? time.length + 2 : 0);
  const note = activityNote(activity, elapsed);
  // Half a note is worth reading; a few letters of one are not.
  const noted = note && left >= Math.min(sacredTextWidth(note), 12) + 3
    ? spansFor(glyphMode, [{ text: ` · ${sacredTruncateText(note, left - 3, glyphMode)}`, ink: "muted" }])
    : [];
  return {
    state: [{ text: ` ${label}`, ink: signalInk(activity.phase), bold: true }, ...noted, { text: " ", ink: "muted" }],
    clock,
  };
}

// --- status line --------------------------------------------------------------

/** What a hint opens with when it names a key, a leader command or a slash command. */
const KEY = /^(?:\^[A-Z]|:[a-z]|\/[a-z][\w-]*|(?:Ctrl|Shift)\+[\w↑↓]+|Enter|Tab|Esc|Space|End|tab|esc|↵|←|@|↑\/↓|←\/→|→|PgUp(?:\/PgDn)?|Backspace\/←|S\/Esc)(?=\s|$)/;
const HINT_GAP = "   ";

/**
 * A status line reads "key action · key action", or a sentence followed by
 * keys. Keys stand out, their labels sit back, and hints that do not fit are
 * dropped from the end rather than cut in half.
 */
export function statusSpans(text: string, columns: number, glyphMode: TerminalGlyphMode): ChromeSpan[] {
  const room = Math.max(1, columns - PAGE_GLYPH - PAGE_MARGIN);
  const spans: ChromeSpan[] = [{ text: " ".repeat(PAGE_GLYPH), ink: "muted" }];
  let used = 0;
  for (const [index, segment] of text.split(/\s+·\s+/).filter(Boolean).entries()) {
    const key = KEY.exec(segment)?.[0] ?? "";
    const hint = spansFor(glyphMode, key
      ? [{ text: key, ink: "accent" }, { text: segment.slice(key.length), ink: "muted" }]
      : [{ text: segment, ink: index === 0 ? "text" : "muted" }]);
    const gap = index === 0 ? 0 : HINT_GAP.length;
    if (used + gap + spansWidth(hint) > room) {
      if (index === 0) spans.push({ text: sacredTruncateText(segment, room, glyphMode), ink: "text" });
      break;
    }
    if (gap > 0) spans.push({ text: HINT_GAP, ink: "muted" });
    spans.push(...hint);
    used += gap + spansWidth(hint);
  }
  return spans;
}
