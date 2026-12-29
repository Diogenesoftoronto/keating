import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { attachRecoveryEvents, restorePendingDraft, RUNTIME_DEBUG_EVENT_LIMIT } from "../src/tui/host/flows/recovery.js";
import { exitToShell, runCommand, runCommandAndRefocus } from "../src/tui/host/flows/commands.js";
import { refreshKnownPiCommands } from "../src/tui/host/flows/common.js";
import { composerCommands } from "../src/tui/host/flows/composer-hints.js";
import { showCommandPalette, showFileReferencePicker, showTranscriptSearch, showUiActions } from "../src/tui/host/flows/pickers.js";
import { presentPromptOutcome, retryLastPrompt, runExplicitShell, submit } from "../src/tui/host/flows/prompt.js";
import { showDebug, showSettings } from "../src/tui/host/flows/settings.js";
import { inBackground } from "../src/tui/host/state.js";
import { SPEAKING, THINKING } from "../src/tui/activity.js";
import { NO_MODEL, TUI_COMMANDS, type TranscriptEntry } from "../src/tui/view-model.js";
import { TUI_DEBUG_ACTIONS } from "../src/tui/debug.js";
import { TUI_SETTINGS_ACTIONS } from "../src/tui/settings.js";
import { PI_UI_ACTION_COMMAND } from "../src/tui/ui/rpc-action-transport.js";
import type { OpenTuiExitResult } from "../src/tui/shell-handoff.js";
import { choose, createFlowHarness, type FlowHarness } from "./tui-host-harness.js";

let harness: FlowHarness | undefined;
afterEach(async () => { await harness?.destroy(); harness = undefined; });

const entry = (id: string, title: string, body = ""): TranscriptEntry => ({ id, kind: "notice", title, body });
/** A turn of the conversation, which takes the home screen's place. */
const said = (id: string, title: string, body: string): TranscriptEntry => ({ id, kind: "user", title, body });

describe("showCommandPalette", () => {
  test("lists every local command first, then Pi commands, and runs the chosen local command", async () => {
    harness = await createFlowHarness();
    harness.state.knownPiCommands = [{ name: "skill:review", description: "Run a review" }, { name: "sessions" }];
    harness.script(choose("Change thinking"));
    await showCommandPalette(harness.ctx);
    const dialog = harness.dialogs[0]!;
    expect(dialog.title).toBe("Keating commands");
    const options = dialog.kind === "select" ? dialog.options : [];
    expect(options).toHaveLength(TUI_COMMANDS.length + 1); // "sessions" duplicates a local command and is dropped
    expect(options.at(-1)).toBe("/skill:review  —  Run a review");
    expect(harness.calls.controller).toContainEqual(["cycleThinking"]);
    expect(harness.state.interaction.focusArea).toBe("composer");
  });

  test("choosing a Pi command prefills the composer and focuses it", async () => {
    harness = await createFlowHarness();
    harness.state.knownPiCommands = [{ name: "/skill:review", description: "Run a review" }];
    harness.script(choose("/skill:review"));
    await showCommandPalette(harness.ctx);
    expect(harness.composer.value).toBe("/skill:review ");
  });
});

