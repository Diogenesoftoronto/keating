/**
 * The profile & setup wizard: display name, portrait, provider/model, thinking
 * effort and recommended runtime defaults.
 */
import { KEATING_VERSION } from "../../../core/version.js";
import { markTuiOnboardingSeen } from "../../onboarding.js";
import { type TuiProfile, loadTuiProfile, saveTuiProfile, validateCustomAvatarPath } from "../../profile.js";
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
      "Set your name and profile image, then connect inference and runtime preferences without leaving OpenTUI. Secret inputs are hidden.",
    );
    if (!begin) return;
  }

  const displayNameResponse = await presentTextInput(
    "Set your learner name\nShown in the side panel. Change it later with /setup.",
    state.tuiProfile.displayName,
    "Display name…",
  );
  const displayName = displayNameResponse?.trim() || state.tuiProfile.displayName;
  const avatarChoice = await presentSelect(
    "Choose your profile image\nUse a built-in portrait, initials, or a local file. Change it later with /setup.",
    ["Built-in learner portrait", "Use my initials", "Choose local image…", "Keep current image"],
    { selected: "Keep current image" },
  );
  let avatar: TuiProfile["avatar"] = state.tuiProfile.avatar;
  if (avatarChoice === "Built-in learner portrait") {
    avatar = { kind: "learner" };
  } else if (avatarChoice === "Use my initials") {
    const initials = await presentTextInput(
      "Initials · one or two characters",
      state.tuiProfile.avatar.initials ?? displayName.slice(0, 2).toUpperCase(),
      "ME",
    );
    if (initials !== undefined) avatar = { kind: "initials", initials };
  } else if (avatarChoice === "Choose local image…") {
    let customPath: string | undefined;
    while (customPath === undefined) {
      const supplied = await presentTextInput(
        "Local profile image path\nPNG, JPEG, GIF, BMP, or TIFF · 5 MiB max · read locally",
        state.tuiProfile.avatar.kind === "custom" ? state.tuiProfile.avatar.path : undefined,
        "./portrait.png",
      );
      if (supplied === undefined) break;
      try {
        customPath = await validateCustomAvatarPath(cwd, supplied);
      } catch (error) {
        const retry = await surface.presentConfirm(
          "That portrait could not be read",
          `${sanitizeDiagnostic(error)}\n\nChoose another local image?`,
        );
        if (!retry) break;
      }
    }
    if (customPath) avatar = { kind: "custom", path: customPath };
  }
  try {
    const nextProfile: TuiProfile = { schemaVersion: 1, displayName, avatar };
    await saveTuiProfile(cwd, nextProfile);
    state.tuiProfile = await loadTuiProfile(cwd);
    refreshSidebarIdentity();
  } catch (error) {
    appendEntry({
      id: `setup-profile-error-${Date.now()}`,
      kind: "error",
      title: "Terminal portrait was not saved",
      body: `${sanitizeDiagnostic(error)}\n\nThe prior terminal identity remains active. Provider and model setup can continue.`,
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
    appendEntry({
      id: `setup-complete-${Date.now()}`,
      kind: "notice",
      title: "Keating setup complete",
      body: [
        `Your name and portrait are saved, ${state.tuiProfile.displayName}.`,
        models.length === 0 ? "No model is connected yet. Type /login to connect one." : `${models.length} authenticated model${models.length === 1 ? "" : "s"} detected.`,
        thinking ? `Thinking set to ${thinking}.` : "Thinking was not changed.",
        "Ctrl+B opens the side panel, :m the models, :p every command; @ attaches a file.",
        "/setup changes any of this later, as does Profile in the side panel.",
        "Sharing publishes only after you confirm it, and needs KEATING_SHARE_ORIGIN.",
      ].map((line) => `- ${line}`).join("\n"),
    });
  } catch (error) {
    appendEntry({
      id: `setup-runtime-error-${Date.now()}`,
      kind: "error",
      title: "Setup paused safely",
      body: `${sanitizeDiagnostic(error)}\n\nYour saved terminal identity remains active. Provider, model, or runtime settings were not marked complete; repair access and reopen /setup to continue.`,
    });
    status.content = "Setup paused. Saved identity retained · repair provider access, then reopen /setup.";
    setFocusArea("composer");
  }
}
