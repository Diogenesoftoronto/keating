/**
 * The profile & setup wizard: display name, provider/model, thinking
 * effort and recommended runtime defaults.
 */
import { KEATING_VERSION } from "../../../core/version.js";
import { markTuiOnboardingSeen } from "../../onboarding.js";
import { type TuiProfile, loadTuiProfile, saveTuiProfile } from "../../profile.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice } from "./common.js";
import { showModelPicker, showProviderLogin } from "./provider.js";

/** Pi's thinking levels, least first. */
const THINKING_MEANS = {
  off: "answers at once",
  minimal: "a glance before answering",
  low: "short questions",
  medium: "most lessons",
  high: "proofs and long problems",
  xhigh: "the hardest ones; slow",
} as const;

export type SetupDeps = Pick<HostContext, "client" | "controller" | "cwd" | "dialogs" | "openExternalUrl" | "state" | "surface" | "view">;

export async function showSetupWizard(deps: SetupDeps, options: { confirm?: boolean } = {}): Promise<void> {
  const { cwd, client, surface, state, dialogs } = deps;
  const { appendEntry, setFocusArea, refreshSidebarIdentity, status } = deps.view;
  const { presentSelect, presentTextInput } = dialogs;
  if (busySurfaceNotice(deps, "Setup")) return;
  if (options.confirm !== false) {
    const begin = await surface.presentConfirm(
      "Profile & setup · about one minute",
      "Your name, the model that answers, and how it runs. A key you paste is not shown.",
    );
    if (!begin) return;
  }

  const displayNameResponse = await presentTextInput(
    "Set your learner name\nShown in the side panel. Change it later with /setup.",
    state.tuiProfile.displayName,
    "Display name…",
  );
  const displayName = displayNameResponse?.trim() || state.tuiProfile.displayName;
  try {
    const nextProfile: TuiProfile = { schemaVersion: 1, displayName };
    await saveTuiProfile(cwd, nextProfile);
    state.tuiProfile = await loadTuiProfile(cwd);
    refreshSidebarIdentity();
  } catch (error) {
    appendEntry({
      id: `setup-profile-error-${Date.now()}`,
      kind: "error",
      title: "Name not saved",
      body: `${sanitizeDiagnostic(error)}\n\nThe one you had stays. The rest of setup goes on.`,
    });
  }

  try {
    let models = await client.getAvailableModels();
    if (models.length === 0) {
      const [connect, look] = ["Connect a provider in OpenTUI", "Continue with local interface tour"] as const;
      const recovery = await presentSelect("Connect a model\nNothing can answer without one. Connect it later with /login.", [connect, look], {
        rows: new Map([
          [connect, { label: "Connect a provider", detail: "sign in, or paste a key" }],
          [look, { label: "Look around first", detail: "everything works but the tutor" }],
        ]),
      });
      if (recovery === connect) {
        if (!await showProviderLogin(deps)) return;
        models = await client.getAvailableModels();
        if (models.length > 0) await showModelPicker(deps);
      } else if (recovery !== look) return;
    } else {
      await showModelPicker(deps);
    }
    const thinking = await presentSelect("Thinking effort", Object.keys(THINKING_MEANS), {
      descriptions: new Map(Object.entries(THINKING_MEANS)),
      selected: state.headerState.thinking,
    });
    if (thinking) await client.setThinkingLevel(thinking);
    const [recommended, keep] = ["Recommended · retry on, compaction on, queues all", "Keep current runtime behavior"] as const;
    const defaults = await presentSelect("Runtime behavior", [recommended, keep], {
      rows: new Map([
        [recommended, { label: "Recommended", detail: "retry on, compaction on, queues sent together" }],
        [keep, { label: "Keep it as it is", detail: "/settings changes each on its own" }],
      ]),
    });
    if (defaults === recommended) {
      await Promise.all([
        client.setAutoRetry(true),
        client.setAutoCompaction(true),
        client.setSteeringMode("all"),
        client.setFollowUpMode("all"),
      ]);
      state.autoRetry = true;
    }
    await markTuiOnboardingSeen(cwd, KEATING_VERSION);
    // One line, so that a first visit ends on the home screen and not on an account of itself.
    // The header already names the model and how long it thinks.
    appendEntry({
      id: `setup-complete-${Date.now()}`,
      kind: "notice",
      title: `Set up for ${state.tuiProfile.displayName}`,
      body: models.length === 0 ? "/login connects a model" : "/setup changes any of it",
    });
  } catch (error) {
    appendEntry({
      id: `setup-runtime-error-${Date.now()}`,
      kind: "error",
      title: "Setup paused safely",
      body: `${sanitizeDiagnostic(error)}\n\nYour name is saved; the rest is not finished. /login repairs a provider, and /setup begins again.`,
    });
    status.content = "Setup paused · /login repairs a provider · /setup begins again";
    setFocusArea("composer");
  }
}
