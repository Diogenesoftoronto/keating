/**
 * Painting for the OpenTUI host: which surface is up, the header, the
 * transcript, the composer's frame and the status line, laid out for the
 * terminal at hand. It is the only module that writes to the shell's
 * renderables on behalf of flows; flows call `HostView` methods instead of
 * touching widgets.
 *
 * Nothing here runs a loop. OpenTUI draws a frame when something changed, and
 * whatever moves is a track on the shared `MotionScheduler`.
 */
import { homedir } from "node:os";
import { CliRenderEvents, InputRenderableEvents, RenderableEvents, type CliRenderer } from "@opentui/core";
import { KEATING_VERSION } from "../../core/version.js";
import type { Celebration } from "../celebration.js";
import { headerSpans, placeName, sessionTitle, statusSpans } from "../chrome.js";
import { type VimInputAction, type VimState, editorModeLabel } from "../editor-mode.js";
import { isAside, type HomeFacts } from "../home.js";
import { tuiOnboardingPages } from "../onboarding.js";
import { COMPOSER_ROWS, sidePanelFits, sidePanelWidth, tuiPage, type TuiPage } from "../page.js";
import type { TuiPromptRecovery } from "../prompt-recovery.js";
import { NO_MODEL, type TranscriptEntry } from "../view-model.js";
import type { CodebaseScreen } from "./codebase-screen.js";
import type { TuiFocusArea } from "./interaction.js";
import type { TuiShell } from "./shell.js";
import { dispatchInteraction, type HostState } from "./state.js";
import { chromeText, type TuiTheme } from "./theme.js";
import { applyVimEdit } from "./vim-edit.js";

/** The composer surface flows use; the real `GrowingInput` satisfies it. */
export interface HostComposer {
  value: string;
  focus(): void;
  blur(): void;
}

/** The status line as plain words; `statusSpans` decides how much of it fits. */
export interface HostStatusLine {
  content: string;
}

export interface HostView {
  readonly composer: HostComposer;
  readonly status: HostStatusLine;
  /**
   * Add an entry and show it. One that `arrived` while the learner may have
   * been reading something else leaves them where they are.
   */
  appendEntry(entry: TranscriptEntry, arrived?: boolean): void;
  /** Repaint the transcript now, or with the next few tokens when `coalesce` is set. */
  renderTranscript(coalesce?: boolean): void;
  renderHeader(): void;
  /** Bring the composer's frame up to date with what Keating is doing. */
  renderActivity(): void;
  /** Make something of what the learner has just done, as soon as it would not be in the way. */
  celebrate(earned: Celebration): void;
  idleStatus(): string;
  /** True while the status line reads out a notice that the home screen has no other place for. */
  readsAside(): boolean;
  statusLine(hints: string): string;
  synchronizeFocusArea(next: TuiFocusArea): void;
  applyFocusArea(area: TuiFocusArea): void;
  setFocusArea(next: TuiFocusArea): void;
  paintVimMode(mode: VimState): void;
  setVimState(next: VimState): void;
  /** Apply a Vim normal-mode edit to the composer. */
  vimEdit(action: VimInputAction): void;
  renderOnboarding(): void;
  /** True while a page about a codebase is up and the composer is empty, so its keys are the page's. */
  studyHasKeys(): boolean;
  /** True while the home screen stands where the conversation will be. */
  atHome(): boolean;
  /** True while the home screen is up and the composer is empty, so its keys are the home screen's. */
  homeHasKeys(): boolean;
  /** Whether nothing has been begun yet: home is up, no dialog, and at most blanks in the composer. */
  untouched(): boolean;
  /** True once there is something to go back to in the transcript, whether or not it is on screen. */
  hasConversation(): boolean;
  /** The page about a codebase. */
  readonly codebase: CodebaseScreen;
  /** Put the page about a codebase up in place of what is there, or take it down again. */
  setStudying(up: boolean): void;
  /** Tell the home screen something more about the learner. */
  learnHome(facts: Partial<HomeFacts>): void;
  /** A command has run: if the home screen is up, have it look again at what there is to do. */
  recheckHome(): void;
  moveHomeSelection(direction: -1 | 1): void;
  chooseHomeSelection(): void;
  updateResponsiveLayout(): void;
  /** Lay everything out again and, unless something else is using the status line, say what the keys do. */
  updateHints(): void;
  /** A dialog opened or the last one closed: the page steps back, or takes over again. */
  modalChanged(): void;
  refreshSidebarIdentity(): void;
  refreshSidebarActivity(): void;
  /** Scroll the transcript to entry `index` of the committed entries, or to where one of `phrases` stands in it. */
  revealEntry(index: number, phrases?: readonly string[]): void;
  /** Go half a page up or down the transcript. */
  scrollTranscript(direction: -1 | 1): void;
  /** Go to the end of the transcript, and along with what is added there. */
  followTranscript(): void;
}

