import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { tuiPage } from "../src/tui/page.js";
import { lesson } from "./lesson.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Composer",
  component: "GrowingInput",
  description: "Where a question is written. The frame grows with it until it has eight lines or half of a small page, then follows the cursor. Click it to write on; Ctrl+J starts a line.",
});

const QUESTION = "If the brakes do the same work every second, why does the last metre of braking take so much less off my speed than the first one did?";
const PASSAGE = [
  "Check my working, please:",
  "",
  "1. The car weighs 1200 kg and does 60 km/h, so v = 16.7 m/s.",
  "2. Its kinetic energy is ½mv² = 167 kJ.",
  "3. The brakes push with 8 kN.",
  "4. So it stops after 167 / 8 = 21 m.",
  "5. At 120 km/h the energy is four times as large, 667 kJ.",
  "6. Then it stops after 83 m.",
  "",
  "Is it right that the weight of the car drops out if the brakes are good enough?",
].join("\n");

function composer(renderer: CliRenderer, text: string, env?: TerminalEnvironment) {
  const stage = new StoryStage(renderer, "composer", env);
  const { input } = lesson(renderer, stage);
  stage.whenSized((columns, rows) => { input.rows = tuiPage(columns, rows).lines; });
  input.value = text;
  stage.onMouseDown = () => input.focus();
  return stage;
}

export const Empty = story({ name: "Nothing written yet", description: "One line, with what it is for.", render: (renderer) => composer(renderer, "") });
export const Question = story({ name: "A long question", description: "Wrapped at words, and the frame closed around it.", render: (renderer) => composer(renderer, QUESTION) });
export const Passage = story({ name: "A pasted passage", description: "Its lines are kept. More of them than there is room for scroll under a thumb.", render: (renderer) => composer(renderer, PASSAGE) });
export const Ascii = story({ name: "ASCII and no color", description: "The passage in plain characters.", render: (renderer) => composer(renderer, PASSAGE, ASCII) });
export const Light = story({ name: "Light theme", description: "The question on the shared light palette.", render: (renderer) => composer(renderer, QUESTION, LIGHT) });
