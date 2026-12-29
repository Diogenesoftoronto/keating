import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  activeComposerFileReference,
  commandSuggestions,
  completedCommand,
  composerReferenceErrors,
  parseComposerInput,
  projectFileSuggestions,
  resolveComposerInput,
} from "../src/tui/composer.js";

describe("TUI composer grammar", () => {
  test("distinguishes prompts, slash commands, and explicit shell mode", () => {
    expect(parseComposerInput("Explain limits").mode).toBe("prompt");
    expect(parseComposerInput("/courses").commandName).toBe("courses");
    expect(parseComposerInput("! git status")).toMatchObject({ mode: "shell", shellCommand: "git status" });
  });

  test("ranks slash completions without requiring an exact prefix", () => {
    const suggestions = commandSuggestions("/set", [{ name: "sessions" }, { name: "settings" }, { name: "courses" }]);
    expect(suggestions[0]?.name).toBe("settings");
  });

  test("offers commands in their own order before anything is typed, and finishes the one begun", () => {
    const commands = [{ name: "sessions" }, { name: "settings" }, { name: "/skill:review" }, { name: "courses" }];
    expect(commandSuggestions("", commands).map((command) => command.name)).toEqual(["sessions", "settings", "/skill:review", "courses"]);
    expect(completedCommand("/set", commands)).toBe("/settings ");
    expect(completedCommand("/SKI", commands)).toBe("/skill:review ");
    for (const raw of ["/", "/zzz", "/settings now", "/settings ", "plain", ""]) expect(completedCommand(raw, commands)).toBeNull();
  });

  test("expands bounded text references and preserves failures", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-composer-"));
    await mkdir(join(cwd, "notes"));
    await writeFile(join(cwd, "notes", "limits.md"), "# Limits\n\nA limit describes approach.", "utf8");
    const resolved = await resolveComposerInput(parseComposerInput("Explain @notes/limits.md"), cwd);
    expect(resolved.prompt).toContain("<file path=\"notes/limits.md\">");
    expect(resolved.prompt).toContain("A limit describes approach.");
    expect(composerReferenceErrors(resolved)).toEqual([]);

    const missing = await resolveComposerInput(parseComposerInput("Explain @missing.md"), cwd);
    expect(composerReferenceErrors(missing)).toHaveLength(1);
    expect(missing.prompt).toBe("Explain @missing.md");
  });

  test("discovers project files for an active @ reference", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-composer-picker-"));
    await mkdir(join(cwd, "notes"));
    await mkdir(join(cwd, "node_modules"));
    await writeFile(join(cwd, "notes", "limits guide.md"), "Limits", "utf8");
    await writeFile(join(cwd, "node_modules", "hidden.ts"), "hidden", "utf8");

    expect(activeComposerFileReference("Compare @notes/lim")).toEqual({
      start: 8,
      end: 18,
      query: "notes/lim",
    });
    expect(await projectFileSuggestions(cwd, "limits")).toEqual(["notes/limits guide.md"]);
  });

  test("accepts quoted and escaped-space references", () => {
    expect(parseComposerInput('Explain @"notes/limits guide.md"').fileReferences[0]?.path).toBe("notes/limits guide.md");
    expect(parseComposerInput("Explain @notes/limits\\ guide.md").fileReferences[0]?.path).toBe("notes/limits guide.md");
  });
});
