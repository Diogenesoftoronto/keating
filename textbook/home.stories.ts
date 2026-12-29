import { TextRenderable, type CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import type { HomeAction, HomeFacts } from "../src/tui/home.js";
import { HomeScreen } from "../src/tui/host/home-screen.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { firstVisit, returningLearner } from "./fixtures.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Home",
  component: "HomeScreen",
  description: "What there is to do before the first word of a session. It offers only what is really there; choosing updates only this preview.",
});

function chosen(action: HomeAction): string {
  return `Chosen: ${action.kind === "ask" ? action.question : action.kind === "resume" ? `resume ${action.path}` : action.kind} (preview only)`;
}

function home(renderer: CliRenderer, facts: HomeFacts, options: { env?: TerminalEnvironment; rows?: number } = {}) {
  const stage = new StoryStage(renderer, "home", options.env);
  const screen = new HomeScreen(renderer, stage);
  const status = new TextRenderable(renderer, { content: "Arrow keys choose, Enter opens. Click the logo to turn it.", height: 1, marginTop: 1, flexShrink: 0, wrapMode: "none", ...stage.theme.type("muted") });
  screen.onChoose = (action) => { status.content = chosen(action); };
  screen.armed = true;
  screen.learn(facts);
  stage.whenPressed((key) => {
    if (key.name === "up") screen.move(-1);
    else if (key.name === "down") screen.move(1);
    else if (key.name === "return") screen.choose();
  });
  stage.add(screen.root);
  stage.add(status);
  stage.whenSized((columns, rows) => screen.setPage({ columns, rows: Math.min(options.rows ?? rows, rows - 2) }));
  return stage;
}

export const Returning = story({ name: "Coming back", description: "Sessions to pick up, cards that are due, a course on disk, a question to start from, and the days studied this week.", render: (renderer) => home(renderer, returningLearner) });
export const FirstVisit = story({ name: "First visit, no model", description: "Nothing can answer yet, so connecting a model comes first; the questions are there to look forward to.", render: (renderer) => home(renderer, firstVisit) });
export const Fading = story({ name: "Nothing due, something fading", description: "With no card due, a topic that is probably fading is offered as a question.", render: (renderer) => home(renderer, { ...returningLearner, dueCards: 0, sessions: returningLearner.sessions.slice(0, 1), courses: [] }) });
export const Short = story({ name: "Fourteen rows", description: "The list decides first; the logo takes what is left.", render: (renderer) => home(renderer, returningLearner, { rows: 14 }) });
export const Ascii = story({ name: "ASCII and no color", description: "Weight tells the roles apart where color cannot.", render: (renderer) => home(renderer, returningLearner, { env: ASCII }) });
export const Light = story({ name: "Light theme", description: "The same screen on the shared light palette.", render: (renderer) => home(renderer, returningLearner, { env: LIGHT }) });
