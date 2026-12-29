/**
 * Renderable tree for the OpenTUI host. `createTuiShell` builds and mounts it
 * from a theme; it owns construction only, never behaviour or state.
 *
 *   shell   the terminal, side by side: [side panel when open] desk; dialogs
 *           lie over both, and stand clear of the panel
 *   desk    holds the page
 *   page    one column every surface spans, hung from the edges in `../page.ts`:
 *           header, then one of tour, home or workspace, then composer, status;
 *           celebrations play on a layer over all but the header
 *
 * To add a surface that fills the page (a course, a codebase to study), build it
 * the way `home-screen.ts` is built: a class that owns its renderables under one
 * `root`, lays itself out from a `TuiPage`, and reports choices through a
 * callback. Mount its root here beside `home`, let `HostView.showSurface` decide
 * when it is up, and put what its choices do in a flow under `flows/`. Nothing
 * else in the host needs to know about it.
 */
import { BoxRenderable, InputRenderable, TextRenderable, type CliRenderer, type ScrollBoxRenderable } from "@opentui/core";
import { ActivitySignalRenderable } from "../activity-signal.js";
import { CelebrationLayer } from "../celebration-layer.js";
import type { MotionScheduler } from "../motion/scheduler.js";
import { COMPOSER_ROWS, PAGE_WORDS } from "../page.js";
import { SacredTranscriptRenderable } from "../sacred-transcript.js";
import { HomeScreen } from "./home-screen.js";
import { createScrollBox } from "./scroll-box.js";
import { markdownSyntaxStyle, type TuiTheme } from "./theme.js";
import { TourScreen } from "./tour-screen.js";

export interface TuiShell {
  shell: BoxRenderable;
  desk: BoxRenderable;
  page: BoxRenderable;
  header: TextRenderable;
  tour: TourScreen;
  home: HomeScreen;
  workspace: BoxRenderable;
  scroll: ScrollBoxRenderable;
  transcript: SacredTranscriptRenderable;
  composer: BoxRenderable;
  inputFrame: BoxRenderable;
  inputPrompt: TextRenderable;
  input: InputRenderable;
  signal: ActivitySignalRenderable;
  status: TextRenderable;
  celebration: CelebrationLayer;
}

/** Build every renderable, wire the parent/child tree, and mount it on `renderer.root`. */
export function createTuiShell(renderer: CliRenderer, theme: TuiTheme, motion: MotionScheduler): TuiShell {
  const surface = theme.ground("surface");
  const id = "keating-open-tui";

  const shell = new BoxRenderable(renderer, { id, width: "100%", height: "100%", flexDirection: "row", backgroundColor: surface });
  const desk = new BoxRenderable(renderer, {
    id: `${id}-desk`, flexGrow: 1, flexShrink: 1, height: "100%", flexDirection: "column",
  });
  const page = new BoxRenderable(renderer, { id: `${id}-page`, width: "100%", height: "100%", flexDirection: "column" });

  const header = new TextRenderable(renderer, { id: `${id}-header`, content: "", height: 1, width: "100%", flexShrink: 0, wrapMode: "none" });
  const tour = new TourScreen(renderer, { theme, motion });
  const home = new HomeScreen(renderer, { theme, motion });

  const workspace = new BoxRenderable(renderer, {
    // Sized by what the page leaves over, never by how long the conversation is.
    id: `${id}-workspace`, flexGrow: 1, flexShrink: 1, flexBasis: 0, width: "100%", flexDirection: "row", visible: false,
  });
  const scroll = createScrollBox(renderer, theme, {
    id: `${id}-transcript-scroll`,
    flexGrow: 1,
    stickyScroll: true,
    stickyStart: "bottom",
    // A short conversation sits on the composer, the way it is read and
    // written, instead of hanging from the header over an empty pane.
    contentOptions: { justifyContent: "flex-end" },
  });
  const transcript = new SacredTranscriptRenderable(renderer, {
    id: `${id}-transcript`,
    entries: [],
    streaming: null,
    theme,
    width: Math.max(20, renderer.terminalWidth),
    syntaxStyle: markdownSyntaxStyle(theme),
  });

  // The signal lies over the frame, so the two share a box of the frame's size.
  const composer = new BoxRenderable(renderer, { id: `${id}-composer`, width: "100%", height: COMPOSER_ROWS, flexShrink: 0 });
  const inputFrame = new BoxRenderable(renderer, {
    id: `${id}-input-frame`,
    width: "100%",
    height: COMPOSER_ROWS,
    border: true,
    ...theme.frame,
    borderColor: theme.ink("border"),
    flexDirection: "row",
    // The frame's own edge is one cell; the words line up with every other line's.
    paddingLeft: PAGE_WORDS - 3,
    paddingRight: 1,
    alignItems: "center",
    gap: 1,
  });
  const inputPrompt = new TextRenderable(renderer, {
    id: `${id}-input-prompt`, content: theme.ascii ? ">" : "›", ...theme.type("accent"), width: 1, height: 1, flexShrink: 0,
  });
  const input = new InputRenderable(renderer, {
    id: `${id}-input`,
    flexGrow: 1,
    // OpenTUI stops at a thousand characters, which a pasted passage easily exceeds.
    maxLength: 100_000,
    placeholder: theme.ascii ? "Message Keating..." : "Message Keating…",
    textColor: theme.ink("text"),
    placeholderColor: theme.ink("muted"),
    backgroundColor: surface,
    focusedBackgroundColor: surface,
    focusedTextColor: theme.ink("text"),
    cursorColor: theme.ink("accent"),
  });
  const signal = new ActivitySignalRenderable(renderer, {
    id: `${id}-signal`, theme, motion, position: "absolute", top: 0, left: 0, width: "100%", height: COMPOSER_ROWS,
  });
  const status = new TextRenderable(renderer, { id: `${id}-status`, content: "", height: 1, width: "100%", flexShrink: 0, wrapMode: "none" });
  const celebration = new CelebrationLayer(renderer, { id: `${id}-celebration`, theme, motion });

  scroll.add(transcript);
  workspace.add(scroll);
  inputFrame.add(inputPrompt);
  inputFrame.add(input);
  composer.add(inputFrame);
  composer.add(signal);
  for (const part of [header, tour.root, home.root, workspace, composer, status, celebration]) page.add(part);
  desk.add(page);
  shell.add(desk);
  renderer.root.add(shell);

  return {
    shell, desk, page, header, tour, home, workspace, scroll, transcript, composer, inputFrame, inputPrompt, input, signal, status, celebration,
  };
}
