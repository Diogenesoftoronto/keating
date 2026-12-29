import { RenderableEvents, type CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { ScrollPane } from "../src/tui/host/scroll-pane.js";
import { markdownSyntaxStyle } from "../src/tui/host/theme.js";
import { SacredTranscriptRenderable } from "../src/tui/sacred-transcript.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import type { TranscriptEntry } from "../src/tui/view-model.js";
import { artifactAndNotice, generatedComponents, markdownExplanation, teachingConversation, toolFailure, workedDerivation } from "./fixtures.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Transcript",
  component: "SacredTranscriptRenderable",
  description: "Production terminal transcript with authored offline fixtures; no providers, accounts, or filesystem reads.",
});

function transcript(renderer: CliRenderer, entries: readonly TranscriptEntry[], options: {
  env?: TerminalEnvironment; width?: number; streaming?: TranscriptEntry;
} = {}) {
  const stage = new StoryStage(renderer, "transcript", options.env);
  const syntaxStyle = markdownSyntaxStyle(stage.theme);
  // As in the application, a page taller than its pane scrolls; it is never squeezed into it.
  const scroll = new ScrollPane(renderer, { id: "textbook-transcript-scroll", theme: stage.theme, flexGrow: 1 });
  scroll.add(new SacredTranscriptRenderable(renderer, {
    entries, streaming: options.streaming, theme: stage.theme, syntaxStyle,
    width: Math.max(20, Math.min(options.width ?? 88, renderer.width)),
  }));
  stage.add(scroll);
  stage.once(RenderableEvents.DESTROYED, () => syntaxStyle.destroy());
  return stage;
}

export const Empty = story({ name: "Start a lesson", description: "Fresh transcript before the first learner turn.", render: (renderer) => transcript(renderer, []) });
export const TeachingConversation = story({ name: "Teaching conversation", description: "Learner question and a concise tutor explanation.", render: (renderer) => transcript(renderer, teachingConversation) });
export const Markdown = story({ name: "Worked table and code", description: "Production Markdown rendering: headings, table, code, quotation, and transfer question.", render: (renderer) => transcript(renderer, markdownExplanation) });
export const Derivation = story({ name: "Worked derivation", description: "A long answer as the page sets it: stacked formulas, nested items with code of their own, tasks, a table, and a note.", render: (renderer) => transcript(renderer, workedDerivation) });
export const DerivationAscii = story({ name: "Worked derivation, narrow and in ASCII", description: "The same answer in 60 plain columns: formulas are drawn with letters and dashes, and long lines still break between words.", render: (renderer) => transcript(renderer, workedDerivation, { width: 60, env: ASCII }) });
export const Streaming = story({ name: "Response in progress", description: "Fixed partial response with the production streaming caret; no live inference.", render: (renderer) => transcript(renderer, teachingConversation.slice(0, 1), {
  streaming: { id: "streaming", kind: "assistant", title: "Keating", body: "## Follow the energy\n\nWhen speed doubles, kinetic energy increases by **four times**. Now consider the work done by the brakes" },
}) });
export const GeneratedComponents = story({ name: "Generated components", description: "Graded quiz, goal, and simulation as terminal Markdown: glyph, title, content; no boxes or bookkeeping.", render: (renderer) => transcript(renderer, generatedComponents) });
export const ToolFailure = story({ name: "Tool failure and recovery", description: "Failed read with visible error detail and a useful next step.", render: (renderer) => transcript(renderer, toolFailure) });
export const Ascii = story({ name: "ASCII and no color", description: "Constrained terminal profile with readable message roles, artifact, and save status.", render: (renderer) => transcript(renderer, [...teachingConversation, ...artifactAndNotice], { width: 64, env: ASCII }) });
export const Light = story({ name: "Light theme", description: "Teaching transcript on the shared light palette.", render: (renderer) => transcript(renderer, teachingConversation, { env: LIGHT }) });
