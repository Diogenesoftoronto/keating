/**
 * Renderable tree for the OpenTUI host. `createTuiShell` builds and mounts it
 * from a theme; it owns construction only, never behaviour or state.
 *
 *   shell   the terminal, side by side: [side panel when open] desk; dialogs
 *           lie over both, and stand clear of the panel
 *   desk    holds the page
 *   page    one column every surface spans, hung from the edges in `../page.ts`:
 *           header, then one of tour, home, codebase or workspace, then composer,
 *           status;
 *           celebrations play on a layer over all but the header
 *
 * To add a surface that fills the page, build it the way `home-screen.ts` or, for
 * one page after another, `codebase-screen.ts` is built: a class that owns its renderables under one
 * `root`, lays itself out from a `TuiPage`, and reports choices through a
 * callback. Mount its root here beside `home`, let `HostView.showSurface` decide
 * when it is up, and put what its choices do in a flow under `flows/`. Start a
 * flow with `inBackground`, because the learner may leave while it is at work.
 * To put it in the palette and behind a slash, add a row to `TUI_COMMANDS` and
 * a case to `runCommand`. Nothing else in the host needs to know about it.
 */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import { CelebrationLayer } from "../celebration-layer.js";
import type { MotionScheduler } from "../motion/scheduler.js";
import { PAGE_MARGIN } from "../page.js";
import { SacredTranscriptRenderable } from "../sacred-transcript.js";
import { CodebaseScreen } from "./codebase-screen.js";
import { createComposerFrame, type ComposerFrame } from "./composer-frame.js";
import { HomeScreen } from "./home-screen.js";
import { BelowMark, ScrollPane } from "./scroll-pane.js";
import { markdownSyntaxStyle, type TuiTheme } from "./theme.js";
import { TourScreen } from "./tour-screen.js";

export interface TuiShell extends ComposerFrame {
  shell: BoxRenderable;
  desk: BoxRenderable;
  page: BoxRenderable;
  header: TextRenderable;
  tour: TourScreen;
  home: HomeScreen;
  codebase: CodebaseScreen;
  workspace: BoxRenderable;
  scroll: ScrollPane;
  below: BelowMark;
  transcript: SacredTranscriptRenderable;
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
  const codebase = new CodebaseScreen(renderer, theme);

  const workspace = new BoxRenderable(renderer, {
    // Sized by what the page leaves over, never by how long the conversation is.
    id: `${id}-workspace`, flexGrow: 1, flexShrink: 1, flexBasis: 0, width: "100%", flexDirection: "row", visible: false,
  });
  const transcript = new SacredTranscriptRenderable(renderer, {
    id: `${id}-transcript`,
    entries: [],
    streaming: null,
    theme,
    width: Math.max(20, renderer.terminalWidth),
    syntaxStyle: markdownSyntaxStyle(theme),
  });
  const scroll = new ScrollPane(renderer, {
    id: `${id}-transcript-scroll`,
    theme,
    flexGrow: 1,
    stickyScroll: true,
    stickyStart: "bottom",
    // A short conversation sits on the composer, the way it is read and
    // written, instead of hanging from the header over an empty pane.
    contentOptions: { justifyContent: "flex-end" },
    blocks: () => transcript.blocks(),
  });
  // On the blank row above the composer, where there is one.
  const below = new BelowMark(renderer, theme, scroll, { id: `${id}-below`, right: PAGE_MARGIN });

  const composerFrame = createComposerFrame(renderer, theme, motion);
  const status = new TextRenderable(renderer, { id: `${id}-status`, content: "", height: 1, width: "100%", flexShrink: 0, wrapMode: "none" });
  const celebration = new CelebrationLayer(renderer, { id: `${id}-celebration`, theme, motion });

  scroll.add(transcript);
  workspace.add(scroll);
  workspace.add(below);
  for (const part of [header, tour.root, home.root, codebase.root, workspace, composerFrame.composer, status, celebration]) page.add(part);
  desk.add(page);
  shell.add(desk);
  renderer.root.add(shell);

  return { shell, desk, page, header, tour, home, codebase, workspace, scroll, below, transcript, ...composerFrame, status, celebration };
}