describe("showTranscriptSearch / showUiActions", () => {
  test("search offers numbered entries, jumps, and focuses the transcript", async () => {
    harness = await createFlowHarness();
    harness.ctx.view.appendEntry(said("a", "Alpha", "first body"));
    harness.ctx.view.appendEntry(said("b", "Beta", "second   body"));
    harness.script(choose("Beta"));
    await showTranscriptSearch(harness.ctx);
    const dialog = harness.dialogs[0]!;
    if (dialog.kind !== "select") throw new Error("expected a list");
    expect(dialog.options).toEqual(["1. Alpha · first body", "2. Beta · second body"]);
    expect([...dialog.presentation.rows!.values()].map(({ label, detail }) => [label, detail])).toEqual([["Alpha", "first body"], ["Beta", "second body"]]);
    // Typing looks through whole turns, and answers with the part that matched.
    expect(dialog.presentation.find!("second").map(({ option, row }) => [option, row.detail])).toEqual([["2. Beta · second body", "second body"]]);
    expect(harness.state.interaction.focusArea).toBe("transcript");
    expect(harness.status()).toContain("Entry 2 of 2");
  });

  test("with no conversation yet it explains instead of opening a dialog", async () => {
    harness = await createFlowHarness();
    await showTranscriptSearch(harness.ctx);
    // The notice itself is not something to search either.
    await showTranscriptSearch(harness.ctx);
    expect(harness.dialogs).toEqual([]);
    expect(harness.entryTitles()).toEqual(["Transcript is empty", "Transcript is empty"]);
    expect(harness.ctx.view.atHome()).toBe(true);
  });

  test("document actions run the chosen control; no document and read-only are explained", async () => {
    harness = await createFlowHarness();
    await showUiActions(harness.ctx);
    expect(harness.entryTitles()).toEqual(["No active document"]);
    const ran: string[] = [];
    harness.state.activeUiDocument = { id: "doc", title: "Quiz" } as never;
    harness.state.activeUiControls = [];
    await showUiActions(harness.ctx);
    expect(harness.entryTitles().at(-1)).toBe("Document is read-only");
    harness.state.activeUiControls = [
      { id: "a", label: "Answer", description: "write", run: async () => { ran.push("a"); } },
      { id: "b", label: "Hint", run: async () => { ran.push("b"); } },
    ];
    harness.script(choose("Hint"));
    await showUiActions(harness.ctx);
    expect(harness.dialogs[0]!.title).toBe("Quiz");
    expect(harness.dialogs[0]!.kind === "select" && harness.dialogs[0].options).toEqual(["1. Answer — write", "2. Hint"]);
    expect(ran).toEqual(["b"]);
  });

  test("the learner is waited for only where there is something for them to do", async () => {
    harness = await createFlowHarness();
    const { surface } = harness.ctx;
    const holding = (id: string, ...types: string[]) => ({ id, title: "Quiz", nodes: types.map((type) => ({ type })) }) as never;
    const [take, file] = [{ id: "take", label: "Take quiz", run: async () => {} }, { id: "export", label: "Export evidence", aside: true, run: async () => {} }];
    surface.setUiDocument(holding("lesson", "deck", "quiz"), [take, file]);
    expect(harness.parts.signal.activity?.label).toBe("Cards ready");
    surface.setUiDocument(holding("lesson", "callout", "quiz"), [take, file]);
    expect(harness.parts.signal.activity?.label).toBe("Quiz ready");
    expect(harness.status()).toContain("^U 1 action ");
    // The paperwork that is left when a quiz is over stays in the list, and nothing points there.
    for (const document of [holding("lesson", "callout"), holding("an older one", "quiz")]) {
      surface.setUiDocument(document, [file]);
      expect(harness.status()).not.toContain("^U");
      expect(harness.parts.signal.activity).toBeNull();
    }
    harness.script(choose("Export evidence"));
    await showUiActions(harness.ctx);
    expect(harness.dialogs).toHaveLength(1);
  });
});

describe("showFileReferencePicker", () => {
  test("replaces the active @reference with the chosen file and refocuses the composer", async () => {
    harness = await createFlowHarness();
    await mkdir(join(harness.cwd, "notes"), { recursive: true });
    await writeFile(join(harness.cwd, "notes", "essay.md"), "text");
    harness.composer.value = "read @notes/es please";
    // The active reference ends at the cursor, which is the end of the draft here.
    harness.composer.value = "read @notes/es";
    harness.script(choose("essay.md"));
    await showFileReferencePicker(harness.ctx);
    const dialog = harness.dialogs[0]!;
    expect(dialog.title).toBe("Attach a project file");
    expect(dialog.kind === "select" && dialog.presentation.rows!.get("notes/essay.md")).toEqual({ label: "essay.md", detail: "notes" });
    expect(harness.composer.value).toBe("read @notes/essay.md");
    expect(harness.status()).toContain("@notes/essay.md goes along with the question");
  });

  test("no matches leaves the draft alone", async () => {
    harness = await createFlowHarness();
    harness.composer.value = "see @zzzz-no-such";
    await showFileReferencePicker(harness.ctx);
    expect(harness.dialogs).toEqual([]);
    expect(harness.composer.value).toBe("see @zzzz-no-such");
    expect(harness.status()).toContain("No project file matches @zzzz-no-such");
  });
});

