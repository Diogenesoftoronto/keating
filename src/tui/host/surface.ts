/**
 * `HostSurface` for the OpenTUI host: the contract `HostController` drives.
 * Each method updates shared `HostState` and asks the view to repaint; nothing
 * here touches a widget directly.
 */
import { SPEAKING, THINKING, waitingActivity } from "../activity.js";
import type { HostSurface } from "../host-controller.js";
import type { TuiDialogs } from "./dialogs.js";
import { chooseSeveral, recallCard } from "./flows/common.js";
import { countToday, type HostState } from "./state.js";
import type { HostView } from "./view.js";

export interface HostSurfaceDeps {
  state: HostState;
  view: HostView;
  dialogs: Pick<TuiDialogs, "presentSelect" | "presentTextInput">;
}

/** Hints while a response is on its way; the composer's frame says what it is doing. */
const BUSY_STATUS = "↵ queues a follow-up · ^X stops · :p commands · PgUp earlier";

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
      // Another conversation was opened, and that is what the learner wants to see.
      if (!state.starting) view.setStudying(false);
      view.followTranscript();
      view.renderTranscript();
    },
    // With the tutor at work, what is added is its doing. Otherwise it answers to something the learner has just done.
    appendEntry(entry) { view.appendEntry(entry, state.busy); },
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
      // A page about a codebase goes on being read while the tutor answers; the composer's frame says that it does.
      view.status.content = state.busy && !state.studying ? BUSY_STATUS : wasBusy && !state.busy && state.studying && answered() ? "Keating has answered · ^G conversation" : view.idleStatus();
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
      const waiting = state.heldActivity?.phase === "waiting";
      const wanted = document !== null && controls.some(({ aside }) => !aside);
      // With the cards done, it is the quiz under them that is waited for.
      if (wanted && (isNew || waiting)) state.heldActivity = waitingActivity(document.nodes.map((node) => node.type));
      else if (!wanted && waiting) state.heldActivity = null;
      if (!state.busy) view.status.content = view.idleStatus();
      view.renderActivity();
    },
    celebrate: view.celebrate,
    presentSelect(title, options, message) { return presentSelect(title, options, { message }); },
    presentChoices(title, options) { return chooseSeveral(dialogs, title, options); },
    presentCard(title, back) { return recallCard(dialogs, title, back); },
    presentConfirm(title, message) { return presentSelect(title, ["Yes", "No"], { message }).then((value) => value === undefined ? undefined : value === "Yes"); },
    presentInput(title, placeholder) { return presentTextInput(title, undefined, placeholder, { keepDraft: true }); },
    presentEditor(title, prefill, message) { return presentTextInput(title, prefill, undefined, { keepDraft: true, breaks: "keep", message }); },
  };
}
