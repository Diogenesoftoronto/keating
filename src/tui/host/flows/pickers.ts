/**
 * Selector dialogs that navigate or insert: transcript search, the command
 * palette, document actions and the `@file` reference picker.
 */
import { basename, dirname } from "node:path";
import { activeComposerFileReference, projectFileSuggestions } from "../../composer.js";
import { searchPhrases, searchTranscript } from "../../search.js";
import { TUI_COMMANDS, type TranscriptEntry, commandOption, commandRow } from "../../view-model.js";
import type { DialogChoice } from "../dialogs.js";
import { type CommandDeps, runCommandAndRefocus } from "./commands.js";
import { busySurfaceNotice, chooseFrom } from "./common.js";

export type PickerDeps = CommandDeps;

/** Matches listed for one search; past these, another word finds it faster than reading on. */
const SEARCH_LIMIT = 200;

export async function showTranscriptSearch(deps: PickerDeps): Promise<void> {
  const { state, dialogs } = deps;
  const { appendEntry, hasConversation, setFocusArea, setStudying, status } = deps.view;
  const { marks } = deps.theme.profile;
  if (!hasConversation()) {
    appendEntry({ id: `search-empty-${Date.now()}`, kind: "notice", title: "Transcript is empty", body: "There is something to search once a question has been asked." });
    return;
  }
  const { entries } = state;
  const show = ({ kind, title, body }: TranscriptEntry, index: number, excerpt = body.replace(/\s+/g, " ").trim().slice(0, 140)): DialogChoice => ({
    option: `${index + 1}. ${title} · ${body.replace(/\s+/g, " ").slice(0, 100)}`,
    row: { lead: `${marks[kind]} `, label: title, ...(excerpt ? { detail: excerpt } : {}) },
  });
  let phrases: readonly string[] = [];
  const entry = await chooseFrom(dialogs, "Search the transcript", entries, (candidate, index) => show(candidate, index), {
    initialFocus: "filter",
    find(query) {
      phrases = searchPhrases(query);
      return phrases.length > 0 ? searchTranscript(entries, query, SEARCH_LIMIT).map((match) => show(match.entry, match.index, match.excerpt)) : undefined;
    },
  });
  if (!entry) return;
  const index = entries.indexOf(entry);
  setStudying(false);
  deps.view.revealEntry(index, phrases);
  setFocusArea("transcript");
  status.content = `Entry ${index + 1} of ${entries.length} · ↑/↓ scroll · End newest · ^F search again`;
}

export async function showCommandPalette(deps: PickerDeps): Promise<void> {
  const { state, dialogs } = deps;
  const { setFocusArea, composer: input } = deps.view;
  const piCommands = state.knownPiCommands
    .map(({ name, description }) => ({ name: name.replace(/^\//, ""), description }))
    .filter(({ name }) => !TUI_COMMANDS.some((local) => local.id === name));
  const chosen = await chooseFrom(dialogs, "Keating commands", [...TUI_COMMANDS, ...piCommands], (command) => ("id" in command
    ? { option: commandOption(command), row: commandRow(command) }
    : {
      option: `/${command.name}  —  ${command.description ?? "Pi command"}`,
      row: { group: "Pi", label: `/${command.name}`, ...(command.description ? { detail: command.description } : {}) },
    }
  ));
  if (!chosen) return;
  if ("id" in chosen) {
    await runCommandAndRefocus(deps, chosen);
    return;
  }
  input.value = `/${chosen.name} `;
  setFocusArea("composer");
}

export async function showUiActions(deps: PickerDeps): Promise<void> {
  const { state, dialogs } = deps;
  const { appendEntry } = deps.view;
  if (!state.activeUiDocument) {
    appendEntry({ id: `ui-none-${Date.now()}`, kind: "notice", title: "No active document", body: "Quizzes, decks and plans put what can be done with them here." });
    return;
  }
  if (state.activeUiControls.length === 0) {
    appendEntry({ id: `ui-readonly-${Date.now()}`, kind: "notice", title: "Document is read-only", body: "It has nothing left to do from the terminal." });
    return;
  }
  const control = await chooseFrom(dialogs, state.activeUiDocument.title || "Document", state.activeUiControls, ({ label, description }, index) => ({
    option: `${index + 1}. ${label}${description ? ` — ${description}` : ""}`,
    row: { lead: `${index + 1}  `, label, ...(description ? { detail: description } : {}) },
  }));
  await control?.run();
}

export async function showFileReferencePicker(deps: PickerDeps): Promise<void> {
  const { cwd, dialogs } = deps;
  const { status, composer: input } = deps.view;
  if (busySurfaceNotice(deps, "File reference picker")) return;
  const draft = input.value;
  const activeReference = activeComposerFileReference(draft);
  if (!activeReference) return;
  status.content = "Finding project files…";
  const suggestions = await projectFileSuggestions(cwd, activeReference.query);
  if (suggestions.length === 0) {
    status.content = `No project file matches @${activeReference.query} · The question is as you left it`;
    input.focus();
    return;
  }
  const selected = await chooseFrom(dialogs, "Attach a project file", suggestions, (path) => ({
    option: path,
    row: { label: basename(path), ...(dirname(path) === "." ? {} : { detail: dirname(path) }) },
  }));
  if (!selected) return;
  const escaped = selected.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const token = /\s/.test(selected) ? `@"${escaped}"` : `@${escaped}`;
  input.value = `${draft.slice(0, activeReference.start)}${token}${draft.slice(activeReference.end)}`;
  status.content = `${token} goes along with the question · ↵ ask`;
  input.focus();
}
