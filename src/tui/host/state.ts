/**
 * Mutable state shared by the OpenTUI host's view, surface and flows.
 *
 * One plain record replaces the pile of `let` bindings that used to close
 * over `launchOpenTui`. Flows read and write it through `HostContext.state`;
 * the keyboard reducer's own state lives in `state.interaction` and is only
 * advanced by `dispatchInteraction`.
 */
import type { UiDocument } from "../learner-contracts.js";
import type { UiDocumentControl } from "../host-controller.js";
import type { ComposerCommand } from "../composer.js";
import { THINKING, type Activity } from "../activity.js";
import { studyDaysCelebration, type Celebration } from "../celebration.js";
import { dayKey } from "../home.js";
import type { SacredSidebar } from "../sacred-sidebar.js";
import type { TuiProfile } from "../profile.js";
import type { OpenTuiExitResult } from "../shell-handoff.js";
import type { tuiSessionTreeRows } from "../session-browser.js";
import { sidePanelWidth } from "../page.js";
import { EMPTY_HEADER_STATE, type TranscriptEntry, type TuiHeaderState } from "../view-model.js";
import type { TuiDebugEvent } from "../debug.js";
import type { Study } from "./flows/codebase.js";
import type { TuiEditorMode } from "../editor-mode.js";
import {
  initialTuiInteractionState,
  tuiInteractionReducer,
  type TuiInteractionAction,
  type TuiInteractionResult,
  type TuiInteractionState,
} from "./interaction.js";

export interface HostState {
  readonly cwd: string;
  /** Committed transcript; mutated in place so renderers can hold the array. */
  readonly entries: TranscriptEntry[];
  streaming: TranscriptEntry | null;
  headerState: TuiHeaderState;
  /** Title set by a Pi extension; empty while the session names itself. */
  headerLabel: string;
  /** The tutor is still starting: what is sent now waits for it. */
  starting: boolean;
  busy: boolean;
  /** What Keating is doing while it is busy. */
  activity: Activity;
  /**
   * What the composer's frame says while nothing is running: a prompt on its
   * way, a quiz to answer, a message that was not sent. Null for nothing.
   */
  heldActivity: Activity | null;
  /** Slash commands Pi advertised, for composer hints and the palette. */
  knownPiCommands: ComposerCommand[];
  /** Bounded ring of recent RPC events for the debug service. */
  readonly runtimeDebugEvents: TuiDebugEvent[];
  /** Set while an interactive provider login is in flight. */
  activeProviderLoginAbort: AbortController | null;
  /** Focus, Vim, leader, onboarding and modal state owned by the key reducer. */
  interaction: TuiInteractionState;
  readonly editorMode: TuiEditorMode;
  activeUiDocument: UiDocument | null;
  activeUiControls: UiDocumentControl[];
  firstRunHasProvider: boolean | undefined;
  /** What automatic retry was last set to from here; Pi does not report it. */
  autoRetry: boolean | null;
  /** The codebase being studied, whether or not its page is up; null when there is none. */
  study: Study | null;
  /** The page about a codebase is up, in the place of the home screen or the conversation. */
  studying: boolean;
  /** Days with something to show for them, as `dayKey` strings; null until the disk has been read. */
  studied: Set<string> | null;
  tuiProfile: TuiProfile;
  sidebar: SacredSidebar<string> | null;
  sidebarSessionTree: ReturnType<typeof tuiSessionTreeRows>;
  sidebarExpanded: boolean;
  sidebarWidth: number;
  sidebarWasResized: boolean;
  /** True once the host has resolved its exit promise. */
  settled: boolean;
  settle: ((result: OpenTuiExitResult) => void) | null;
}

export interface HostStateInit {
  cwd: string;
  tuiProfile: TuiProfile;
  editorMode: TuiEditorMode;
}

export function createHostState(init: HostStateInit): HostState {
  return {
    cwd: init.cwd,
    entries: [],
    streaming: null,
    headerState: { ...EMPTY_HEADER_STATE },
    headerLabel: "",
    starting: false,
    busy: false,
    activity: THINKING,
    heldActivity: null,
    knownPiCommands: [],
    runtimeDebugEvents: [],
    activeProviderLoginAbort: null,
    interaction: initialTuiInteractionState(init.editorMode),
    editorMode: init.editorMode,
    activeUiDocument: null,
    activeUiControls: [],
    firstRunHasProvider: undefined,
    autoRetry: null,
    study: null,
    studying: false,
    studied: null,
    tuiProfile: init.tuiProfile,
    sidebar: null,
    sidebarSessionTree: [],
    sidebarExpanded: false,
    // A placeholder: the view measures the real terminal when it is created.
    sidebarWidth: sidePanelWidth(80),
    sidebarWasResized: false,
    settled: false,
    settle: null,
  };
}

/** The first answer or card of a day makes it a day of study. What that is worth, once the days before it have been read. */
export function countToday(state: HostState, now = new Date()): Celebration | null {
  if (state.studied === null) return null;
  const earned = studyDaysCelebration(state.studied, now);
  state.studied.add(dayKey(now));
  return earned;
}

/**
 * Start work that nobody waits for. The learner may leave before it is done;
 * that it then finds the screen gone is no error.
 */
export function inBackground(state: Pick<HostState, "settled">, work: Promise<unknown>): void {
  work.catch((error: unknown) => {
    if (!state.settled) throw error;
  });
}

/** Run the reducer, adopt its state, and hand back the verdict for the caller to apply. */
export function dispatchInteraction(state: HostState, action: TuiInteractionAction): TuiInteractionResult {
  const result = tuiInteractionReducer(state.interaction, action);
  state.interaction = result.state;
  return result;
}
