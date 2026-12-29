import { documentsFromMessage, splitAssistantOpenUiDocuments, TUI_SUBMISSION_MESSAGE } from "./ui/assistant-documents.js";
import { uiDocumentPresentation } from "./ui/render.js";
import { toolResultCard } from "../core/cards.js";
import { withoutQuotedCode } from "./codebase/quoting.js";
import type { SacredMenuRow } from "./sacred-menu.js";
import { createTuiPresentationProfile, type TuiPresentationProfile } from "./terminal-profile.js";
import {
  hasMeaningfulToolResult,
  MISSING_TOOL_RESULT_MESSAGE,
} from "./tool-result.js";

export type TranscriptEntryKind = "user" | "assistant" | "tool" | "artifact" | "notice" | "error";

export interface TranscriptEntry {
  id: string;
  kind: TranscriptEntryKind;
  title: string;
  body: string;
  detail?: string;
}

/** What the header holds for a model when none that is connected can answer. */
export const NO_MODEL = "model unavailable";

export interface TuiHeaderState {
  /** `provider/model`, `NO_MODEL` when none can answer, or empty until that is known. */
  model: string;
  thinking: string;
  session: string;
  busy: boolean;
}

export const EMPTY_HEADER_STATE: TuiHeaderState = {
  model: "",
  thinking: "off",
  session: "new session",
  busy: false,
};

export interface TuiCommand {
  id: "onboarding" | "setup" | "sessions" | "library" | "review" | "courses" | "codebase" | "share" | "settings" | "debug" | "model" | "thinking" | "new-session" | "abort" | "retry" | "shell" | "quit";
  label: string;
  /** What the palette files it under. */
  group: "Study" | "Tutor" | "Keating";
  shortcut?: string;
  /** Few enough words to stand beside the label at 80 columns. */
  description: string;
}

