import { describe, expect, test } from "bun:test";

import {
  TUI_COMMANDS,
  commandRow,
  sanitizeDiagnostic,
  transcriptEntriesFromMessages,
  transcriptMarkdown,
  transcriptText,
} from "../src/tui/view-model.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";

describe("TUI view model", () => {
  test("hydrates user, assistant, artifact, and failure entries from RPC history", () => {
    const entries = transcriptEntriesFromMessages([
      { role: "user", content: "Explain limits", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "Start with approach." }], stopReason: "stop", timestamp: 2 },
      {
        role: "toolResult",
        toolCallId: "goal-1",
        toolName: "set_learner_goal",
        content: [{ type: "text", text: "Goal saved" }],
        details: { goal: { title: "Calculus", steps: [{ title: "Limits", status: "active" }] } },
        isError: false,
        timestamp: 3,
      },
      {
        role: "toolResult",
        toolCallId: "read-1",
        toolName: "read",
        content: [{ type: "text", text: "OPENAI_API_KEY=supersecretvalue\u001b[31m" }],
        isError: true,
        timestamp: 4,
      },
    ]);

    expect(entries.map((entry) => entry.kind)).toEqual(["user", "assistant", "artifact", "error"]);
    expect(transcriptText(entries)).toContain("Goal: Calculus");
    expect(transcriptText(entries)).toContain("read failed");
    expect(transcriptText(entries)).toContain("OPENAI_API_KEY=[redacted]");
    expect(transcriptText(entries)).not.toContain("supersecretvalue");
  });

  test("hydrates an empty tool result as a failure instead of completion", () => {
    const entries = transcriptEntriesFromMessages([
      {
        role: "toolResult",
        toolCallId: "search-1",
        toolName: "web_search",
        content: undefined,
        details: undefined,
        isError: false,
        timestamp: 1,
      },
    ]);

    expect(entries).toEqual([
      expect.objectContaining({
        kind: "error",
        title: "web_search failed",
        body: "Tool execution ended without returning a result.",
      }),
    ]);
  });

  test("sanitizes and bounds runtime diagnostics", () => {
    const result = sanitizeDiagnostic(`{"ANTHROPIC_API_KEY":"secret-json-value","authorization":"Bearer abc.def.ghi"} ${"x".repeat(900)}`);
    expect(result).toContain('"ANTHROPIC_API_KEY":"[redacted]"');
    expect(result).not.toContain("secret-json-value");
    expect(result).toContain("Bearer [redacted]");
    expect(result.length).toBeLessThanOrEqual(700);
  });

  test("truncates transcript chrome while preserving the full response body", () => {
    const title = "A tool response title that is much wider than the available terminal transcript";
    const body = "This complete response must remain available even when its label is shortened.";
    const markdown = transcriptMarkdown(
      [{ id: "wide", kind: "tool", title, body }],
      null,
      createTuiPresentationProfile({ TERM: "xterm", KEATING_ASCII: "1" }),
      36,
    );
    expect(markdown).toContain("…");
    expect(markdown).not.toContain(title);
    expect(markdown).toContain(body);
  });

  test("exposes the connected product surfaces through the command catalog", () => {
    expect(TUI_COMMANDS.map(({ group, id }) => `${group} ${id}`)).toEqual([
      "Study new-session",
      "Study sessions",
      "Study review",
      "Study courses",
      "Study library",
      "Tutor model",
      "Tutor thinking",
      "Tutor abort",
      "Tutor retry",
      "Tutor share",
      "Keating setup",
      "Keating settings",
      "Keating onboarding",
      "Keating debug",
      "Keating shell",
    ]);
    // At 80 columns the palette has this much room beside the longest label.
    for (const { description } of TUI_COMMANDS) expect(description.length).toBeLessThanOrEqual(40);
    expect(commandRow(TUI_COMMANDS.find((command) => command.id === "sessions")!)).toEqual({
      group: "Study", label: "Sessions", detail: "Resume, rename or fork", hint: "^S",
    });
    expect(TUI_COMMANDS.find((command) => command.id === "setup")).toMatchObject({
      label: "Profile & setup",
      description: expect.stringContaining("name or profile image"),
    });
    expect(TUI_COMMANDS.find((command) => command.id === "library")?.shortcut).toBe("Ctrl+L");
  });
});
