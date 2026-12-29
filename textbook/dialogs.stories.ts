import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { createTuiDialogs, type TuiDialogs } from "../src/tui/host/dialogs.js";
import { chooseSeveral } from "../src/tui/host/flows/common.js";
import { modelChoices, modelPickerTitle } from "../src/tui/model-picker.js";
import { parseTuiFlashcardDeck, ratingRows, REVIEW_RATINGS } from "../src/tui/review.js";
import { settingsRows, TUI_SETTINGS_ACTIONS, type TuiRuntimeSettings } from "../src/tui/settings.js";
import { OPEN_TUI_TOOL_POLICY } from "../src/runtime/tool-policy.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { EVENING } from "./fixtures.js";
import { lesson } from "./lesson.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Dialogs",
  component: "createTuiDialogs",
  description: "Lists to choose from and a line to write, over a dimmed page. What is chosen shows in the composer underneath, and the dialog opens again.",
});

type Present = (dialogs: TuiDialogs, signal: AbortSignal) => Promise<string | undefined>;

function dialog(renderer: CliRenderer, present: Present, env?: TerminalEnvironment) {
  const stage = new StoryStage(renderer, "dialogs", env);
  const { input } = lesson(renderer, stage);
  // The keyboard goes to the dialog, not to the page under it.
  input.focusable = false;
  const dialogs = createTuiDialogs({
    renderer, theme: stage.theme, motion: stage.motion, shell: stage, input,
    desk: () => ({ left: 0, width: stage.width, height: stage.height }),
    status: { content: "" },
    getFocusArea: () => "composer", setFocusArea() {}, onOpen() {}, onClose() {},
  });
  // A pane changes size when its layout settles, which no event of the terminal's says; so it opens afresh.
  let opened = new AbortController();
  const open = async () => {
    opened.abort();
    const { signal } = opened = new AbortController();
    while (!signal.aborted) {
      const answer = await present(dialogs, signal);
      if (!signal.aborted) input.value = answer === undefined ? "" : `Chosen: ${answer}`;
    }
  };
  stage.whenSized(() => { void open(); });
  stage.whenClosed(() => opened.abort());
  return stage;
}

const choose: Present = (dialogs, signal) => dialogs.presentSelect("Question\nWhich quantity grows four times when speed doubles?", ["A · Momentum", "B · Kinetic energy", "C · Braking force", "D · Friction"], { signal });

const several: Present = async (dialogs, signal) => (
  (await chooseSeveral(dialogs, "Question 1 of 3\nWhich of these grow when speed doubles?", ["a · Momentum", "b · Kinetic energy", "c · Mass", "d · Stopping distance"], signal))?.join(", ")
);
const order: Present = (dialogs, signal) => dialogs.presentSelect("Question 2 of 3\nPut these from the shortest stopping distance to the longest.", ["At 60 km/h on ice", "At 60 km/h on a dry road"], {
  message: "1. At 30 km/h on a dry road\n2. What comes next?", signal,
});
const passage: Present = (dialogs, signal) => dialogs.presentTextInput("Question 3 of 3\nThe brakes do ___ on the car, which takes away its ___ energy.", undefined, undefined, {
  breaks: "keep", message: "Write one line for each of the 2 blanks.", signal,
});

const CARD = parseTuiFlashcardDeck("braking.md", "# Flash Cards: Braking\n\n## energy [recall]\n**Front:** Why does doubling speed make stopping distance four times longer?\n\n**Back:** The brakes do work equal to the kinetic energy, which grows with the square of the speed.\n", EVENING.toISOString())[0]!;
const review: Present = (dialogs, signal) => dialogs.presentSelect(`Card 1 of 6\n${CARD.front}`, [...REVIEW_RATINGS, "Stop here"], {
  message: CARD.back, rows: ratingRows(CARD.srs, EVENING.toISOString()), selected: "2 · Good", signal,
});

