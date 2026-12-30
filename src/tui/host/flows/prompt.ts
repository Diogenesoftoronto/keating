/**
 * Sending a prompt: slash-command routing, explicit shell, `@file` resolution,
 * failed-send recovery and retry.
 */
import { NOT_SENT, STARTING, THINKING } from "../../activity.js";
import { composerReferenceErrors, parseComposerInput, resolveComposerInput } from "../../composer.js";
import { type TuiPromptSendOutcome } from "../../prompt-recovery.js";
import { NO_MODEL, TUI_COMMANDS, type TuiCommand, sanitizeDiagnostic } from "../../view-model.js";
import { type CommandDeps, runCommandAndRefocus } from "./commands.js";
import { withQuotedCode, type QuotedPage } from "../../codebase/quoting.js";
import { showCodebase } from "./codebase.js";
import { composerCommands } from "./composer-hints.js";
import { showCommandPalette, showTranscriptSearch, showUiActions } from "./pickers.js";
import { connectProvider, showModelPicker } from "./provider.js";

export type PromptDeps = CommandDeps;

/** Other names a command answers to after a slash; each command also answers to its own id. */
const COMMAND_ALIASES: ReadonlyMap<string, TuiCommand["id"]> = new Map([["models", "model"], ["new", "new-session"], ["exit", "quit"]] as const);

/** Slash names for the surfaces that are not commands of their own. */
const SLASH_SURFACES: ReadonlyMap<string, (deps: PromptDeps) => Promise<void>> = new Map([
  ["commands", showCommandPalette],
  ["actions", showUiActions],
  ["find", showTranscriptSearch],
  ["search", showTranscriptSearch],
  // What Pi's own messages tell a learner to type.
  ["login", (deps) => connectProvider(deps)],
]);

const NOBODY_THERE = "Nothing can answer yet · ↵ connects a model · your question is kept";

/**
 * With no model connected there is nobody to ask. Offer to connect one first;
 * the question waits in the composer. False when there is a model.
 */
async function nobodyToAsk(deps: PromptDeps, question: string): Promise<boolean> {
  const { state, view } = deps;
  if (state.headerState.model !== NO_MODEL) return false;
  view.composer.value = question;
  await showModelPicker(deps, "Nothing can answer yet. Your question waits in the composer.");
  if (state.headerState.model === NO_MODEL) view.status.content = NOBODY_THERE;
  return true;
}

/** What went along with a question, as it stands under it. */
const quotedWords = ({ lines, repository, where }: QuotedPage) => (
  lines.length > 0 ? `With ${lines.map(({ path, startLine, endLine }) => `${path}:${startLine}${endLine > startLine ? `-${endLine}` : ""}`).join(", ")}` : `About ${repository}, ${where}`
);

export function presentPromptOutcome(deps: PromptDeps, outcome: TuiPromptSendOutcome, appendUser: boolean): void {
  const { state } = deps;
  const { appendEntry, idleStatus, renderActivity, status, composer: input } = deps.view;
  if (outcome.message === null) {
    appendEntry({
      id: `retry-none-${Date.now()}`,
      kind: "notice",
      title: "No failed prompt",
      body: "There is no preserved failed send to retry.",
    });
    return;
  }
  if (appendUser) {
    appendEntry({ id: `user-${Date.now()}`, kind: "user", title: "You", body: outcome.message });
  }
  if (outcome.ok) {
    input.value = "";
    if (!state.busy) status.content = idleStatus();
    return;
  }
  input.value = outcome.message;
  // Asked while the tutor was starting, before anyone knew.
  const nobody = state.headerState.model === NO_MODEL;
  appendEntry({
    id: `submit-error-${Date.now()}`,
    kind: "error",
    title: "Message not sent",
    body: nobody
      ? "No model is connected yet, so nothing could answer.\n\nYour question is back in the composer. Press Enter to connect a model."
      : `${sanitizeDiagnostic(outcome.error)}\n\nYour words are back in the composer. Edit them, or press Ctrl+R to send them again.`,
  });
  state.heldActivity = NOT_SENT;
  renderActivity();
  status.content = nobody ? NOBODY_THERE : "Message not sent. Your words are back · ^R sends them again · /login repairs a provider";
}

/** Show at once that a prompt is on its way; Pi's own events take over when it starts on it. */
function showSending({ state, view }: Pick<PromptDeps, "state" | "view">): void {
  if (state.busy) return;
  state.heldActivity = state.starting ? STARTING : THINKING;
  view.renderActivity();
}

export async function retryLastPrompt(deps: PromptDeps): Promise<void> {
  const { state, promptRecovery } = deps;
  const { status } = deps.view;
  const preserved = promptRecovery.draft;
  if (preserved !== null) {
    if (await nobodyToAsk(deps, preserved)) return;
    status.content = "Retrying the exact preserved prompt…";
    showSending(deps);
  }
  presentPromptOutcome(deps, await promptRecovery.retry(state.busy), false);
}

