import { OPEN_TUI_TOOL_POLICY, type RuntimeToolPolicy } from "../runtime/tool-policy.js";
import type { SacredMenuRow } from "./sacred-menu.js";
import { PI_UI_ACTION_COMMAND } from "./ui/rpc-action-transport.js";
import { NO_MODEL } from "./view-model.js";

export interface TuiRuntimeSettings {
  model: string;
  thinking: string;
  /** Null where nobody has said: Pi takes it from its own settings and does not report it. */
  autoRetry: boolean | null;
  autoCompaction: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  availableModels: number;
  openUiReceiver: boolean;
  toolPolicy: RuntimeToolPolicy;
  codeAugmentation: "handoff-required";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function queueMode(value: unknown): "all" | "one-at-a-time" {
  return value === "one-at-a-time" ? "one-at-a-time" : "all";
}

export function tuiRuntimeSettings(
  rawState: unknown,
  availableModels: number,
  commandNames: readonly string[],
): TuiRuntimeSettings {
  const state = record(rawState);
  const model = record(state.model);
  const modelLabel = [model.provider, model.id].filter((value): value is string => typeof value === "string" && value.length > 0).join("/");
  return {
    // Pi names the model it was started with even when no provider is connected for it.
    model: (availableModels > 0 && modelLabel) || NO_MODEL,
    thinking: typeof state.thinkingLevel === "string" ? state.thinkingLevel : "off",
    autoRetry: typeof state.autoRetryEnabled === "boolean" ? state.autoRetryEnabled : null,
    autoCompaction: state.autoCompactionEnabled !== false,
    steeringMode: queueMode(state.steeringMode),
    followUpMode: queueMode(state.followUpMode),
    availableModels: Math.max(0, Math.floor(availableModels)),
    openUiReceiver: commandNames.includes(PI_UI_ACTION_COMMAND),
    toolPolicy: OPEN_TUI_TOOL_POLICY,
    codeAugmentation: "handoff-required",
  };
}

export function tuiSettingsMarkdown(settings: TuiRuntimeSettings): string {
  return [
    "## Terminal settings",
    "",
    `- Model: **${settings.model}** (${settings.availableModels} configured model${settings.availableModels === 1 ? "" : "s"})`,
    `- Thinking: **${settings.thinking}**`,
    `- Automatic retry: **${settings.autoRetry === null ? "as Pi's own settings have it, on by default" : settings.autoRetry ? "on" : "off"}**`,
    `- Automatic compaction: **${settings.autoCompaction ? "on" : "off"}**`,
    `- Steering queue: **${settings.steeringMode}**`,
    `- Follow-up queue: **${settings.followUpMode}**`,
    `- Canonical OpenUI receiver: **${settings.openUiReceiver ? "available" : "unavailable"}**`,
    `- Agent tools: **${settings.toolPolicy.tools.join(", ")}**`,
    "",
    "### Capability boundary",
    "",
    `Read/search: **${settings.toolPolicy.read ? "available" : "unavailable"}** · command execution: **${settings.toolPolicy.execute ? "available" : "unavailable"}** · source mutation: **${settings.toolPolicy.sourceMutation ? "available" : "unavailable"}**.`,
    "OpenTUI does not advertise execution or source-mutation tools because this host has no proposed-diff, confirmation, validation, and rollback surface. Use `/shell` for an exact-session capable-surface handoff; OpenTUI will not claim it changed its own code.",
    "",
    "### Data and privacy",
    "",
    "Sessions remain in Pi's project session directory. Keating artifacts, learner history, terminal review schedules, and action receipts remain under this project's `.keating/` directory unless an explicit export or hosted action says otherwise.",
  ].join("\n");
}

/** In the order the panel lists them. */
export const TUI_SETTINGS_ACTIONS = [
  "Select model",
  "Connect or repair provider",
  "Cycle thinking",
  "Toggle automatic retry",
  "Toggle automatic compaction",
  "Toggle steering queue mode",
  "Toggle follow-up queue mode",
  "Show capabilities and privacy",
  "Replay onboarding tour",
  "Open debug service",
  "Prepare /shell code-capability handoff",
] as const;

export type TuiSettingsAction = (typeof TUI_SETTINGS_ACTIONS)[number];

/** The settings panel: what each line is, what it is for, and at the right what it is set to. */
export function settingsRows(settings: TuiRuntimeSettings): ReadonlyMap<string, SacredMenuRow> {
  const set = (hint: string): Pick<SacredMenuRow, "hint" | "hintInk"> => ({ hint, hintInk: "accent" });
  const onOff = (value: boolean) => set(value ? "on" : "off");
  const queue = (mode: "all" | "one-at-a-time") => set(mode === "all" ? "together" : "one by one");
  const [, provider = "none", model = "none"] = /^([^/]+)\/(.+)$/.exec(settings.model) ?? [];
  const rows: Record<TuiSettingsAction, SacredMenuRow> = {
    "Select model": { group: "Tutor", label: "Model", detail: "who answers", ...set(model) },
    "Connect or repair provider": { group: "Tutor", label: "Provider", detail: "connect or repair one", ...set(provider) },
    "Cycle thinking": { group: "Tutor", label: "Thinking", detail: "before it answers", ...set(settings.thinking) },
    "Toggle automatic retry": { group: "Runtime", label: "Automatic retry", detail: "when a provider fails", ...(settings.autoRetry === null ? set("default") : onOff(settings.autoRetry)) },
    "Toggle automatic compaction": { group: "Runtime", label: "Automatic compaction", detail: "when context is full", ...onOff(settings.autoCompaction) },
    "Toggle steering queue mode": { group: "Runtime", label: "Steering messages", detail: "sent while it works", ...queue(settings.steeringMode) },
    "Toggle follow-up queue mode": { group: "Runtime", label: "Follow-up messages", detail: "sent for afterwards", ...queue(settings.followUpMode) },
    "Show capabilities and privacy": { group: "Keating", label: "Capabilities, privacy", detail: "what it may touch" },
    "Replay onboarding tour": { group: "Keating", label: "Keyboard tour", detail: "take it again" },
    "Open debug service": { group: "Keating", label: "Debug service", detail: "inside the runtime" },
    "Prepare /shell code-capability handoff": { group: "Keating", label: "Code capabilities", detail: "hand over to /shell" },
  };
  return new Map(TUI_SETTINGS_ACTIONS.map((action) => [action, rows[action]]));
}
