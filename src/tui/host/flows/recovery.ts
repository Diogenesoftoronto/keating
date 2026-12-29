/**
 * Draft recovery: restore the exact prompt when a response fails or is stopped,
 * and the RPC event hook that tracks activity, debug events and terminal errors.
 */
import { NOT_FINISHED, SPEAKING, THINKING, toolActivity, type Activity } from "../../activity.js";
import { captureTuiDebugEvent } from "../../debug.js";
import { sanitizeDiagnostic } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { inBackground } from "../state.js";

/** Most recent RPC events kept for the debug service. */
export const RUNTIME_DEBUG_EVENT_LIMIT = 100;

export type RecoveryDeps = Pick<HostContext, "promptRecovery" | "view">;
export type RecoveryEventDeps = RecoveryDeps & Pick<HostContext, "client" | "sidebar" | "state">;

export function restorePendingDraft(deps: RecoveryDeps, reason: string, title = "Exact draft restored"): string | null {
  const { promptRecovery } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  const restored = promptRecovery.failPending();
  if (restored === null) return null;
  input.value = restored;
  appendEntry({
    id: `prompt-recovery-${Date.now()}`,
    kind: "notice",
    title,
    body: `${sanitizeDiagnostic(reason)}\n\nYour words are back in the composer. Edit them, or press Ctrl+R to send them again. /login repairs a provider.`,
  });
  status.content = "The answer did not finish. Your words are back · ^R sends them again · /login repairs a provider";
  return restored;
}

/** The slice of an RPC event this hook reads; every field is optional on the wire. */
interface RecoveryEvent {
  type?: string;
  message?: { role?: string; stopReason?: string; errorMessage?: string };
  toolName?: string;
  args?: unknown;
}

/**
 * Subscribe to the Pi RPC event stream: keep the debug ring, track what
 * Keating is doing for the composer's frame, remember how the last assistant
 * message ended, and on `agent_end` either complete or restore the pending
 * prompt. Returns the unsubscribe function.
 */
export function attachRecoveryEvents(deps: RecoveryEventDeps): () => void {
  // Read deps.sidebar per event: the real sidebar is bound after this subscribes.
  const { client, state, promptRecovery } = deps;
  let terminalResponseError: string | null = null;
  const doing = (activity: Activity) => {
    state.activity = activity;
    deps.view.renderActivity();
  };
  return client.onEvent((event) => {
    const debugEvent = captureTuiDebugEvent(event);
    if (debugEvent) {
      state.runtimeDebugEvents.push(debugEvent);
      if (state.runtimeDebugEvents.length > RUNTIME_DEBUG_EVENT_LIMIT) state.runtimeDebugEvents.shift();
    }
    const candidate = event as RecoveryEvent | null;
    if (!candidate || typeof candidate !== "object") return;
    if (candidate.type === "agent_start") {
      terminalResponseError = null;
      doing(THINKING);
      return;
    }
    if (candidate.type === "message_update" && candidate.message?.role === "assistant") {
      doing(SPEAKING);
      return;
    }
    if (candidate.type === "tool_execution_start") {
      doing(toolActivity(candidate.toolName || "a tool", candidate.args));
      return;
    }
    if (candidate.type === "tool_execution_end") {
      doing(THINKING);
      return;
    }
    if (candidate.type === "message_end" && candidate.message?.role === "assistant") {
      terminalResponseError = candidate.message.stopReason === "error" || candidate.message.stopReason === "aborted"
        ? candidate.message.errorMessage || candidate.message.stopReason
        : null;
      return;
    }
    if (candidate.type !== "agent_end") return;
    inBackground(state, deps.sidebar.refreshSessions());
    if (!terminalResponseError) {
      promptRecovery.completePending();
      return;
    }
    if (restorePendingDraft(deps, terminalResponseError) !== null) state.heldActivity = NOT_FINISHED;
    deps.view.renderActivity();
  });
}
