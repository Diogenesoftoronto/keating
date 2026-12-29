import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { CelebrationLayer } from "../src/tui/celebration-layer.js";
import { roundCelebration, studyDaysCelebration, type Celebration } from "../src/tui/celebration.js";
import { COMPOSER_ROWS } from "../src/tui/page.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { EVENING, studiedDays } from "./fixtures.js";
import { lesson } from "./lesson.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Celebrations",
  component: "CelebrationLayer",
  description: "A moment's light for work that went well, on the composer's frame and above it, for under two seconds. Typing goes on underneath. Click to see one again.",
});

const quiz = (right: number, of: number) => Array.from({ length: of }, (_, index) => index < right);
const PASSED = roundCelebration("Passed", quiz(4, 5))!;
const EVERY_ONE = roundCelebration("Every one right", quiz(5, 5))!;
const DAYS = studyDaysCelebration(studiedDays, EVENING)!;
const STEP: Celebration = { label: "Step done", note: "2 of 4", marks: [{ lit: true, old: true }, { lit: true }, { lit: false, old: true }, { lit: false, old: true }] };
const FINISHED: Celebration = { label: "Goal reached", note: "4 of 4", marks: [...[1, 2, 3].map(() => ({ lit: true, old: true })), { lit: true }], finale: true };

function celebration(renderer: CliRenderer, earned: Celebration, env?: TerminalEnvironment) {
  const stage = new StoryStage(renderer, "celebration", env);
  const { theme, motion } = stage;
  const { inputFrame } = lesson(renderer, stage);
  const layer = new CelebrationLayer(renderer, { theme, motion, top: 0 });
  const play = () => {
    inputFrame.borderColor = theme.ink("rule");
    layer.play(earned, () => { inputFrame.borderColor = theme.ink("border"); });
  };
  let shown = false;
  stage.whenSized((_, rows) => {
    // Down to the composer's upper edge, on which the words are written.
    layer.height = rows - COMPOSER_ROWS + 1;
    if (!shown) motion.after(600, play);
    shown = true;
  });
  stage.onMouseDown = play;
  stage.add(layer);
  return stage;
}

export const QuizPassed = story({ name: "Quiz passed", description: "A mark for every question; only the right ones give off sparks.", render: (renderer) => celebration(renderer, PASSED) });
export const EveryOneRight = story({ name: "Every one right", description: "Five of five.", render: (renderer) => celebration(renderer, EVERY_ONE) });
export const DaysRunning = story({ name: "Days running", description: "The last seven days by their initials. Earlier days light up; today gives off the sparks.", render: (renderer) => celebration(renderer, DAYS) });
export const StepDone = story({ name: "A step done", description: "One step of a goal, among those before and after it.", render: (renderer) => celebration(renderer, STEP) });
export const GoalReached = story({ name: "Goal reached", description: "Something finished for good: the sparks gather into the mark. Needs truecolor and a few rows above the composer.", render: (renderer) => celebration(renderer, FINISHED) });
export const Ascii = story({ name: "ASCII and no color", description: "With motion off the words stand on the frame for as long, and go.", render: (renderer) => celebration(renderer, PASSED, ASCII) });
export const Light = story({ name: "Light theme", description: "The finale on paper.", render: (renderer) => celebration(renderer, FINISHED, LIGHT) });