/** In the order they are read: what a learner does, how the tutor answers, how Keating is set up. */
export const TUI_COMMANDS: readonly TuiCommand[] = [
  { group: "Study", id: "new-session", label: "New session", shortcut: "Ctrl+N", description: "Start fresh; this one stays saved" },
  { group: "Study", id: "sessions", label: "Sessions", shortcut: "Ctrl+S", description: "Resume, rename or fork" },
  { group: "Study", id: "review", label: "Review", description: "Due cards and fading topics" },
  { group: "Study", id: "courses", label: "Courses", shortcut: "Ctrl+O", description: "Pick up a lesson" },
  { group: "Study", id: "codebase", label: "Learn a codebase", shortcut: "Ctrl+G", description: "A map, a course and its story" },
  { group: "Study", id: "library", label: "Library", shortcut: "Ctrl+L", description: "Plans, maps, decks and exports" },
  { group: "Tutor", id: "model", label: "Select model", shortcut: ":m", description: "Choose which model answers" },
  { group: "Tutor", id: "thinking", label: "Change thinking", shortcut: "Ctrl+T", description: "Cycle the reasoning level" },
  { group: "Tutor", id: "abort", label: "Stop response", shortcut: "Ctrl+X", description: "End the answer in progress" },
  { group: "Tutor", id: "retry", label: "Retry last prompt", shortcut: "Ctrl+R", description: "Send the last failed draft again" },
  { group: "Tutor", id: "share", label: "Share session", description: "Publish a read-only copy" },
  { group: "Keating", id: "setup", label: "Profile & setup", description: "Name, image, provider and runtime" },
  { group: "Keating", id: "settings", label: "Settings", description: "Model, runtime and privacy" },
  { group: "Keating", id: "onboarding", label: "Replay onboarding", description: "Take the keyboard tour again" },
  { group: "Keating", id: "debug", label: "Debug service", description: "Context, events, tools, processes" },
  { group: "Keating", id: "shell", label: "Classic Pi shell", description: "Leave for Pi's own interface" },
  { group: "Keating", id: "quit", label: "Quit", shortcut: "Ctrl+C", description: "Leave; this session stays saved" },
] as const;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function messageText(message: unknown): string {
  const content = asRecord(message).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const candidate = asRecord(part);
      return candidate.type === "text" && typeof candidate.text === "string" ? candidate.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function stableId(prefix: string, message: Record<string, unknown>, index: number): string {
  const timestamp = typeof message.timestamp === "number" ? message.timestamp : index;
  const toolCall = typeof message.toolCallId === "string" ? `-${message.toolCallId}` : "";
  return `${prefix}-${timestamp}-${index}${toolCall}`;
}

export function sanitizeDiagnostic(value: unknown, maxLength = 700): string {
  let text: string;
  if (typeof value === "string") text = value;
  else if (value instanceof Error) text = value.message;
  else {
    try { text = JSON.stringify(value); }
    catch { text = String(value); }
  }

  const clean = text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/gi, "$1-[redacted]")
    .replace(/(["']?[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)["']?\s*:\s*)["']?([^"',\s}]+)/g, "$1\"[redacted]\"")
    .replace(/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD))\s*[=:]\s*([^\s,;]+)/g, "$1=[redacted]")
    .trim();
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean;
}

export function transcriptEntriesFromMessages(messages: readonly unknown[]): TranscriptEntry[] {
  return messages.flatMap((raw, index): TranscriptEntry[] => {
    const message = asRecord(raw);
    const role = message.role;
    const body = messageText(message).trim();
    if (role === "user" && body) {
      const { words, repository } = withoutQuotedCode(body);
      return [{ id: stableId("user", message, index), kind: "user", title: "You", body: words, ...(repository ? { detail: `With code from ${repository}` } : {}) }];
    }
    if (role === "assistant") {
      const entries: TranscriptEntry[] = [];
      const prepared = splitAssistantOpenUiDocuments(body);
      if (prepared.content) entries.push({ id: stableId("assistant", message, index), kind: "assistant", title: "Keating", body: prepared.content });
      for (const [documentIndex, document] of documentsFromMessage(message).entries()) {
        const presentation = uiDocumentPresentation(document);
        entries.push({ id: `${stableId("document", message, index)}-${documentIndex}`, kind: "artifact", title: presentation.heading, body: presentation.body.join("\n") });
      }
      if ((message.stopReason === "error" || message.stopReason === "aborted") && typeof message.errorMessage === "string") {
        entries.push({
          id: stableId("assistant-error", message, index),
          kind: "error",
          title: message.stopReason === "aborted" ? "Response stopped" : "Response failed",
          body: sanitizeDiagnostic(message.errorMessage),
        });
      }
      return entries;
    }
    if (role === "custom" && message.customType === TUI_SUBMISSION_MESSAGE) {
      const summary = asRecord(message.details).learnerSummary;
      return [{ id: stableId("submission", message, index), kind: "user", title: "Your activity response", body: typeof summary === "string" ? summary : "Activity response submitted for tutor feedback." }];
    }
    if (role === "toolResult") {
      const toolName = typeof message.toolName === "string" ? message.toolName : "tool";
      const missingResult =
        !hasMeaningfulToolResult(message.content) &&
        !hasMeaningfulToolResult(message.details);
      if (message.isError || missingResult) {
        return [{
          id: stableId("tool-error", message, index),
          kind: "error",
          title: `${toolName} failed`,
          body: sanitizeDiagnostic(
            missingResult
              ? MISSING_TOOL_RESULT_MESSAGE
              : body || message.details || "The tool did not return a diagnostic.",
          ),
        }];
      }
      const card = toolResultCard(toolName, { content: message.content, details: message.details });
      return [{
        id: stableId("tool-result", message, index),
        kind: card ? "artifact" : "tool",
        title: card ? card.heading : toolName,
        body: card?.body.join("\n") || body || "Completed",
      }];
    }
    return [];
  });
}

function entryMark(kind: TranscriptEntryKind, profile: TuiPresentationProfile): string {
  return profile.marks[kind];
}

/** Caret appended to the in-progress assistant entry so streaming reads as live. */
export const STREAM_CARET = "▌";

export function streamCaret(profile: TuiPresentationProfile): string {
  return profile.design.glyphMode === "ascii" ? "_" : STREAM_CARET;
}

/** Entries whose whole payload fits one line collapse to a single labelled row. */
const INLINE_BODY_LIMIT = 72;

function isInlineBody(body: string): boolean {
  const trimmed = body.trim();
  return trimmed.length > 0 && !trimmed.includes("\n") && trimmed.length <= INLINE_BODY_LIMIT;
}

export function transcriptEntryText(
  entry: TranscriptEntry,
  profile = createTuiPresentationProfile(),
): string {
  const mark = entryMark(entry.kind, profile);
  const detail = entry.detail ? `\n  ${entry.detail}` : "";
  if (entry.kind === "user") {
    return `${entry.body.split("\n").map((line) => `${mark} ${line}`.trimEnd()).join("\n")}${detail}`;
  }
  if (entry.kind !== "assistant" && isInlineBody(entry.body)) {
    return `${mark} ${entry.title}  ·  ${entry.body.trim()}${detail}`;
  }
  return `${mark} ${entry.title}\n${entry.body}${detail}`;
}

export const TRANSCRIPT_EMPTY_TEXT =
  "Ask a question, continue a learning goal, or press Ctrl+P to explore commands.";

export function transcriptText(
  entries: readonly TranscriptEntry[],
  streaming?: TranscriptEntry | null,
  profile = createTuiPresentationProfile(),
): string {
  const all = streaming ? [...entries, streaming] : entries;
  if (all.length === 0) return TRANSCRIPT_EMPTY_TEXT;
  return all.map((entry) => transcriptEntryText(entry, profile)).join("\n\n");
}

export function commandOption(command: TuiCommand): string {
  return `${command.label}${command.shortcut ? `  ·  ${command.shortcut}` : ""}  —  ${command.description}`;
}

/** A command as the palette lists it. */
export function commandRow({ group, label, description, shortcut }: TuiCommand): SacredMenuRow {
  return { group, label, detail: description, ...(shortcut ? { hint: shortcut.replace("Ctrl+", "^") } : {}) };
}