describe("runCommand", () => {
  test("new-session confirms when the transcript has content and refreshes the sidebar", async () => {
    harness = await createFlowHarness();
    harness.ctx.view.appendEntry(entry("a", "Alpha"));
    harness.script(choose("Yes"));
    await runCommand(harness.ctx, TUI_COMMANDS.find((c) => c.id === "new-session")!);
    expect(harness.dialogs[0]!.title).toBe("Start a new session?");
    expect(harness.calls.controller).toContainEqual(["newSession"]);
    expect(harness.calls.sidebar).toEqual(["refreshSessions"]);
  });

  test("new-session on an empty transcript skips the confirmation; declining does nothing", async () => {
    harness = await createFlowHarness();
    await runCommand(harness.ctx, TUI_COMMANDS.find((c) => c.id === "new-session")!);
    expect(harness.dialogs).toEqual([]);
    expect(harness.calls.controller).toContainEqual(["newSession"]);
    harness.ctx.view.appendEntry(entry("a", "Alpha"));
    harness.calls.controller.length = 0;
    harness.script(choose("No"));
    await runCommand(harness.ctx, TUI_COMMANDS.find((c) => c.id === "new-session")!);
    expect(harness.calls.controller).toEqual([]);
  });

  test("abort stops the response and restores the accepted draft", async () => {
    harness = await createFlowHarness();
    await harness.ctx.promptRecovery.send("my question", false);
    await runCommand(harness.ctx, TUI_COMMANDS.find((c) => c.id === "abort")!);
    expect(harness.calls.controller).toContainEqual(["abort"]);
    expect(harness.composer.value).toBe("my question");
    expect(harness.entryTitles()).toEqual(["Stopped draft restored"]);
  });

  test("the command that document actions travel by is not offered to the learner", async () => {
    harness = await createFlowHarness({ client: { getCommands: async () => [
      { name: PI_UI_ACTION_COMMAND, source: "extension" }, { name: `/${PI_UI_ACTION_COMMAND}`, source: "extension" }, { name: "explain", description: "Explain it", source: "prompt" },
    ] } });
    await refreshKnownPiCommands(harness.ctx);
    expect(harness.state.knownPiCommands).toEqual([{ name: "explain", description: "Explain it", source: "prompt" }]);
  });

  test("runCommandAndRefocus returns focus to the composer", async () => {
    harness = await createFlowHarness();
    harness.state.interaction = { ...harness.state.interaction, focusArea: "transcript" };
    await runCommandAndRefocus(harness.ctx, TUI_COMMANDS.find((c) => c.id === "thinking")!);
    expect(harness.state.interaction.focusArea).toBe("composer");
  });

  test("exitToShell settles with the session path, destroys the renderer, and stops the client", async () => {
    harness = await createFlowHarness({ client: { stop: async () => {} } });
    let settled: OpenTuiExitResult | undefined;
    harness.state.settle = (result) => { settled = result; };
    await exitToShell(harness.ctx);
    expect(settled).toEqual({ action: "shell", sessionPath: "/sessions/current.jsonl" });
    expect(harness.state.settled).toBe(true);
    expect(harness.calls.client.map(([name]) => name)).toContain("stop");
  });

  test("a settled host no longer steals focus after a command", async () => {
    harness = await createFlowHarness();
    harness.state.settled = true;
    harness.state.interaction = { ...harness.state.interaction, focusArea: "transcript" };
    await runCommandAndRefocus(harness.ctx, TUI_COMMANDS.find((c) => c.id === "thinking")!);
    expect(harness.state.interaction.focusArea).toBe("transcript");
  });
});

