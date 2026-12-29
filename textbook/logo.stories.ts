import { type CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { planLogo, type LogoPlan } from "../src/tui/brand/logo.js";
import { LogoStage } from "../src/tui/brand/logo-stage.js";
import { ScrollPane } from "../src/tui/host/scroll-pane.js";
import { FrameRenderable } from "../src/tui/motion/paint.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { ASCII, INDEXED, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Logo",
  component: "LogoStage",
  description: "The mark and the wordmark at every size, drawn from one shape. The mark is a solid: it turns, it never bends.",
});

/** How long the outline runs before the pretend tutor is ready. */
const STARTING_MS = 1_800;

function mount(renderer: CliRenderer, stage: StoryStage, plan: LogoPlan): { view: FrameRenderable; logo: LogoStage } {
  const { painter, profile } = stage.theme;
  const view = new FrameRenderable(renderer, { painter });
  return { view, logo: new LogoStage(view, stage.motion, plan, profile.design.colorMode) };
}

function logo(renderer: CliRenderer, options: { env?: TerminalEnvironment; opening?: boolean } = {}) {
  const stage = new StoryStage(renderer, "logo", options.env);
  const { view, logo } = mount(renderer, stage, planLogo(0, 0, stage.theme.profile.encoding));
  const open = () => {
    logo.open();
    stage.motion.after(STARTING_MS, () => logo.ready());
  };
  view.onMouseDown = () => { if (options.opening) open(); else logo.turn(); };
  stage.add(view);
  // Light spills into the rows and columns around the ink, so the logo leaves them free.
  stage.whenSized((columns, rows) => logo.fit(planLogo(columns - 8, rows - 4, stage.theme.profile.encoding), columns, rows));
  if (options.opening) open();
  return stage;
}

function sizes(renderer: CliRenderer) {
  const stage = new StoryStage(renderer, "logo-sizes");
  const list = new ScrollPane(renderer, { theme: stage.theme, flexGrow: 1, contentOptions: { gap: 1, paddingLeft: 2, paddingTop: 1 } });
  for (const [columns, rows] of [[80, 14], [40, 10], [56, 5], [36, 3], [16, 8], [16, 5], [12, 1]] as const) {
    const plan = planLogo(columns, rows, stage.theme.profile.encoding);
    list.add(mount(renderer, stage, plan).view);
  }
  stage.add(list);
  return stage;
}

export const Opening = story({ name: "Startup", description: "The outline runs until the tutor is ready, then the mark fills in and the letters follow. Click to see it again.", render: (renderer) => logo(renderer, { opening: true }) });
export const AtRest = story({ name: "At rest", description: "As the home screen holds it: now and then a glint crosses it, or it takes a turn. Click to turn it.", render: (renderer) => logo(renderer) });
export const Sizes = story({ name: "Every size", description: "What is drawn as the room gets smaller: the lockup with drawn letters, the lockup with typed ones, the letters alone, the mark, a line of type. Scrolls.", render: (renderer) => sizes(renderer) });
export const Quadrants = story({ name: "Quarter blocks", description: "KEATING_LOGO_STYLE=quadrant, for fonts that draw Braille badly.", render: (renderer) => logo(renderer, { env: { KEATING_LOGO_STYLE: "quadrant" } }) });
export const HalfBlocks = story({ name: "Half blocks", description: "What the Linux console gets, whose font has no Braille.", render: (renderer) => logo(renderer, { env: { KEATING_LOGO_STYLE: "half" } }) });
export const Ascii = story({ name: "ASCII and no color", description: "Plain characters, picked by how much of each cell is inked.", render: (renderer) => logo(renderer, { env: ASCII }) });
export const Indexed = story({ name: "256 colors", description: "Light quantised to the indexed palette.", render: (renderer) => logo(renderer, { env: INDEXED }) });
export const Light = story({ name: "Light theme", description: "Ink on paper: what is bright on a dark ground is dark here.", render: (renderer) => logo(renderer, { env: LIGHT }) });