export interface HostViewDeps {
  renderer: CliRenderer;
  theme: TuiTheme;
  parts: TuiShell;
  state: HostState;
  cwd: string;
  /** Source of the `^R retry` hint. */
  promptRecovery: Pick<TuiPromptRecovery, "draft">;
}

/**
 * Re-parsing the transcript on every token is the expensive part of streaming,
 * so tokens that arrive within this many milliseconds share one repaint.
 */
const STREAM_REPAINT_MS = 40;

export function createHostView(deps: HostViewDeps): HostView {
  const { renderer, theme, parts, state, cwd, promptRecovery } = deps;
  const { page, header, tour, home, codebase, workspace, scroll, below, transcript, composer, inputFrame, inputPrompt, input, signal, celebration } = parts;
  const { marks } = theme.profile;
  const place = placeName(cwd, homedir());
  let layout: TuiPage = tuiPage(renderer.terminalWidth, renderer.terminalHeight);
  let statusText = "";
  let aside: string | null = null;
  /** The window has the desktop's focus, as far as the terminal has said. */
  let windowFocused = true;

  const paintStatus = () => {
    parts.status.content = chromeText(theme, statusSpans(statusText, layout.columns, theme.profile.design.glyphMode));
  };
  const status: HostStatusLine = {
    get content() { return statusText; },
    set content(text: string) {
      statusText = text;
      paintStatus();
    },
  };

  const touring = () => state.interaction.onboarding.active;
  const nothingSaid = () => state.streaming === null && state.entries.every(isAside);
  const studying = () => !touring() && state.studying;
  const atHome = () => !touring() && !state.studying && nothingSaid();
  const readsAside = () => (atHome() || studying()) && statusText === aside;
  const untouched = () => atHome() && state.interaction.modal === null && state.interaction.focusArea === "composer" && input.value.trim() === "";
  const homeHasKeys = () => untouched() && input.value === "";
  const studyHasKeys = () => studying() && state.interaction.modal === null && state.interaction.focusArea === "composer" && input.value === "";

  // --- which surface is up ----------------------------------------------------
  const showSurface = () => {
    const resting = atHome();
    tour.root.visible = touring();
    home.visible = resting;
    codebase.visible = studying();
    workspace.visible = !touring() && !studying() && !resting;
    header.visible = !touring() && layout.header > 0;
    composer.visible = !touring();
    parts.status.visible = !touring();
    home.armed = homeHasKeys();
    codebase.armed = studyHasKeys();
    home.stage.watched = resting && windowFocused && state.interaction.modal === null;
  };

  // --- header, status, activity -------------------------------------------------
  const renderHeader = () => {
    const resting = atHome();
    const { model } = state.headerState;
    if (model !== "") home.learn({ hasModel: model !== NO_MODEL });
    header.content = chromeText(theme, headerSpans({
      title: studying() ? state.study?.title ?? "" : resting ? place : state.headerLabel || sessionTitle(state.headerState.session, state.entries),
      model,
      thinking: state.headerState.thinking,
      mark: !resting,
    }, layout.columns, theme.profile.design.glyphMode));
  };
  const statusLine = (hints: string) => {
    // Emacs is the default and goes unsaid; Vim states earn their place.
    const mode = state.editorMode === "vim" ? `${editorModeLabel(state.editorMode, state.interaction.vimState)} · ` : "";
    return `${mode}${hints}`;
  };
  /** The idle hints as last given out: a status line that still says so is showing them. */
  let hintsShown = "";
  const idleStatus = () => {
    if (studying()) return hintsShown = statusLine((input.value === ""
      ? [...codebase.hints(), nothingSaid() ? ":p commands" : `^G conversation${state.study?.isAtStake ? ", which counts as help" : ""}`]
      : [state.study?.askHint() ?? "↵ ask", "^J new line", "^P commands"]).join(" · "));
    if (state.starting && state.heldActivity === null && !atHome()) return hintsShown = statusLine("Starting the tutor… · :p commands");
    const actions = state.activeUiControls.filter(({ aside }) => !aside).length;
    return hintsShown = statusLine([
      ...(promptRecovery.draft === null ? [] : ["^R retry"]),
      ...(state.activeUiDocument && actions > 0 ? [`^U ${actions} action${actions === 1 ? "" : "s"}`] : []),
      ...(homeHasKeys() ? ["↑/↓ choose", "↵ open"] : []),
      ...(state.study && input.value === "" ? ["^G codebase"] : []),
      // A colon only calls a command while there is nothing in front of it.
      ...(input.value === "" ? [":p commands", ":m model", ":s sessions", ...(atHome() ? [] : [":n new"])] : [state.study?.isAtStake ? state.study.askHint() : "↵ ask", "^J new line", "@ attach a file", "^P commands"]),
      "^B panel",
      ...(atHome() ? [] : ["PgUp earlier"]),
    ].join(" · "));
  };
  const renderActivity = () => {
    signal.activity = touring() ? null : state.busy ? state.activity : state.heldActivity;
    // An answer that starts to arrive has the page to itself.
    if (state.streaming !== null && celebration.inTheWay) celebration.cut();
    paintComposer();
    celebrateNext();
  };
  const paintComposer = () => {
    const focused = state.interaction.focusArea === "composer" && state.interaction.modal === null;
    // While the signal runs, the frame underneath steps back and lets it show.
    inputFrame.borderColor = theme.ink(focused && signal.activity === null && !celebration.playing ? "border" : "rule");
    const { fg, attributes } = theme.type(focused ? "accent" : "muted");
    inputPrompt.fg = fg;
    inputPrompt.attributes = attributes;
    scroll.thumbInk = state.interaction.focusArea === "transcript" ? "accent" : "border";
  };

  // --- celebrations -----------------------------------------------------------------
  const earned: Celebration[] = [];
  /** Play what has been earned: one at a time, and not over a dialog or an answer that is still arriving. */
  const celebrateNext = () => {
    if (celebration.playing || touring() || state.streaming !== null || state.interaction.modal !== null) return;
    const next = earned.shift();
    if (!next) return;
    // The two share the frame, so what Keating is doing waits its turn.
    signal.visible = false;
    if (atHome()) home.stage.turn();
    celebration.play(next, () => {
      signal.visible = true;
      renderActivity();
    });
    paintComposer();
  };
  const celebrate = (next: Celebration) => {
    earned.push(next);
    celebrateNext();
  };

  // --- focus ----------------------------------------------------------------------
  const synchronizeFocusArea = (next: TuiFocusArea) => {
    dispatchInteraction(state, { type: "focus-observed", area: next });
    paintComposer();
    home.armed = homeHasKeys();
    codebase.armed = studyHasKeys();
    if (next === "composer") {
      if (!state.busy && !readsAside()) status.content = idleStatus();
    } else if (next === "transcript") {
      status.content = statusLine(`↑/↓ scroll · End newest · ^F search · tab ${state.sidebar?.visible ? "panel" : "composer"}`);
    } else {
      status.content = statusLine("↵ open · tab next · esc back");
    }
  };
  /** Blur everything, focus the renderable behind `area`, then repaint the hints. */
  const applyFocusArea = (area: TuiFocusArea) => {
    if (area === "sidebar") {
      state.sidebar?.focusNavigation();
    } else {
      state.sidebar?.navigationSelect.blur();
      state.sidebar?.sessionSelect.blur();
      state.sidebar?.resizeHandle.blur();
      if (area === "composer") input.focus();
      else scroll.focus();
    }
    synchronizeFocusArea(area);
  };
  const setFocusArea = (next: TuiFocusArea) => {
    // A focus request always resolves to one focus-apply for the area it settled on.
    const { state: resolved } = dispatchInteraction(state, {
      type: "focus-request",
      area: next,
      sidebarVisible: state.sidebar?.visible === true,
      transcriptVisible: !atHome() && !studying(),
    });
    applyFocusArea(resolved.focusArea);
  };
  input.on(RenderableEvents.FOCUSED, () => {
    if (state.interaction.modal === null) synchronizeFocusArea("composer");
  });
  scroll.on(RenderableEvents.FOCUSED, () => {
    if (state.interaction.modal === null) synchronizeFocusArea("transcript");
  });
  input.on(InputRenderableEvents.INPUT, () => {
    home.armed = homeHasKeys();
    codebase.armed = studyHasKeys();
    home.stage.hurry();
    home.stage.stir();
    earned.length = 0;
    celebration.cut();
    // A failure stands until the learner does something about it.
    if (state.heldActivity?.phase === "error") {
      state.heldActivity = null;
      renderActivity();
    }
  });
  const paintVimMode = (mode: VimState) => {
    input.cursorStyle = { style: mode === "normal" ? "block" : "line", blinking: true };
    if (state.interaction.focusArea === "composer" && !state.busy) status.content = idleStatus();
  };
  const setVimState = (next: VimState) => {
    dispatchInteraction(state, { type: "vim-mode", mode: next });
    paintVimMode(next);
  };

  // --- side panel --------------------------------------------------------------------
  const refreshSidebarIdentity = () => {
    // The model already sits in the header; the panel only names the learner.
    state.sidebar?.setIdentity(state.tuiProfile.displayName);
  };
  const refreshSidebarActivity = () => {
    // Conversation turns are already on screen; Recent lists what happened around them.
    state.sidebar?.setActivity(state.entries
      .filter((entry) => entry.kind !== "user" && entry.kind !== "assistant")
      .slice(-3)
      .reverse()
      .map((entry) => ({ mark: marks[entry.kind], label: entry.title || entry.kind })));
  };

  // --- transcript ----------------------------------------------------------------------
  let repaint: ReturnType<typeof setTimeout> | null = null;
  const paintTranscript = () => {
    if (repaint !== null) clearTimeout(repaint);
    repaint = null;
    const wasAtHome = home.visible;
    transcript.reconcile(state.entries, state.streaming, layout.columns);
    refreshSidebarActivity();
    showSurface();
    if (wasAtHome !== home.visible) {
      renderHeader();
      if (home.visible && state.interaction.focusArea === "transcript" && state.interaction.modal === null) setFocusArea("composer");
      // The home screen's keys come and go with it.
      if (statusText === hintsShown && !state.busy && state.interaction.modal === null) status.content = idleStatus();
    }
    if (state.streaming !== null) below.added();
  };
  const renderTranscript = (coalesce = false) => {
    if (!coalesce) paintTranscript();
    else repaint ??= setTimeout(paintTranscript, STREAM_REPAINT_MS);
  };
  const appendEntry = (entry: TranscriptEntry, arrived = false) => {
    state.entries.push(entry);
    // What the learner has just asked for is printed in the conversation, so that is where they go to see it.
    if (state.studying && !arrived && !isAside(entry)) state.studying = false;
    if (arrived) below.added();
    else scroll.toEnd();
    renderTranscript();
    renderHeader();
    if (atHome() || (studying() && isAside(entry))) status.content = aside = [entry.title, entry.body.trim()].filter(Boolean).join(" · ");
  };
  const revealEntry = (index: number, phrases: readonly string[] = []) => {
    const { id } = state.entries[index]!;
    const entry = transcript.getEntryRenderable(id);
    if (entry) scroll.reveal(entry, transcript.lineOf(id, phrases));
  };

  // --- tour --------------------------------------------------------------------------------
  const renderOnboarding = () => {
    const { active, pageIndex } = state.interaction.onboarding;
    if (active) {
      const pages = tuiOnboardingPages({ version: KEATING_VERSION, hasProvider: state.firstRunHasProvider });
      tour.show(pages, pageIndex, { columns: layout.columns, height: renderer.terminalHeight - (2 * layout.margin) });
    } else {
      tour.hide();
    }
    showSurface();
    renderHeader();
    renderActivity();
  };

  // --- layout --------------------------------------------------------------------------------
  /** Celebrations play down to the composer's upper edge, wherever a long question has pushed it. */
  const fitCelebration = () => {
    celebration.height = layout.rows + layout.rest + 1 - Math.max(0, composer.height - COMPOSER_ROWS);
  };
  composer.on("resize", fitCelebration);
  const updateResponsiveLayout = () => {
    const { terminalWidth: width, terminalHeight: height } = renderer;
    const showSidebar = sidePanelFits(width, height) && state.sidebarExpanded;
    state.sidebar?.setVisible(showSidebar);
    if (!showSidebar && state.interaction.focusArea === "sidebar") setFocusArea("composer");
    if (!state.sidebarWasResized) state.sidebarWidth = sidePanelWidth(width);
    if (state.sidebar) state.sidebarWidth = state.sidebar.setWidth(state.sidebarWidth);
    layout = tuiPage(width, height, showSidebar ? state.sidebarWidth : 0);
    page.marginLeft = layout.left;
    page.width = layout.columns;
    page.paddingTop = layout.margin;
    page.paddingBottom = layout.margin;
    state.sidebar?.setMargin(layout.margin);
    header.marginBottom = Math.max(0, layout.header - 1);
    composer.marginTop = layout.rest;
    below.visible = layout.rest > 0;
    celebration.top = layout.margin + layout.header;
    fitCelebration();
    input.rows = layout.lines;
    home.setPage(layout);
    codebase.setPage(layout);
    renderOnboarding();
    renderTranscript();
    status.content = statusText || idleStatus();
  };
  const modalChanged = () => {
    showSurface();
    paintComposer();
    // A dialog prints its own keys; the ones down here would not work.
    if (state.interaction.modal === null) paintStatus();
    else parts.status.content = "";
    celebrateNext();
  };
  const updateHints = () => {
    updateResponsiveLayout();
    if (!state.busy && state.interaction.modal === null) status.content = idleStatus();
  };
  const setStudying = (up: boolean) => {
    if (state.studying === up) return;
    state.studying = up;
    // What the tutor has said comes into view, and may well be about the question that is waiting.
    if (!up && !nothingSaid()) state.study?.asked();
    if (up && state.interaction.focusArea !== "composer" && state.interaction.modal === null) setFocusArea("composer");
    paintTranscript();
    renderHeader();
    if (!state.busy || up) status.content = idleStatus();
    // Home has been away, and what there is to do may be something else by now.
    if (!up && atHome()) home.recheck();
  };
  codebase.onChange = () => {
    if (!studying()) return;
    renderHeader();
    if (state.interaction.modal === null && !readsAside()) status.content = idleStatus();
  };
  updateHints();
  renderer.on(CliRenderEvents.RESIZE, updateHints);
  renderer.on(CliRenderEvents.FOCUS, () => { windowFocused = true; showSurface(); });
  renderer.on(CliRenderEvents.BLUR, () => { windowFocused = false; showSurface(); });
  renderer.on(CliRenderEvents.DESTROY, () => { state.study?.end(); if (repaint !== null) clearTimeout(repaint); });

  return {
    composer: input,
    status,
    appendEntry, renderTranscript, renderHeader, renderActivity, celebrate, idleStatus, statusLine,
    synchronizeFocusArea, applyFocusArea, setFocusArea, paintVimMode, setVimState,
    vimEdit: (action) => applyVimEdit(input, action),
    renderOnboarding, updateResponsiveLayout, updateHints, modalChanged,
    atHome, homeHasKeys, studyHasKeys, untouched, readsAside, hasConversation: () => !nothingSaid(), codebase, setStudying,
    learnHome: (facts) => home.learn(facts),
    recheckHome: () => home.recheck(),
    moveHomeSelection(direction) {
      if (readsAside()) status.content = idleStatus();
      home.move(direction);
      home.stage.stir();
    },
    chooseHomeSelection: () => home.choose(),
    refreshSidebarIdentity, refreshSidebarActivity, revealEntry,
    scrollTranscript: (direction) => scroll.scrollBy(direction / 2, "viewport"),
    followTranscript: () => scroll.toEnd(),
  };
}
