/**
 * Side-panel wiring: builds the panel, keeps its session list fresh (latest
 * refresh wins), routes navigation entries to commands, resumes a session on
 * activation, and toggles the panel. The panel is mounted at the front of the
 * shell, beside the page, so dialogs and the composer keep clear of it.
 */
import type { Renderable } from "@opentui/core";
import { sidePanelFits } from "../../page.js";
import { createSacredSidebar, type SacredSidebarNavigationItem } from "../../sacred-sidebar.js";
import { sessionTreeRow, tuiSessionTreeRows } from "../../session-browser.js";
import { TUI_COMMANDS } from "../../view-model.js";
import type { HostSidebarControl } from "../context.js";
import { inBackground } from "../state.js";
import { runCommand, type CommandDeps } from "./commands.js";
import { showCommandPalette } from "./pickers.js";

/** Hints are the real leader keys; Profile has none, so it shows none. */
export const SIDEBAR_NAVIGATION: readonly SacredSidebarNavigationItem[] = [
  { id: "commands", label: "Commands", hint: ":p" },
  { id: "new-session", label: "New session", hint: ":n" },
  { id: "model", label: "Model", hint: ":m" },
  { id: "library", label: "Library", hint: ":l" },
  { id: "courses", label: "Courses", hint: ":o" },
  { id: "codebase", label: "Codebase", hint: ":g" },
  { id: "review", label: "Review" },
  { id: "setup", label: "Profile" },
];

export type SidebarDeps = CommandDeps;

/** Where the panel mounts; the shell's outermost box satisfies this. */
export interface SidebarMount {
  add(child: Renderable, index: number): unknown;
}

/**
 * Create the panel, mount it, and return the control the rest of the host
 * uses. The caller binds the control into the context before any flow can
 * request a refresh.
 */
export function createSidebarControl(deps: SidebarDeps, mount: SidebarMount): HostSidebarControl {
  const { controller, listSessions, renderer, state, theme, cwd } = deps;
  const { appendEntry, status, statusLine, synchronizeFocusArea, setFocusArea, updateResponsiveLayout } = deps.view;
  let sessionRequest = 0;

  const paintSessions = () => {
    const now = new Date();
    state.sidebar?.setSessions(state.sidebarSessionTree.map((row) => ({ row: sessionTreeRow(row, now), value: row.item.path })));
  };
  const refreshSessions = async () => {
    const request = ++sessionRequest;
    try {
      const sessions = await listSessions(cwd);
      if (request !== sessionRequest) return;
      state.sidebarSessionTree = tuiSessionTreeRows(sessions, controller.getCurrentSessionPath());
      paintSessions();
    } catch {
      if (request !== sessionRequest) return;
      state.sidebarSessionTree = [];
      state.sidebar?.setSessions([]);
    }
  };
  const activateNavigation = (item: SacredSidebarNavigationItem) => {
    synchronizeFocusArea("sidebar");
    inBackground(state, (async () => {
      if (item.id === "commands") {
        await showCommandPalette(deps);
        return;
      }
      const command = TUI_COMMANDS.find((candidate) => candidate.id === item.id);
      if (command) await runCommand(deps, command);
      if (!state.settled && state.sidebar?.visible) setFocusArea("sidebar");
    })());
  };
  const activateSession = (path: string) => {
    synchronizeFocusArea("sidebar");
    inBackground(state, (async () => {
      if (state.busy) {
        appendEntry({
          id: `sidebar-session-busy-${Date.now()}`,
          kind: "notice",
          title: "Session switch waits for the response",
          body: "Stop the active response with Ctrl+X, then activate this session again.",
        });
        return;
      }
      status.content = "Resuming selected session…";
      await controller.resumeSession(path);
      await refreshSessions();
      setFocusArea("composer");
    })());
  };

  const sidebar = createSacredSidebar<string>(renderer, {
    id: "keating-open-tui-sacred-sidebar",
    theme,
    width: state.sidebarWidth,
    minWidth: 20,
    maxWidth: 44,
    identity: state.tuiProfile.displayName,
    navigation: SIDEBAR_NAVIGATION,
    sessions: [],
    onNavigationSelection() {
      synchronizeFocusArea("sidebar");
      status.content = statusLine("↵ open · tab sessions · esc back");
    },
    onNavigate: activateNavigation,
    onSessionSelection(path) {
      synchronizeFocusArea("sidebar");
      const title = state.sidebarSessionTree.find((candidate) => candidate.item.path === path)?.item.title ?? "Session";
      status.content = statusLine(`${title} · ↵ resume · esc back`);
    },
    onSessionActivate: activateSession,
    onResizeRequest(requestedWidth) {
      state.sidebarWasResized = true;
      state.sidebarWidth = requestedWidth;
      updateResponsiveLayout();
    },
    onFocusChange(target) {
      if (target) synchronizeFocusArea("sidebar");
    },
    onFocusEscape(direction) {
      setFocusArea(direction === "forward" ? "composer" : "transcript");
    },
  });
  state.sidebar = sidebar;
  mount.add(sidebar.root, 0);

  const toggle = () => {
    if (!sidePanelFits(renderer.terminalWidth, renderer.terminalHeight)) {
      status.content = "The panel needs 88 columns × 22 rows · :s sessions";
      return;
    }
    state.sidebarExpanded = !state.sidebarExpanded;
    updateResponsiveLayout();
    setFocusArea(state.sidebarExpanded ? "sidebar" : "composer");
  };
  return { refreshSessions, toggle };
}
