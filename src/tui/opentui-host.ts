/**
 * OpenTUI host entry point. `launchOpenTui` is only composition: set up the
 * renderer and shared state, build the view, dialogs and surface, bind the
 * controller and side panel into a `HostContext`, wire the keyboard, then run
 * startup. The screen is up before the tutor is; `./host/pending-client.ts`
 * holds what is asked in between. Behaviour lives in `./host/` (shell, view,
 * dialogs, key reducer, flows); keyboard precedence is documented in
 * `./host/interaction.ts`, and `./host/shell.ts` says how to add a surface.
 */
import { InputRenderableEvents, createCliRenderer } from "@opentui/core";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createCliQuizPerformanceController, exportCliQuizPerformanceEvidence } from "../judgement/cli-quiz-performance.js";
import { launchRpcClient } from "../runtime/pi.js";
import { HostController, type HostControllerOptions } from "./host-controller.js";
import type { UiActionDispatcher } from "./learner-contracts.js";
import { FileUiActionJournalStorage, RpcUiActionDispatcher, UiActionJournalStore } from "./ui/index.js";
import { createTuiPresentationProfile } from "./terminal-profile.js";
import { readable } from "./terminal-words.js";
import { TuiPromptRecovery } from "./prompt-recovery.js";
import { loadTuiOnboardingState, shouldShowTuiOnboarding } from "./onboarding.js";
import { detectTuiEditorMode } from "./editor-mode.js";
import { createCodebaseDesk } from "../core/codebase-desk.js";
import { KEATING_VERSION } from "../core/version.js";
import { loadTuiProfile } from "./profile.js";
import { listProjectTuiSessions, type TuiSessionInfo } from "./session-browser.js";
import type { OpenTuiExitResult } from "./shell-handoff.js";
import { motionAllowed } from "./motion/policy.js";
import { MotionScheduler } from "./motion/scheduler.js";
import { createHostContext } from "./host/context.js";
import { createTuiDialogs } from "./host/dialogs.js";
import { refreshKnownPiCommands } from "./host/flows/common.js";
import { updateComposerHint } from "./host/flows/composer-hints.js";
import { readHome, refreshHome, runHomeAction, showHome } from "./host/flows/home.js";
import { beginOnboarding } from "./host/flows/onboarding.js";
import { submit } from "./host/flows/prompt.js";
import { attachRecoveryEvents } from "./host/flows/recovery.js";
import { createSidebarControl } from "./host/flows/sidebar.js";
import { installKeyboard } from "./host/keyboard.js";
import { pendingClient } from "./host/pending-client.js";
import { createHostState, dispatchInteraction, inBackground } from "./host/state.js";
import { createTuiShell } from "./host/shell.js";
import { createHostSurface } from "./host/surface.js";
import { createTuiTheme } from "./host/theme.js";
import { createHostView } from "./host/view.js";

export interface OpenTuiOptions extends Pick<HostControllerOptions, "uiActionDispatcher"> {
  /** Verified account/profile session selection supplied by the CLI host. */
  sessionArgs?: string[];
  /** Alias retained for direct host embedding callers. */
  uiActionDispatcher?: UiActionDispatcher;
  /** Test/integration seam; production reads Pi's project-scoped session catalog. */
  listSessions?: (cwd: string) => Promise<TuiSessionInfo[]>;
  /** Test/integration seam for opening provider authorization pages. */
  openExternalUrl?: (url: string) => void;
}

/**
 * How long the first screen waits for what it lists, so that it is laid out
 * once. Reading takes a few milliseconds; a history of many hundred sessions
 * takes longer than anyone should look at an empty terminal, and follows.
 */
const HOME_WAIT_MS = 250;

