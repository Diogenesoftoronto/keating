import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { NOT_SENT, SPEAKING, THINKING, toolActivity, waitingActivity, type Activity } from "../src/tui/activity.js";
import { createComposerFrame } from "../src/tui/host/composer-frame.js";
import { ScrollPane } from "../src/tui/host/scroll-pane.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { lesson } from "./lesson.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Activity",
  component: "ActivitySignalRenderable",
  description: "What Keating is doing, on the composer's frame: a motion for each kind of work, and words that say it without the motion.",
});

const READING = toolActivity("read", { path: "notes/physics.md" });
const DRAWING = toolActivity("map");
const MARKING = toolActivity("grade_quiz");
const QUIZ_READY = waitingActivity(["quiz"]);

/** How long each part of the pretend turn takes, in milliseconds. */
const TURN: ReadonlyArray<readonly [Activity, number]> = [[THINKING, 4_000], [READING, 3_500], [DRAWING, 3_500], [SPEAKING, 5_000], [QUIZ_READY, 4_000]];

function turn(renderer: CliRenderer, env?: TerminalEnvironment) {
  const stage = new StoryStage(renderer, "activity-turn", env);
  const { inputFrame, signal } = lesson(renderer, stage);
  inputFrame.borderColor = stage.theme.ink("rule");
  const go = (part: number) => {
    const [activity, lasts] = TURN[part % TURN.length]!;
    if (part % TURN.length === 0) signal.activity = null;
    signal.activity = activity;
    stage.motion.after(lasts, () => go(part + 1));
  };
  go(0);
  return stage;
}

function states(renderer: CliRenderer, activities: readonly Activity[], env?: TerminalEnvironment) {
  const stage = new StoryStage(renderer, "activity-states", env);
  const list = new ScrollPane(renderer, { theme: stage.theme, flexGrow: 1, contentOptions: { gap: 1 } });
  const signals = activities.map(() => {
    const { composer, inputFrame, input, signal } = createComposerFrame(renderer, stage.theme, stage.motion);
    inputFrame.borderColor = stage.theme.ink("rule");
    input.focusable = false;
    list.add(composer);
    return signal;
  });
  const play = () => signals.forEach((signal, index) => {
    signal.activity = null;
    signal.activity = activities[index]!;
  });
  stage.onMouseDown = play;
  stage.add(list);
  play();
  return stage;
}

export const Turn = story({ name: "A whole turn", description: "Thinking, reading, drawing a map, answering, then waiting for the learner; one clock from start to end. Repeats.", render: (renderer) => turn(renderer) });
export const States = story({ name: "Every state", description: "Thinking, reading, using a tool, marking, answering, waiting, and a failure. The last two play once and hold; click to see them again.", render: (renderer) => states(renderer, [THINKING, READING, DRAWING, MARKING, SPEAKING, QUIZ_READY, NOT_SENT]) });
export const Ascii = story({ name: "ASCII and no color", description: "The same states where the terminal has neither line glyphs nor color, and nothing moves.", render: (renderer) => states(renderer, [THINKING, READING, DRAWING, MARKING, SPEAKING, QUIZ_READY, NOT_SENT], ASCII) });
export const Light = story({ name: "Light theme", description: "A whole turn on the shared light palette.", render: (renderer) => turn(renderer, LIGHT) });
