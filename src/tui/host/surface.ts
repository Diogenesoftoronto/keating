/**
 * `HostSurface` for the OpenTUI host: the contract `HostController` drives.
 * Each method updates shared `HostState` and asks the view to repaint; nothing
 * here touches a widget directly.
 */
import { SPEAKING, THINKING, waitingActivity } from "../activity.js";
import type { HostSurface } from "../host-controller.js";
import { overlayOptionRow } from "../overlay.js";
import type { SacredMenuRow } from "../sacred-menu.js";
import type { TuiDialogs } from "./dialogs.js";
import { countToday, type HostState } from "./state.js";
import type { HostView } from "./view.js";

export interface HostSurfaceDeps {
  state: HostState;
  view: HostView;
  dialogs: Pick<TuiDialogs, "presentSelect" | "presentTextInput">;
}

/** What the row under several choices resolves with, which no choice of a tutor's is called. */
const DONE = "\0done";

/** Hints while a response is on its way; the composer's frame says what it is doing. */
const BUSY_STATUS = "↵ queues a follow-up · ^X stops · :p commands";

export function createHostSurface(deps: HostSurfaceDeps): HostSurface {
  const { state, view, dialogs } = deps;
  const { presentSelect, presentTextInput } = dialogs;
  /** The last thing the learner sent has an answer, and not only an error. */
  const answered = () => {
    const kinds = state.entries.map((entry) => entry.kind);
    return kinds.includes("user") && kinds.lastIndexOf("assistant") > kinds.lastIndexOf("user");
  };
  return {
    hydrateEntries(next) {
      // What the learner sent while the tutor was starting comes after what was saved.
      const sent = state.starting ? [...state.entries] : [];
      state.entries.splice(0, state.entries.length, ...next, ...sent);
      view.renderTranscript();
    },
    appendEntry: view.appendEntry,
    setStreaming(entry) {
      state.streaming = entry;
      if (entry) state.activity = SPEAKING;
      view.renderTranscript(entry !== null);
      view.renderActivity();
    },
    setStatus(text) { view.status.content = text; },
    setHeaderState(next) {
      state.headerState = { ...state.headerState, ...next };
      const wasBusy = state.busy;
      state.busy = state.headerState.busy;
      if (state.busy && !wasBusy) {
        state.activity = THINKING;
        state.heldActivity = null;
      }
      view.refreshSidebarIdentity();
      view.renderHeader();
      view.renderTranscript();
      view.status.content = state.busy ? BUSY_STATUS : view.idleStatus();
      view.renderActivity();
      const earned = wasBusy && !state.busy && answered() ? countToday(state) : null;
      if (earned) view.celebrate(earned);
    },
    setEditorText(text) { view.composer.value = text; },
    setWidget(key, lines, placement) {
      if (lines?.length) view.appendEntry({
        id: `widget-${key}-${Date.now()}`,
        kind: "artifact",
        title: key,
        body: lines.join("\n"),
        detail: placement,
      });
    },
    setTitle(title) { state.headerLabel = title; view.renderHeader(); },
    setUiDocument(document, controls) {
      const isNew = document !== null && document.id !== state.activeUiDocument?.id;
      state.activeUiDocument = document;
      state.activeUiControls = [...controls];
      if (isNew && controls.length > 0) state.heldActivity = waitingActivity(document.nodes.map((node) => node.type));
      else if (!document || controls.length === 0) state.heldActivity = state.heldActivity?.phase === "waiting" ? null : state.heldActivity;
      if (!state.busy) view.status.content = view.idleStatus();
      view.renderActivity();
    },
    celebrate: view.celebrate,
    presentSelect(title, options, message) { return presentSelect(title, options, { message }); },
    async presentChoices(title, options) {
      const chosen = new Set<string>();
      const rows = () => new Map<string, SacredMenuRow>([
        ...options.map((option) => [option, { ...overlayOptionRow(option), current: chosen.has(option) }] as const),
        [DONE, { label: "Done", ink: "accent", hint: chosen.size > 0 ? `${chosen.size} chosen` : "choose at least one" }],
      ]);
      const answer = await presentSelect(title, [...options, DONE], {
        message: "Choose every one that fits; choose it again to take it back.", rows: rows(),
        async keepOpen(option) {
          if (option === DONE && chosen.size > 0) return undefined;
          if (option !== DONE && !chosen.delete(option)) chosen.add(option);
          return rows();
        },
      });
      return answer === undefined ? undefined : options.filter((option) => chosen.has(option));
    },
    presentConfirm(title, message) { return presentSelect(title, ["Yes", "No"], { message }).then((value) => value === undefined ? undefined : value === "Yes"); },
    presentInput(title, placeholder) { return presentTextInput(title, undefined, placeholder, { keepDraft: true }); },
    presentEditor(title, prefill, message) { return presentTextInput(title, prefill, undefined, { keepDraft: true, breaks: "keep", message }); },
  };
}
