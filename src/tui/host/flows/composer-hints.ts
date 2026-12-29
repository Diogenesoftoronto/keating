/**
 * Live status-line hints while the learner types: slash-command suggestions,
 * shell mode, and `@file` reference recognition. Pure presentation; it never
 * changes the composer text.
 */
import {
  activeComposerFileReference,
  commandSuggestions,
  parseComposerInput,
  type ComposerCommand,
} from "../../composer.js";
import { TUI_COMMANDS } from "../../view-model.js";
import type { HostContext } from "../context.js";

export type ComposerHintDeps = Pick<HostContext, "dialogs" | "state" | "view">;

/** Commands the composer recognises: local ones, `/models` and `/login`, then whatever Pi advertises. */
export function composerCommands(piCommands: readonly ComposerCommand[]): ComposerCommand[] {
  return [
    ...TUI_COMMANDS.map((command) => ({ name: command.id, description: command.description })),
    { name: "models", description: "Choose which model answers" },
    { name: "login", description: "Connect or repair a provider" },
    ...piCommands,
  ];
}

/** The hint for the current composer text, or null when the idle hints apply. */
export function composerHint(text: string, piCommands: readonly ComposerCommand[]): string | null {
  const commands = composerCommands(piCommands);
  const parsed = parseComposerInput(text, commands);
  const activeReference = activeComposerFileReference(text);
  if (parsed.mode === "command" && !parsed.commandArgument) {
    const name = parsed.commandName;
    const [best, ...others] = commandSuggestions(name ?? "", commands, 5).map((suggestion) => `/${suggestion.name.replace(/^\//, "")}`);
    if (!best) return "No command by that name; Pi gets it as you typed it · ^P commands";
    if (!name) return [best, ...others, "^P commands"].join(" · ");
    return [best === `/${name}` ? `↵ run ${best}` : `tab ${best}`, ...others].join(" · ");
  }
  if (parsed.mode === "shell") return "Shell mode · ↵ run what follows the ! · ^X stop it";
  if (activeReference || parsed.fileReferences.length > 0) {
    const reference = activeReference ? `@${activeReference.query}` : parsed.fileReferences.at(-1)!.token;
    return `${activeReference?.query === "" ? "@ names a project file" : `${reference} goes along with the question`} · tab browse files · ↵ ask`;
  }
  return null;
}

/** Composer INPUT handler: updates the status line unless a dialog or response owns it. */
export function updateComposerHint(deps: ComposerHintDeps): void {
  const { dialogs, state, view } = deps;
  if (dialogs.isOpen() || state.busy) return;
  view.status.content = composerHint(view.composer.value, state.knownPiCommands) ?? view.idleStatus();
}