function tryOpenExternalUrl(url: string): void {
  try {
    const command = process.platform === "darwin"
      ? { executable: "open", args: [url] }
      : process.platform === "win32"
        ? { executable: "rundll32", args: ["url.dll,FileProtocolHandler", url] }
        : { executable: "xdg-open", args: [url] };
    const child = spawn(command.executable, command.args, { stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL remains visible in the terminal when no desktop opener exists.
  }
}

/** A tutor that cannot start takes the screen along, but not the words already on it. */
function withUnsent(error: unknown, words: string): unknown {
  if (!words) return error;
  return new Error(`${error instanceof Error ? error.message : String(error)}\n\nNot sent: ${words}`, { cause: error });
}

/**
 * The pieces of the Pi RPC client's ownership that outlive the renderer: the
 * quiz-prediction controller, the recovery subscription and the UI-action
 * dispatcher are released when the renderer is destroyed.
 */
interface HostTeardown {
  disposeQuizPredictions?: () => void;
  detachController?: () => void;
  detachRecoveryEvents?: () => void;
}

/** Run the alternate OpenTUI host over Pi RPC. `keating shell` remains intact. */
export async function launchOpenTui(cwd: string, initialPrompt?: string, options: OpenTuiOptions = {}): Promise<OpenTuiExitResult> {
  const theme = createTuiTheme(createTuiPresentationProfile());
  const motion = new MotionScheduler({ moving: motionAllowed() });
  const state = createHostState({
    cwd,
    tuiProfile: await loadTuiProfile(cwd),
    editorMode: detectTuiEditorMode(process.env),
  });
  state.starting = true;
  const starting = new AbortController();
  const tutor = pendingClient(
    launchRpcClient(cwd, options.sessionArgs, { signal: starting.signal }),
    () => starting.abort(new Error("Keating was closed before the tutor had started.")),
  );
  const { client } = tutor;
  const listSessions = options.listSessions ?? listProjectTuiSessions;
  const home = readHome({ cwd, listSessions });
  const known = await Promise.race([home, delay(HOME_WAIT_MS)]);
  const rpcUiActionDispatcher = options.uiActionDispatcher ? undefined : new RpcUiActionDispatcher(client);
  const journalStore = rpcUiActionDispatcher
    ? new UiActionJournalStore({ storage: new FileUiActionJournalStorage(cwd), dispatcher: rpcUiActionDispatcher })
    : undefined;
  const uiActionDispatcher: UiActionDispatcher | undefined = options.uiActionDispatcher ?? (journalStore ? {
    async dispatch(action, sourceDocument) {
      const outcome = await journalStore.dispatch(action, sourceDocument);
      if (!outcome.ok) throw new Error(outcome.recovery.message);
      return outcome.result;
    },
  } : undefined);

  // --- renderer and shared state -------------------------------------------
  const teardown: HostTeardown = {};
  const result = new Promise<OpenTuiExitResult>((resolve) => { state.settle = resolve; });
  // Frames are drawn when something changed; nothing starts the renderer's own loop.
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
    clearOnShutdown: true,
    // Disambiguate Ctrl+M from Enter on terminals that support the Kitty
    // keyboard protocol. Legacy terminals still retain the normal Enter path.
    useKittyKeyboard: { disambiguate: true, alternateKeys: true, allKeysAsEscapes: true },
    ...(theme.profile.design.colorMode === "truecolor" ? { backgroundColor: theme.ground("surface") } : {}),
    onDestroy: () => {
      motion.destroy();
      teardown.disposeQuizPredictions?.();
      state.sidebar?.destroy();
      state.sidebar = null;
      teardown.detachController?.();
      teardown.detachRecoveryEvents?.();
      if (!state.settled) {
        state.settled = true;
        state.settle?.({ action: "exit" });
      }
      rpcUiActionDispatcher?.dispose();
      void client.stop();
    },
  });
  const parts = createTuiShell(renderer, theme, motion);
  const promptRecovery = new TuiPromptRecovery(client);

  // --- view, dialogs, surface ----------------------------------------------
  const view = createHostView({ renderer, theme, parts, state, cwd, promptRecovery });
  const dialogs = createTuiDialogs({
    renderer,
    theme,
    motion,
    shell: parts.shell,
    desk: () => {
      const left = state.sidebar?.visible ? state.sidebarWidth : 0;
      return { left, width: renderer.terminalWidth - left, height: renderer.terminalHeight };
    },
    input: parts.input,
    status: view.status,
    getFocusArea: () => state.interaction.focusArea,
    setFocusArea: view.setFocusArea,
    onOpen: (scrollable) => {
      dispatchInteraction(state, { type: "modal-open", scrollable });
      view.modalChanged();
    },
    onClose: () => {
      dispatchInteraction(state, { type: "modal-close" });
      view.modalChanged();
    },
  });
  const surface = createHostSurface({ state, view, dialogs });

  // --- context: everything flows may depend on ------------------------------
  const { context, bindController, bindSidebar } = createHostContext({
    cwd,
    renderer,
    client,
    state,
    theme,
    view,
    dialogs,
    surface,
    codebases: createCodebaseDesk(cwd),
    promptRecovery,
    listSessions,
    openExternalUrl: options.openExternalUrl ?? tryOpenExternalUrl,
  });
  teardown.detachRecoveryEvents = attachRecoveryEvents(context);
  const controller = new HostController(client, surface, {
    uiActionDispatcher,
    words: (text) => readable(text, theme.profile.design.glyphMode),
    createQuizPerformance: (document, nodeId, isCurrent) => createCliQuizPerformanceController({ cwd, document, nodeId, isCurrent }),
    exportQuizPerformanceEvidence: (documentId) => exportCliQuizPerformanceEvidence(cwd, documentId),
    async restoreUiDocument(document) {
      const journal = await new FileUiActionJournalStorage(cwd, "receiver").load(document.id);
      return journal?.receipts.reduce((latest, receipt) => {
        const candidate = receipt.result?.resultingDocument;
        return candidate && candidate.createdAt === document.createdAt && candidate.revision > latest.revision ? candidate : latest;
      }, document) ?? document;
    },
  });
  bindController(controller);
  teardown.disposeQuizPredictions = () => controller.dispose();
  teardown.detachController = controller.attach();

  // --- wiring: side panel, home screen, composer, keyboard -------------------
  bindSidebar(createSidebarControl(context, parts.shell));
  view.refreshSidebarIdentity();
  view.refreshSidebarActivity();
  view.updateResponsiveLayout();
  parts.home.onChoose = (action) => { inBackground(state, runHomeAction(context, action)); };
  parts.home.onStale = () => { inBackground(state, refreshHome(context)); };
  parts.input.on(InputRenderableEvents.INPUT, () => updateComposerHint(context));
  parts.input.on(InputRenderableEvents.ENTER, () => { inBackground(state, submit(context, parts.input.value)); });
  installKeyboard(context);

  // --- startup: the screen first, then the tutor -----------------------------
  view.setVimState("insert");
  view.setFocusArea("composer");
  parts.home.stage.open();
  if (known) showHome(context, known);
  else inBackground(state, home.then((reading) => showHome(context, reading)));
  inBackground(state, context.sidebar.refreshSessions());
  if (initialPrompt?.trim()) inBackground(state, submit(context, initialPrompt));
  let failure: unknown = null;
  try {
    await tutor.open(async () => {
      await controller.initialize();
      state.starting = false;
    });
    parts.home.stage.ready();
    view.updateHints();
    inBackground(state, refreshKnownPiCommands(context));
    inBackground(state, context.sidebar.refreshSessions());
    // The tour waits for the logo, and gives way to a learner who has already begun.
    await parts.home.stage.opened();
    if (view.untouched() && shouldShowTuiOnboarding(await loadTuiOnboardingState(cwd), { version: KEATING_VERSION, hasSavedSession: false })) {
      // Space, pressed too soon to turn a page.
      parts.input.value = "";
      await beginOnboarding(context);
    }
  } catch (error) {
    // Closed by the learner before the tutor was up, there is nothing to report.
    if (!state.settled) failure = withUnsent(error, promptRecovery.draft ?? promptRecovery.pendingDraft ?? parts.input.value.trim());
    renderer.destroy();
  }

  const outcome = await result;
  // Account reconciliation may run as soon as the host returns. Wait for the
  // RPC shutdown path before allowing it to replace materialized session files.
  await client.stop();
  if (failure !== null) throw failure;
  return outcome;
}