export async function runExplicitShell(deps: PromptDeps, command: string, draft: string): Promise<void> {
  const { client } = deps;
  const { appendEntry, setFocusArea, status, composer: input } = deps.view;
  if (!command.trim()) {
    input.value = draft;
    status.content = "Shell mode needs a command after the !";
    setFocusArea("composer");
    return;
  }
  if (!client.bash) {
    input.value = draft;
    appendEntry({ id: `shell-unavailable-${Date.now()}`, kind: "error", title: "Shell unavailable", body: "This version of Pi cannot run one for Keating. Your command is back in the composer." });
    setFocusArea("composer");
    return;
  }
  appendEntry({ id: `shell-command-${Date.now()}`, kind: "user", title: "Shell", body: `$ ${command}` });
  status.content = `Running ${command.slice(0, 80)}…`;
  try {
    const result = await client.bash(command);
    const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const output = typeof record.output === "string" ? record.output : sanitizeDiagnostic(result);
    const exitCode = typeof record.exitCode === "number" ? record.exitCode : undefined;
    const cancelled = record.cancelled === true;
    const detail = cancelled ? "Cancelled" : exitCode === undefined ? "Completed" : `Exit code ${exitCode}`;
    appendEntry({
      id: `shell-result-${Date.now()}`,
      kind: cancelled || (exitCode !== undefined && exitCode !== 0) ? "error" : "tool",
      title: cancelled ? "Shell command cancelled" : exitCode !== undefined && exitCode !== 0 ? `Shell command failed (${exitCode})` : "Shell output",
      body: output || "(no output)",
      detail,
    });
    setFocusArea("composer");
  } catch (error) {
    input.value = draft;
    appendEntry({ id: `shell-error-${Date.now()}`, kind: "error", title: "Shell command failed", body: `${sanitizeDiagnostic(error)}\n\nThe exact command is back in the composer.` });
    status.content = "Shell command failed. Edit the preserved command and retry.";
    setFocusArea("composer");
  }
}

export async function submit(deps: PromptDeps, raw: string): Promise<void> {
  const { cwd, state, promptRecovery } = deps;
  const { appendEntry, status, composer: input } = deps.view;
  const message = raw.trim();
  if (!message) return;
  const parsed = parseComposerInput(raw, composerCommands(state.knownPiCommands));
  input.value = "";
  if (parsed.mode === "shell") {
    // It may print the very code a question on that page is about.
    state.study?.asked();
    await runExplicitShell(deps, parsed.shellCommand ?? "", raw);
    return;
  }
  if (parsed.mode === "command") {
    const name = parsed.commandName ?? "";
    const surface = SLASH_SURFACES.get(name);
    if (surface) return surface(deps);
    const command = TUI_COMMANDS.find(({ id }) => id === (COMMAND_ALIASES.get(name) ?? name));
    if (command?.id === "codebase" && parsed.commandArgument?.trim()) return showCodebase(deps, parsed.commandArgument.trim());
    if (command) return runCommandAndRefocus(deps, command);
  } else if (await nobodyToAsk(deps, raw)) return;
  const resolved = await resolveComposerInput(parsed, cwd);
  const referenceErrors = composerReferenceErrors(resolved);
  if (referenceErrors.length > 0) {
    input.value = raw;
    appendEntry({ id: `composer-reference-error-${Date.now()}`, kind: "error", title: "File reference not sent", body: `${referenceErrors.join("\n")}\n\nYour words are back in the composer. Mend the @ path and press Enter again.` });
    status.content = "The file could not be attached. Your words are back in the composer.";
    return;
  }
  // Asked in front of a codebase, a question takes along what is on the page.
  const quoted = parsed.mode === "prompt" && state.studying ? state.study?.quote() ?? null : null;
  // Wherever it is asked, the tutor's answer is help with whatever waits on that page.
  state.study?.asked();
  if (quoted) deps.view.setStudying(false);
  const attached = resolved.fileReferences.filter((reference) => reference.content !== undefined);
  appendEntry({
    id: `user-${Date.now()}`,
    kind: "user",
    title: "You",
    body: raw,
    ...(attached.length > 0 || quoted ? { detail: [
      ...(attached.length > 0 ? [`Attached ${attached.length} file${attached.length === 1 ? "" : "s"}: ${attached.map((reference) => reference.path).join(", ")}`] : []),
      ...(quoted ? [quotedWords(quoted)] : []),
    ].join(" · ") } : {}),
  });
  // A Pi command may finish without the tutor ever starting on an answer.
  if (parsed.mode !== "command") showSending(deps);
  presentPromptOutcome(deps, await promptRecovery.send(raw, state.busy, quoted ? withQuotedCode(resolved.prompt, quoted) : resolved.prompt), false);
}