describe("showSettings / showDebug", () => {
  /** What the settings panel showed beside `label`, each time it was drawn. */
  const values = (label: string) => harness!.dialogs.map((dialog) => (
    dialog.kind === "select" ? [...dialog.presentation.rows!.values()].find((row) => row.label === label)?.hint : undefined
  ));

  test("settings stay up while values change in place, without a line in the transcript", async () => {
    const runtime = { model: { provider: "anthropic", id: "claude-a" }, thinkingLevel: "low", autoCompactionEnabled: true, steeringMode: "all" };
    harness = await createFlowHarness({
      client: {
        getState: async () => ({ ...runtime }),
        getAvailableModels: async () => [runtime.model],
        cycleThinkingLevel: async () => { runtime.thinkingLevel = "medium"; return { level: "medium" }; },
        setAutoCompaction: async (on: boolean) => { runtime.autoCompactionEnabled = on; },
        setSteeringMode: async (mode: string) => { runtime.steeringMode = mode; },
      },
    });
    harness.script(choose("Cycle thinking"), choose("Toggle automatic compaction"), choose("Toggle steering queue mode"), undefined);
    await showSettings(harness.ctx);
    const dialog = harness.dialogs[0]!;
    expect(dialog.kind === "select" && dialog.options).toEqual([...TUI_SETTINGS_ACTIONS]);
    expect(dialog.kind === "select" && dialog.presentation.rows!.get("Select model")).toMatchObject({ label: "Model", hint: "claude-a", hintInk: "accent" });
    expect(values("Thinking")).toEqual(["low", "medium", "medium", "medium"]);
    expect(values("Automatic compaction")).toEqual(["on", "on", "off", "off"]);
    expect(values("Steering messages")).toEqual(["together", "together", "together", "one by one"]);
    expect(harness.state.headerState.thinking).toBe("medium");
    expect(harness.entries()).toEqual([]);
  });

  test("automatic retry, which Pi does not report, is on until it is turned off here, and that is remembered", async () => {
    harness = await createFlowHarness();
    harness.script(choose("Toggle automatic retry"), choose("Toggle automatic retry"), choose("Toggle automatic retry"), undefined);
    await showSettings(harness.ctx);
    expect(values("Automatic retry")).toEqual(["default", "off", "on", "off"]);
    expect(harness.calls.client.filter(([name]) => name === "setAutoRetry")).toEqual([["setAutoRetry", false], ["setAutoRetry", true], ["setAutoRetry", false]]);
    harness.dialogs.length = 0;
    harness.script(undefined);
    await showSettings(harness.ctx);
    expect(values("Automatic retry")).toEqual(["off"]);
  });

  test("a change that fails closes the panel and says what happened", async () => {
    harness = await createFlowHarness({ client: { setAutoCompaction: async () => { throw new Error("rpc down"); } } });
    harness.script(choose("Toggle automatic compaction"));
    await showSettings(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Settings change failed"]);
  });

  test("capabilities and privacy are printed when asked for", async () => {
    harness = await createFlowHarness();
    harness.script(choose("Show capabilities and privacy"));
    await showSettings(harness.ctx);
    expect(harness.entries().map(({ title, kind }) => [title, kind])).toEqual([["Settings", "artifact"]]);
    expect(harness.entries()[0]!.body).toContain("Data and privacy");
  });

  test("what needs a tutor that is still starting waits for it, unless the learner has moved on", async () => {
    let up!: () => void;
    const started = new Promise<void>((resolve) => { up = resolve; });
    harness = await createFlowHarness({ client: { getState: async () => { await started; harness!.state.starting = false; return {}; } } });
    harness.state.starting = true;
    harness.script(undefined);
    const waiting = showSettings(harness.ctx);
    expect(harness.status()).toBe("Settings opens once the tutor is up…");
    expect(harness.dialogs).toEqual([]);
    up();
    await waiting;
    expect(harness.dialogs).toHaveLength(1);

    harness.state.starting = true;
    const second = showSettings(harness.ctx);
    harness.composer.value = "What is a limit?";
    await second;
    expect(harness.dialogs).toHaveLength(1);
    expect(harness.composer.value).toBe("What is a limit?");
  });

  test("settings can prepare the /shell handoff in the composer", async () => {
    harness = await createFlowHarness();
    harness.script(choose("Prepare /shell"));
    await showSettings(harness.ctx);
    expect(harness.composer.value).toBe("/shell");
  });

  test("debug says how much there is of everything, prints what is asked for, and clears the event ring", async () => {
    harness = await createFlowHarness({ client: { getMessages: async () => [{ role: "user", content: "hi" }], getStderr: () => "warning" } });
    harness.state.runtimeDebugEvents.push({ at: "t", type: "agent_start", summary: "x" } as never);
    harness.script(choose("Clear captured runtime events"), choose("Show runtime summary"));
    await showDebug(harness.ctx);
    const dialog = harness.dialogs[0]!;
    if (dialog.kind !== "select") throw new Error("expected a list");
    expect(dialog.options).toEqual([...TUI_DEBUG_ACTIONS]);
    expect([...dialog.presentation.rows!.values()].map((row) => row.hint)).toEqual([undefined, "1", "1", "some", undefined]);
    expect(harness.state.runtimeDebugEvents).toEqual([]);
    expect(harness.entryTitles()).toEqual(["Runtime event ring cleared"]);
    await showDebug(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Runtime event ring cleared", "Debug service"]);
  });
});

describe("prompt flows", () => {
  test("submit sends a plain prompt, shows it as the learner turn, and clears the composer", async () => {
    harness = await createFlowHarness();
    harness.composer.value = "What is entropy?";
    await submit(harness.ctx, "What is entropy?");
    expect(harness.calls.client).toContainEqual(["prompt", "What is entropy?"]);
    expect(harness.entries().map((e) => [e.kind, e.body])).toEqual([["user", "What is entropy?"]]);
    expect(harness.composer.value).toBe("");
  });

  test("submit while busy queues a follow-up instead", async () => {
    harness = await createFlowHarness();
    harness.state.busy = true;
    await submit(harness.ctx, "and then?");
    expect(harness.calls.client).toContainEqual(["followUp", "and then?"]);
  });

  test("a blank prompt does nothing", async () => {
    harness = await createFlowHarness();
    await submit(harness.ctx, "   ");
    expect(harness.calls.client).toEqual([]);
    expect(harness.entries()).toEqual([]);
  });

  test("slash commands route to local flows instead of Pi", async () => {
    harness = await createFlowHarness();
    await submit(harness.ctx, "/thinking");
    expect(harness.calls.controller).toContainEqual(["cycleThinking"]);
    expect(harness.calls.client.map(([name]) => name)).not.toContain("prompt");
    harness.script(undefined);
    await submit(harness.ctx, "/commands");
    expect(harness.dialogs[0]!.title).toBe("Keating commands");
  });

  test("every local command the composer advertises is run here, never sent to Pi", async () => {
    const elsewhere = new Set(["shell", "quit", "onboarding", "setup"]);
    for (const { name } of composerCommands([]).filter((command) => !elsewhere.has(command.name))) {
      harness = await createFlowHarness();
      harness.script(undefined);
      await submit(harness.ctx, `/${name}`);
      expect([name, harness.calls.client.some(([method]) => method === "prompt")]).toEqual([name, false]);
      await harness.destroy();
      harness = undefined;
    }
  });

  test("/shell exits to the classic interface", async () => {
    harness = await createFlowHarness({ client: { stop: async () => {} } });
    let settled: OpenTuiExitResult | undefined;
    harness.state.settle = (result) => { settled = result; };
    await submit(harness.ctx, "/shell");
    expect(settled?.action).toBe("shell");
  });

  test("/quit and /exit leave, and stop the tutor behind them", async () => {
    for (const words of ["/quit", "/exit"]) {
      harness = await createFlowHarness();
      const { ctx, setup, state } = harness;
      const settled: OpenTuiExitResult[] = [];
      state.settle = (result) => { settled.push(result); };
      await submit(ctx, words);
      expect(settled).toEqual([{ action: "exit" }]);
      expect(setup.renderer.isDestroyed).toBe(true);
      expect(harness.calls.client.map(([method]) => method)).toEqual(["stop"]);
    }
  });

  test("work that is under way when the learner leaves ends without a word", () => {
    const failing = (heard: unknown[]) => ({
      catch(handler: (error: unknown) => void) {
        try { handler("The screen is gone."); } catch (error) { heard.push(error); }
      },
    }) as unknown as Promise<unknown>;
    const [gone, up]: unknown[][] = [[], []];
    inBackground({ settled: true }, failing(gone!));
    inBackground({ settled: false }, failing(up!));
    expect([gone, up]).toEqual([[], ["The screen is gone."]]);
  });

  test("an unreadable @file keeps the exact draft and sends nothing", async () => {
    harness = await createFlowHarness();
    await submit(harness.ctx, "summarise @missing-file.md");
    expect(harness.composer.value).toBe("summarise @missing-file.md");
    expect(harness.entryTitles()).toEqual(["File reference not sent"]);
    expect(harness.calls.client.map(([name]) => name)).not.toContain("prompt");
  });

  test("a failed send restores the draft and explains how to retry", async () => {
    harness = await createFlowHarness({ client: { failPrompt: "provider down" } });
    await submit(harness.ctx, "hello");
    expect(harness.composer.value).toBe("hello");
    expect(harness.entryTitles()).toEqual(["You", "Message not sent"]);
    expect(harness.status()).toContain("Your words are back");
    await retryLastPrompt(harness.ctx);
    expect(harness.calls.client.filter(([name]) => name === "prompt")).toHaveLength(2);
  });

  test("with no model connected the question waits in the composer while one is offered", async () => {
    harness = await createFlowHarness();
    harness.state.headerState = { ...harness.state.headerState, model: NO_MODEL };
    harness.script(undefined);
    await submit(harness.ctx, "Why is the night sky dark?");
    const dialog = harness.dialogs[0]!;
    expect(dialog.title).toBe("Connect or repair a provider");
    expect(dialog.kind === "select" && dialog.presentation.message).toContain("Your question waits in the composer");
    expect(harness.composer.value).toBe("Why is the night sky dark?");
    expect(harness.entries()).toEqual([]);
    expect(harness.calls.client.map(([name]) => name)).not.toContain("prompt");
    expect(harness.status()).toContain("Nothing can answer yet");
  });

  test("a question asked before that was known comes back, and Enter or Ctrl+R leads to connecting", async () => {
    harness = await createFlowHarness({ client: { failPrompt: "No API key found for openai.\n\nUse /login to log into a provider." } });
    harness.state.starting = true;
    const asked = submit(harness.ctx, "Why does ice float?");
    harness.state.starting = false;
    harness.state.headerState = { ...harness.state.headerState, model: NO_MODEL };
    await asked;
    expect(harness.entries().at(-1)!.body).toContain("Press Enter to connect a model.");
    expect(harness.composer.value).toBe("Why does ice float?");
    harness.script(undefined, undefined);
    await retryLastPrompt(harness.ctx);
    await submit(harness.ctx, harness.composer.value);
    expect(harness.dialogs.map((dialog) => dialog.title)).toEqual(["Connect or repair a provider", "Connect or repair a provider"]);
    expect(harness.calls.client.filter(([name]) => name === "prompt")).toHaveLength(1);
    expect(harness.composer.value).toBe("Why does ice float?");
  });

  test("once a model is connected, the question is one Enter away", async () => {
    const connected = [{ provider: "openai", id: "gpt-x", name: "GPT X" }];
    harness = await createFlowHarness({
      client: { getAvailableModels: async () => connected },
      controller: { setModel: async () => { harness!.state.headerState = { ...harness!.state.headerState, model: "openai/gpt-x" }; } },
    });
    harness.state.headerState = { ...harness.state.headerState, model: NO_MODEL };
    harness.script("openai/gpt-x");
    await submit(harness.ctx, "Why does ice float?");
    expect(harness.composer.value).toBe("Why does ice float?");
    expect(harness.status()).toContain("↵ ask");
    await submit(harness.ctx, harness.composer.value);
    expect(harness.calls.client).toContainEqual(["prompt", "Why does ice float?"]);
  });

  test("retry with nothing preserved says so", async () => {
    harness = await createFlowHarness();
    await retryLastPrompt(harness.ctx);
    expect(harness.entryTitles()).toEqual(["No failed prompt"]);
  });

  test("presentPromptOutcome clears the composer on success and restores it on failure", async () => {
    harness = await createFlowHarness();
    harness.composer.value = "x";
    presentPromptOutcome(harness.ctx, { ok: true, message: "x" }, true);
    expect(harness.composer.value).toBe("");
    expect(harness.entries().at(-1)!.kind).toBe("user");
    presentPromptOutcome(harness.ctx, { ok: false, message: "y", error: new Error("no") }, false);
    expect(harness.composer.value).toBe("y");
  });

  test("explicit shell runs through Pi, reports exit codes, and returns to the composer", async () => {
    harness = await createFlowHarness({ client: { bash: async () => ({ output: "boom", exitCode: 2 }) } });
    await runExplicitShell(harness.ctx, "false", "!false");
    expect(harness.calls.client).toContainEqual(["bash", "false"]);
    expect(harness.entries().map((e) => [e.kind, e.title])).toEqual([["user", "Shell"], ["error", "Shell command failed (2)"]]);
    expect(harness.state.interaction.focusArea).toBe("composer");
  });

  test("explicit shell without a command or runner preserves the draft", async () => {
    harness = await createFlowHarness();
    await runExplicitShell(harness.ctx, "  ", "!  ");
    expect(harness.composer.value).toBe("!  ");
    // Refocusing the composer repaints the idle hints over the message, as the host always did.
    expect(harness.status()).toBe(harness.ctx.view.idleStatus());
    await runExplicitShell(harness.ctx, "ls", "!ls");
    expect(harness.entryTitles()).toEqual(["Shell unavailable"]);
  });
});

describe("recovery", () => {
  test("restorePendingDraft puts the accepted draft back and explains; it is a no-op with nothing pending", async () => {
    harness = await createFlowHarness();
    expect(restorePendingDraft(harness.ctx, "boom")).toBeNull();
    expect(harness.entries()).toEqual([]);
    await harness.ctx.promptRecovery.send("draft", false);
    expect(restorePendingDraft(harness.ctx, "provider timeout")).toBe("draft");
    expect(harness.composer.value).toBe("draft");
    expect(harness.entries()[0]!.body).toContain("provider timeout");
    expect(harness.status()).toContain("^R sends them again");
  });

  function fakeEvents() {
    const listeners: Array<(event: unknown) => void> = [];
    return {
      emit: (event: unknown) => listeners.forEach((l) => l(event)),
      client: { onEvent: (l: (event: unknown) => void) => { listeners.push(l); return () => { listeners.length = 0; }; } },
      listeners,
    };
  }

  test("a successful agent_end commits the pending prompt and refreshes sessions", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    const detach = attachRecoveryEvents({ ...harness.ctx, client: events.client as never });
    await harness.ctx.promptRecovery.send("hi", false);
    events.emit({ type: "agent_start" });
    events.emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    events.emit({ type: "agent_end" });
    expect(harness.ctx.promptRecovery.pendingDraft).toBeNull();
    expect(harness.ctx.promptRecovery.draft).toBeNull();
    expect(harness.calls.sidebar).toEqual(["refreshSessions"]);
    detach();
    expect(events.listeners).toHaveLength(0);
  });

  test("agent_end refreshes the sidebar that was bound after the subscription", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    const refreshed: string[] = [];
    // The host subscribes before the real side panel exists, then binds it.
    let sidebar = { refreshSessions: async () => { refreshed.push("placeholder"); }, toggle: () => {} };
    attachRecoveryEvents({ ...harness.ctx, client: events.client as never, get sidebar() { return sidebar; } });
    sidebar = { refreshSessions: async () => { refreshed.push("panel"); }, toggle: () => {} };
    events.emit({ type: "agent_start" });
    events.emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    events.emit({ type: "agent_end" });
    expect(refreshed).toEqual(["panel"]);
  });

  test("an errored assistant message restores the draft at agent_end", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    attachRecoveryEvents({ ...harness.ctx, client: events.client as never });
    await harness.ctx.promptRecovery.send("hi", false);
    events.emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "rate limited" } });
    events.emit({ type: "agent_end" });
    expect(harness.composer.value).toBe("hi");
    expect(harness.entries()[0]!.body).toContain("rate limited");
  });

  test("agent_start clears a stale error so the next success is not restored", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    attachRecoveryEvents({ ...harness.ctx, client: events.client as never });
    await harness.ctx.promptRecovery.send("hi", false);
    events.emit({ type: "message_end", message: { role: "assistant", stopReason: "aborted" } });
    events.emit({ type: "agent_start" });
    events.emit({ type: "agent_end" });
    expect(harness.composer.value).toBe("");
    expect(harness.entries()).toEqual([]);
  });

  test("the activity follows tool and message events", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    attachRecoveryEvents({ ...harness.ctx, client: events.client as never });
    events.emit({ type: "tool_execution_start", toolName: "read", args: { path: "notes/limits.md" } });
    expect(harness.state.activity).toEqual({ phase: "reading", label: "Reading", note: "notes/limits.md" });
    events.emit({ type: "tool_execution_end" });
    expect(harness.state.activity).toEqual(THINKING);
    events.emit({ type: "message_update", message: { role: "assistant" } });
    expect(harness.state.activity).toEqual(SPEAKING);
    events.emit(null);
    events.emit("not an event");
  });

  test("the debug ring keeps only the most recent events", async () => {
    harness = await createFlowHarness();
    const events = fakeEvents();
    attachRecoveryEvents({ ...harness.ctx, client: events.client as never });
    for (let i = 0; i < RUNTIME_DEBUG_EVENT_LIMIT + 25; i += 1) events.emit({ type: "tool_execution_start", toolName: `t${i}` });
    expect(harness.state.runtimeDebugEvents.length).toBeLessThanOrEqual(RUNTIME_DEBUG_EVENT_LIMIT);
  });
});
