import { afterEach, describe, expect, test } from "bun:test";
import { CodeRenderable, SyntaxStyle, type BaseRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { MARKDOWN_PARITY_FIXTURE } from "@keating/learner-contracts";

import { createTuiTheme } from "../src/tui/host/theme.js";
import { PAGE_GLYPH, PAGE_MARGIN, PAGE_WORDS } from "../src/tui/page.js";
import { SacredTranscriptRenderable } from "../src/tui/sacred-transcript.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import type { TranscriptEntry } from "../src/tui/view-model.js";

const renderers: Array<{ destroy(): void }> = [];
const syntaxStyles: SyntaxStyle[] = [];

afterEach(() => {
  while (renderers.length > 0) renderers.pop()?.destroy();
  while (syntaxStyles.length > 0) syntaxStyles.pop()?.destroy();
});

function syntaxStyle(): SyntaxStyle {
  const style = SyntaxStyle.fromStyles({
    default: {},
    "markup.heading": { bold: true },
    "markup.heading.1": { bold: true },
    "markup.heading.2": { bold: true },
    "markup.strong": { bold: true },
    "markup.italic": { italic: true },
    "markup.raw": {},
    "markup.raw.block": {},
    "markup.link": { underline: true },
    "markup.quote": { italic: true },
  });
  syntaxStyles.push(style);
  return style;
}

function lineContaining(frame: string, value: string): string {
  const line = frame.split("\n").find((candidate) => candidate.includes(value));
  expect(line, `expected frame to contain ${JSON.stringify(value)}`).toBeDefined();
  return line ?? "";
}

function codeRenderables(root: BaseRenderable | undefined): CodeRenderable[] {
  if (!root) return [];
  return [
    ...(root instanceof CodeRenderable ? [root] : []),
    ...root.getChildren().flatMap((child) => codeRenderables(child)),
  ];
}

async function settleMarkdown(
  setup: Awaited<ReturnType<typeof createTestRenderer>>,
  transcript: SacredTranscriptRenderable,
): Promise<void> {
  await setup.flush();
  const pending = transcript.entryIds.flatMap((id) =>
    codeRenderables(transcript.getEntryMarkdown(id))
      .filter((renderable) => renderable.isHighlighting)
      .map((renderable) => renderable.highlightingDone));
  await Promise.all(pending);
  await setup.flush();
}

describe("SacredTranscriptRenderable", () => {
  test("says what to do before the first turn, from the column the words will stand in", async () => {
    const setup = await createTestRenderer({ width: 44, height: 6, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const theme = createTuiTheme(createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" }));
    setup.renderer.root.add(new SacredTranscriptRenderable(setup.renderer, { theme, syntaxStyle: syntaxStyle(), width: 44 }));
    await setup.flush();
    const rows = setup.captureCharFrame().split("\n").map((row) => row.trimEnd()).filter(Boolean);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row.search(/\S/)).toBe(PAGE_WORDS);
      expect(row.length).toBeLessThanOrEqual(44 - PAGE_MARGIN);
    }
  });

  test("renders turns as margin glyphs with hanging Markdown, never boxes", async () => {
    const setup = await createTestRenderer({ width: 84, height: 38, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const profile = createTuiPresentationProfile({
      TERM: "xterm-256color",
      LANG: "en_CA.UTF-8",
    });
    const entries: TranscriptEntry[] = [
      {
        id: "learner-turn-1",
        kind: "user",
        title: "You",
        body: "Can you keep the complete explanation and the worked table?",
      },
      {
        id: "teacher-turn-1",
        kind: "assistant",
        title: "Keating",
        body: [
          "## Conservation check",
          "The explanation begins here and ends after the executable example.",
          "",
          "| Construct | Expected behavior |",
          "| --- | --- |",
          "| Stable row | semantic native rendering |",
          "",
          "```typescript",
          "const completeBody = true;",
          "console.log(completeBody);",
          "```",
          "",
          "The final sentence must remain visible.",
        ].join("\n"),
      },
    ];
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries,
      theme: createTuiTheme(profile),
      width: 84,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);

    await settleMarkdown(setup, transcript);
    const frame = setup.captureCharFrame();
    const learnerLine = lineContaining(frame, "Can you keep");
    const tutorLine = lineContaining(frame, "Conservation check");

    // The role stands in the page's margin; every body hangs from the page's column of words.
    expect(learnerLine).toStartWith("  > Can you keep");
    expect(tutorLine).toStartWith("  ◆ Conservation check");
    expect(lineContaining(frame, "The explanation begins")).toStartWith("    The explanation");
    // No speech-bubble chrome, name labels, or portraits.
    expect(frame).not.toMatch(/[╭╮╰╯┌┐└┘◀▶]/);
    expect(frame).not.toContain("Keating");
    expect(frame).not.toContain("You");
    expect(frame).toContain("Construct");
    expect(frame).toContain("Expected behavior");
    expect(frame).toContain("semantic native rendering");
    expect(frame).toContain("const completeBody = true;");
    expect(frame).toContain("The final sentence must remain visible.");
    expect(frame).not.toContain("```typescript");
    expect(transcript.entryIds).toEqual(["learner-turn-1", "teacher-turn-1"]);
    expect(transcript.getEntryRenderable("learner-turn-1")?.id).toEndWith(":entry:learner-turn-1");
  });

  test("keeps every role legible in ASCII without color, and collapses tool calls to one line", async () => {
    const setup = await createTestRenderer({ width: 64, height: 32, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const profile = createTuiPresentationProfile({
      TERM: "dumb",
      NO_COLOR: "",
      KEATING_ASCII: "1",
      LANG: "C",
    });
    const entries: TranscriptEntry[] = [
      { id: "u", kind: "user", title: "You", body: "ASCII learner row" },
      { id: "a", kind: "assistant", title: "Keating", body: "ASCII teacher row" },
      { id: "t", kind: "tool", title: "Search", body: "Tool output remains readable" },
      { id: "r", kind: "artifact", title: "Lesson plan", body: "Artifact output remains readable" },
      { id: "n", kind: "notice", title: "Saved", body: "Notice output remains readable" },
      { id: "e", kind: "error", title: "Provider failed", body: "Error output remains readable" },
    ];
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries,
      theme: createTuiTheme(profile),
      width: 64,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);

    await settleMarkdown(setup, transcript);
    const frame = setup.captureCharFrame();

    expect(lineContaining(frame, "ASCII learner row")).toStartWith("  > ASCII learner row");
    expect(lineContaining(frame, "ASCII teacher row")).toStartWith("  K ASCII teacher row");
    // A two-cell mark reaches back into the margin; the words still line up.
    expect(lineContaining(frame, "Search")).toStartWith(" -> Search  Tool output remains readable");
    expect(frame).toContain("  # Lesson plan");
    expect(frame).toContain("  . Saved  Notice output remains readable");
    expect(frame).toContain("  X Provider failed");
    expect(frame).toContain("Tool output remains readable");
    expect(frame).toContain("Artifact output remains readable");
    expect(frame).toContain("Notice output remains readable");
    expect(frame).toContain("Error output remains readable");
    expect(frame).not.toMatch(/[╭╰◆◀▶─│›→▣·]/);
    expect(profile.design.colorMode).toBe("none");
  });

  test("updates only the streaming Markdown layer, finalizes its caret, and destroys removed rows", async () => {
    const setup = await createTestRenderer({ width: 72, height: 24, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const profile = createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" });
    const completed: TranscriptEntry = {
      id: "assistant-complete",
      kind: "assistant",
      title: "Keating",
      body: "A completed response must keep its parsed renderable.",
    };
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [completed],
      streaming: {
        id: "assistant-streaming",
        kind: "assistant",
        title: "Keating",
        body: "Streaming starts",
      },
      theme: createTuiTheme(profile),
      width: 72,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    await settleMarkdown(setup, transcript);

    const completedMarkdown = transcript.getEntryMarkdown("assistant-complete");
    const streamingMarkdown = transcript.getEntryMarkdown("assistant-streaming");
    const removedRoot = transcript.getEntryRenderable("assistant-complete");
    expect(setup.captureCharFrame()).toContain("▌");

    transcript.reconcile([completed], {
      id: "assistant-streaming",
      kind: "assistant",
      title: "Keating",
      body: "Streaming starts and now includes the second chunk",
    });
    await settleMarkdown(setup, transcript);

    expect(transcript.getEntryMarkdown("assistant-complete")).toBe(completedMarkdown);
    expect(transcript.getEntryMarkdown("assistant-streaming")).toBe(streamingMarkdown);
    expect(setup.captureCharFrame()).toContain("second chunk");
    expect(setup.captureCharFrame()).toContain("▌");

    transcript.reconcile([{
      id: "assistant-streaming",
      kind: "assistant",
      title: "Keating",
      body: "Streaming starts and now includes the final chunk",
    }], null);
    await settleMarkdown(setup, transcript);

    expect(transcript.getEntryMarkdown("assistant-streaming")).toBe(streamingMarkdown);
    expect(streamingMarkdown?.streaming).toBe(false);
    expect(setup.captureCharFrame()).toContain("final chunk");
    expect(setup.captureCharFrame()).not.toContain("▌");
    expect(removedRoot?.isDestroyed).toBe(true);

    const retainedRoot = transcript.getEntryRenderable("assistant-streaming");
    transcript.destroy();
    expect(transcript.isDestroyed).toBe(true);
    expect(retainedRoot?.isDestroyed).toBe(true);
    expect(setup.renderer.root.getRenderable("keating-sacred-transcript")).toBeUndefined();
  });

  test("summarizes multi-line tool output on one line and keeps failure detail visible", async () => {
    const setup = await createTestRenderer({ width: 60, height: 12, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const profile = createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" });
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [
        { id: "tool", kind: "tool", title: "read", body: "line one of a long file\nline two\nline three" },
        { id: "failed", kind: "tool", title: "read · failed", body: "Could not open notes.", detail: "ENOENT notes.md" },
        { id: "learner", kind: "user", title: "You", body: "Then explain it without the file." },
      ],
      theme: createTuiTheme(profile),
      width: 60,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    await settleMarkdown(setup, transcript);
    const lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());

    expect(lines[0]).toBe("  → read  line one of a long file (+2 lines)");
    // Consecutive tool lines stack without a blank row; the next turn breathes.
    expect(lines[1]).toBe("  → read · failed  Could not open notes.");
    expect(lines[2]).toBe("    ENOENT notes.md");
    expect(lines[3]).toBe("");
    expect(lines[4]).toStartWith("  > Then explain it");
    expect(transcript.getEntryMarkdown("tool")).toBeUndefined();
  });

  test("draws the whole shared Markdown fixture: nothing raw, code behind its rule, tables no wider than they are", async () => {
    for (const [env, rule, mark] of [
      [{ TERM: "xterm-256color", LANG: "en_CA.UTF-8" }, "│", "◆"],
      [{ TERM: "xterm", NO_COLOR: "", KEATING_ASCII: "1" }, "|", "K"],
    ] as const) {
      const setup = await createTestRenderer({ width: 84, height: 60, exitOnCtrlC: false });
      renderers.push(setup.renderer);
      const transcript = new SacredTranscriptRenderable(setup.renderer, {
        entries: [{ id: "fixture", kind: "assistant", title: "Keating", body: MARKDOWN_PARITY_FIXTURE }],
        theme: createTuiTheme(createTuiPresentationProfile(env)),
        width: 84,
        syntaxStyle: syntaxStyle(),
      });
      setup.renderer.root.add(transcript);
      await settleMarkdown(setup, transcript);
      const lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());

      expect(lines).toContain(`  ${mark} Rendering parity`);
      expect(lines).toContain("    a source (https://example.com/source), and image: a diagram");
      expect(lines).toContain(`    ${rule} A blockquote can contain formatted evidence.`);
      expect(lines).toContain("    Construct  Expected behavior");
      expect(lines).toContain("    Markdown   semantic native rendering");
      expect(lines).toContain(`    ${rule} export function posterior(prior: number, likelihood: number): number {`);
      expect(lines).toContain(`    ${rule}   return prior * likelihood;`);
      expect(lines).toContain(`    ${rule}   Prior --> Evidence --> Posterior`);
      expect(lines.join("\n")).not.toMatch(/```|\*\*|\$|\]\(|\\/);
    }
  });

  test("sets its answers again when the page changes width, in the renderables they are in", async () => {
    const setup = await createTestRenderer({ width: 84, height: 24, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const words = "- pick a step (a small one), and write down the ratio for that step before you simplify it";
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [{ id: "a", kind: "assistant", title: "Keating", body: words }],
      theme: createTuiTheme(createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" })),
      width: 84,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    await settleMarkdown(setup, transcript);
    const markdown = transcript.getEntryMarkdown("a");
    const drawn = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd()).filter(Boolean);
    expect(drawn()).toEqual([
      "  ◆ • pick a step (a small one), and write down the ratio for that step before you",
      "      simplify it",
    ]);

    transcript.setViewportWidth(44);
    await settleMarkdown(setup, transcript);
    expect(drawn()).toEqual([
      "  ◆ • pick a step (a small one), and write",
      "      down the ratio for that step before",
      "      you simplify it",
    ]);
    expect(transcript.getEntryMarkdown("a")).toBe(markdown);
  });

  test("the learner's words lie on a band with half rows of air, which stand in for blank lines", async () => {
    const setup = await createTestRenderer({ width: 60, height: 12, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const profile = createTuiPresentationProfile({ TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8" });
    const theme = createTuiTheme(profile);
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [
        { id: "before", kind: "assistant", title: "Keating", body: "What did you see?" },
        { id: "learner", kind: "user", title: "You", body: "The ice floated." },
        { id: "after", kind: "assistant", title: "Keating", body: "And why?" },
      ],
      theme,
      width: 60,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    await settleMarkdown(setup, transcript);
    const lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
    expect(lines.slice(0, 5)).toEqual(["  ◆ What did you see?", "▄".repeat(60), "  > The ice floated.", "▀".repeat(60), "  ◆ And why?"]);
    const band = setup.captureSpans().lines[2]!.spans;
    expect(band.length).toBeGreaterThan(0);
    for (const span of band) expect(span.bg.toInts()).toEqual(theme.ground("raised").toInts());
  });

  test("shows the learner's words in the very first frame, before Markdown has been styled", async () => {
    const setup = await createTestRenderer({ width: 60, height: 8, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const theme = createTuiTheme(createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" }));
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [{ id: "learner", kind: "user", title: "You", body: "Why does ice float?" }],
      theme,
      width: 60,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("  > Why does ice float?");
  });

  test("keeps every line of words between the page's edges, at the widths a terminal can take", async () => {
    const setup = await createTestRenderer({ width: 100, height: 60, exitOnCtrlC: false });
    renderers.push(setup.renderer);
    const theme = createTuiTheme(createTuiPresentationProfile({ TERM: "xterm-256color", LANG: "en_CA.UTF-8" }));
    const long = "A sentence long enough to be wrapped at every width that a learner is likely to use for reading. ".repeat(2);
    const transcript = new SacredTranscriptRenderable(setup.renderer, {
      entries: [
        { id: "learner", kind: "user", title: "You", body: long },
        { id: "tool", kind: "tool", title: "read", body: long },
        { id: "plan", kind: "artifact", title: "Lesson plan", body: long },
      ],
      theme,
      width: 100,
      syntaxStyle: syntaxStyle(),
    });
    setup.renderer.root.add(transcript);
    for (const width of [100, 76, 58, 36]) {
      transcript.setViewportWidth(width);
      await settleMarkdown(setup, transcript);
      const lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd()).filter(Boolean);
      expect(lines.length).toBeGreaterThan(4);
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(width - PAGE_MARGIN);
        // The margin holds a mark or a section's rule and nothing else.
        expect(line.slice(0, PAGE_WORDS)).toMatch(new RegExp(`^ {${PAGE_GLYPH}}[ >→▣│] $`));
      }
    }
  });
});
