/** A lesson under way, for the components that lie over one: the transcript sitting on the composer. */
import { BoxRenderable, RenderableEvents, type CliRenderer } from "@opentui/core";
import { createComposerFrame, type ComposerFrame } from "../src/tui/host/composer-frame.js";
import { markdownSyntaxStyle } from "../src/tui/host/theme.js";
import { SacredTranscriptRenderable } from "../src/tui/sacred-transcript.js";
import { teachingConversation } from "./fixtures.js";
import type { StoryStage } from "./stage.js";

export function lesson(renderer: CliRenderer, stage: StoryStage): ComposerFrame {
  const { theme, motion } = stage;
  const syntaxStyle = markdownSyntaxStyle(theme);
  const page = new BoxRenderable(renderer, {
    width: "100%", flexGrow: 1, flexShrink: 1, flexBasis: 0, justifyContent: "flex-end", overflow: "hidden",
  });
  const transcript = new SacredTranscriptRenderable(renderer, { entries: teachingConversation, streaming: null, theme, syntaxStyle, width: 60 });
  const composer = createComposerFrame(renderer, theme, motion);
  composer.composer.marginTop = 1;
  page.add(transcript);
  stage.add(page);
  stage.add(composer.composer);
  stage.whenSized((columns) => transcript.reconcile(teachingConversation, null, columns));
  stage.once(RenderableEvents.DESTROYED, () => syntaxStyle.destroy());
  return composer;
}
