/**
 * Runtime settings and the read-only debug service.
 */
import { TUI_DEBUG_ACTIONS, debugRows, tuiDebugEventsMarkdown, tuiDebugMessagesMarkdown, tuiDebugSummary, tuiProcessDiagnosticsMarkdown } from "../../debug.js";
import { TUI_SETTINGS_ACTIONS, type TuiRuntimeSettings, type TuiSettingsAction, settingsRows, tuiRuntimeSettings, tuiSettingsMarkdown } from "../../settings.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { busySurfaceNotice, restoreIdleStatus, tutorIsUp } from "./common.js";
import { beginOnboarding } from "./onboarding.js";
import { showModelPicker, showProviderLogin } from "./provider.js";

export type SettingsDeps = Pick<HostContext, "client" | "controller" | "cwd" | "dialogs" | "openExternalUrl" | "state" | "surface" | "view">;

const otherQueueMode = (mode: "all" | "one-at-a-time") => (mode === "all" ? "one-at-a-time" : "all");

async function runtimeSettings({ client, state }: Pick<SettingsDeps, "client" | "state">): Promise<TuiRuntimeSettings> {
  const [reported, models, commands] = await Promise.allSettled([client.getState(), client.getAvailableModels(), client.getCommands()]);
  return tuiRuntimeSettings(
    { autoRetryEnabled: state.autoRetry, ...(reported.status === "fulfilled" ? reported.value : {}) },
    models.status === "fulfilled" ? models.value.length : 0,
    commands.status === "fulfilled" ? commands.value.map((command) => command.name) : [],
  );
}

/** A panel that stays up while its values change; the other rows close it and go where they lead. */
export async function showSettings(deps: SettingsDeps): Promise<void> {
  const { client, dialogs, state, surface } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  if (busySurfaceNotice(deps, "Settings") || !await tutorIsUp(deps, "Settings")) return;
  status.content = "Loading runtime settings…";
  try {
    let settings = await runtimeSettings(deps);
    const changes: Partial<Record<TuiSettingsAction, () => Promise<unknown>>> = {
      "Select model": () => showModelPicker(deps),
      "Connect or repair provider": async () => { if (await showProviderLogin(deps)) await showModelPicker(deps); },
      "Cycle thinking": async () => {
        const next = await client.cycleThinkingLevel();
        if (next) surface.setHeaderState({ thinking: next.level });
      },
      "Toggle automatic retry": async () => {
        // Unset it is on, so the first toggle turns it off.
        const next = settings.autoRetry === false;
        await client.setAutoRetry(next);
        state.autoRetry = next;
      },
      "Toggle automatic compaction": () => client.setAutoCompaction(!settings.autoCompaction),
      "Toggle steering queue mode": () => client.setSteeringMode(otherQueueMode(settings.steeringMode)),
      "Toggle follow-up queue mode": () => client.setFollowUpMode(otherQueueMode(settings.followUpMode)),
    };
    const action = await dialogs.presentSelect("Settings · changes take effect at once", [...TUI_SETTINGS_ACTIONS], {
      rows: settingsRows(settings),
      initialFocus: "list",
      async keepOpen(option) {
        const change = changes[option as TuiSettingsAction];
        if (!change) return undefined;
        await change();
        settings = await runtimeSettings(deps);
        return settingsRows(settings);
      },
    });
    if (action === "Show capabilities and privacy") {
      appendEntry({ id: `settings-summary-${Date.now()}`, kind: "artifact", title: "Settings", body: tuiSettingsMarkdown(settings) });
    } else if (action === "Replay onboarding tour") {
      await beginOnboarding(deps, true);
    } else if (action === "Open debug service") {
      await showDebug(deps);
    } else if (action === "Prepare /shell code-capability handoff") {
      input.value = "/shell";
      appendEntry({
        id: `settings-shell-${Date.now()}`,
        kind: "notice",
        title: "Classic Pi handoff prepared",
        body: "/shell is in the composer. Submit when ready to use execution and source-mutation tools; provider login and model selection stay available here.",
      });
    }
  } catch (error) {
    appendEntry({ id: `settings-error-${Date.now()}`, kind: "error", title: "Settings change failed", body: `${sanitizeDiagnostic(error)}\n\nThe prior runtime setting remains in effect. Retry provider connection directly from settings.` });
  } finally {
    restoreIdleStatus(deps);
  }
}

export async function showDebug(deps: SettingsDeps): Promise<void> {
  const { client, state, dialogs } = deps;
  const { appendEntry, status } = deps.view;
  if (busySurfaceNotice(deps, "Debug service") || !await tutorIsUp(deps, "The debug service")) return;
  status.content = "Collecting local runtime diagnostics…";
  try {
    const [stateResult, messagesResult, modelsResult, commandsResult, statsResult] = await Promise.allSettled([
      client.getState(),
      client.getMessages(),
      client.getAvailableModels(),
      client.getCommands(),
      client.getSessionStats(),
    ]);
    const messages = messagesResult.status === "fulfilled" ? messagesResult.value : [];
    const events = state.runtimeDebugEvents;
    const processDiagnostics = client.getStderr();
    const action = await dialogs.presentSelect("Debug service · local and read-only", [...TUI_DEBUG_ACTIONS], {
      rows: debugRows({ messages: messages.length, events: events.length, processDiagnostics }),
      initialFocus: "list",
    });
    if (action === "Show runtime summary") {
      appendEntry({
        id: `debug-summary-${Date.now()}`,
        kind: "artifact",
        title: "Debug service",
        body: tuiDebugSummary({
          state: stateResult.status === "fulfilled" ? stateResult.value : {},
          messages,
          models: modelsResult.status === "fulfilled" ? modelsResult.value : [],
          commands: commandsResult.status === "fulfilled" ? commandsResult.value : [],
          sessionStats: statsResult.status === "fulfilled" ? statsResult.value : undefined,
          events,
          processDiagnostics,
        }),
      });
    } else if (action === "Show model-facing messages") {
      appendEntry({ id: `debug-messages-${Date.now()}`, kind: "artifact", title: "Model-facing messages", body: tuiDebugMessagesMarkdown(messages) });
    } else if (action === "Show recent runtime events") {
      appendEntry({ id: `debug-events-${Date.now()}`, kind: "artifact", title: "Runtime events", body: tuiDebugEventsMarkdown(events) });
    } else if (action === "Show Pi process diagnostics") {
      appendEntry({ id: `debug-process-${Date.now()}`, kind: "artifact", title: "Pi process diagnostics", body: tuiProcessDiagnosticsMarkdown(client.getStderr()) });
    } else if (action === "Clear captured runtime events") {
      events.splice(0);
      appendEntry({ id: `debug-cleared-${Date.now()}`, kind: "notice", title: "Runtime event ring cleared", body: "No session messages, provider credentials, or saved Pi state were changed." });
    }
  } catch (error) {
    appendEntry({
      id: `debug-error-${Date.now()}`,
      kind: "error",
      title: "Debug service could not inspect the runtime",
      body: `${sanitizeDiagnostic(error)}\n\nThe active session was not changed. Pi process diagnostics remain available after the next RPC response.`,
    });
  } finally {
    restoreIdleStatus(deps);
  }
}