const model = (provider: string, id: string, name: string, contextWindow: number, reasoning: boolean) => ({ provider, id, name, contextWindow, reasoning });
const MODELS = [
  model("atelier", "atelier-large", "Atelier Large", 1_000_000, true), model("atelier", "atelier-small", "Atelier Small", 200_000, false),
  model("harbour", "beacon-4", "Beacon 4", 400_000, true), model("harbour", "beacon-4-mini", "Beacon 4 Mini", 400_000, false), model("harbour", "pilot", "Pilot", 128_000, false),
  model("local", "fern-8b", "Fern 8B", 32_000, false), model("local", "fern-70b", "Fern 70B", 128_000, true), model("local", "moss", "Moss", 8_000, false),
];
const models: Present = (dialogs, signal) => {
  const choices = modelChoices(MODELS, MODELS[2]);
  return dialogs.presentSelect(modelPickerTitle(MODELS), choices.map(({ key }) => key), {
    rows: new Map(choices.map(({ key, row }) => [key, row])), selected: "harbour/beacon-4", signal,
  });
};

const settings: Present = (dialogs, signal) => {
  let current: TuiRuntimeSettings = {
    model: "harbour/beacon-4", thinking: "medium", autoRetry: true, autoCompaction: true, steeringMode: "all", followUpMode: "one-at-a-time",
    availableModels: MODELS.length, openUiReceiver: true, toolPolicy: OPEN_TUI_TOOL_POLICY, codeAugmentation: "handoff-required",
  };
  return dialogs.presentSelect("Settings · changes take effect at once", [...TUI_SETTINGS_ACTIONS], {
    rows: settingsRows(current), initialFocus: "list", signal,
    async keepOpen(option) {
      if (option === "Toggle automatic retry") current = { ...current, autoRetry: !current.autoRetry };
      else if (option === "Toggle automatic compaction") current = { ...current, autoCompaction: !current.autoCompaction };
      else return undefined;
      return settingsRows(current);
    },
  });
};

const discard: Present = (dialogs, signal) => dialogs.presentSelect("Move artifact to trash?", ["Keep it", "Move it to the trash"], {
  message: ".keating/outputs/plans/braking.md\n\nThe file leaves the Library but remains recoverable under .keating/state/trash/.", signal,
});

const name: Present = (dialogs, signal) => dialogs.presentTextInput("What should Keating call you?", "", "Ada", { signal });
const secret: Present = async (dialogs, signal) => (
  await dialogs.presentTextInput("API key: Harbour", "", "Paste it here; it is not shown", { secret: true, signal }) ? "a key, which stays hidden" : undefined
);

export const Choose = story({ name: "A question", description: "A short list answers to its letters as well as to the arrow keys.", render: (renderer) => dialog(renderer, choose) });
export const Several = story({ name: "Several answers", description: "A chosen row is marked and can be taken back; Done says how many there are.", render: (renderer) => dialog(renderer, several) });
export const Order = story({ name: "Something to put in order", description: "Picked place by place, with the order so far above the choices.", render: (renderer) => dialog(renderer, order) });
export const Review = story({ name: "Rating a card", description: "The answer above, and what each rating does to the card at the right.", render: (renderer) => dialog(renderer, review) });
export const LongList = story({ name: "A long list", description: "Grouped rows in columns, with a filter. The model in use is marked.", render: (renderer) => dialog(renderer, models) });
export const Settings = story({ name: "A panel that stays up", description: "The two automatic settings change in place; the other rows close the panel here.", render: (renderer) => dialog(renderer, settings) });
export const Discard = story({ name: "Something to lose", description: "The answer that removes something is the only one in red, and never the first.", render: (renderer) => dialog(renderer, discard) });
export const TextInput = story({ name: "A line to write", description: "One field; Enter answers.", render: (renderer) => dialog(renderer, name) });
export const Passage = story({ name: "A passage to write", description: "Room for a few lines from the start, and more as they are needed. Ctrl+J starts a line.", render: (renderer) => dialog(renderer, passage) });
export const Secret = story({ name: "A secret", description: "What is typed is hidden and never echoed.", render: (renderer) => dialog(renderer, secret) });
export const Ascii = story({ name: "ASCII and no color", description: "The long list in plain characters.", render: (renderer) => dialog(renderer, models, ASCII) });
export const Light = story({ name: "Light theme", description: "The rating dialog on the shared light palette.", render: (renderer) => dialog(renderer, review, LIGHT) });
