import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { createSacredSidebar } from "../src/tui/sacred-sidebar.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { recentEvents, sessions, type FixtureSession } from "./fixtures.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Sidebar",
  component: "createSacredSidebar",
  description: "Production navigation and session tree with authored offline fixtures; activations update only this preview.",
});

function sidebar(renderer: CliRenderer, options: { empty?: boolean; env?: TerminalEnvironment; narrow?: boolean; sessionFocus?: boolean } = {}) {
  const stage = new StoryStage(renderer, "sidebar", options.env);
  const { theme } = stage;
  stage.flexDirection = "row";
  const content = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, padding: 1, gap: 1 });
  const status = new TextRenderable(renderer, { content: "Preview ready. Select an action or session.", ...theme.type("text"), wrapMode: "word" });
  content.add(new TextRenderable(renderer, { content: "Offline component preview\n\nArrow keys select. Enter activates.\nTab moves between sidebar lists.\nDrag the handle to resize.", ...theme.type("muted"), wrapMode: "word" }));
  content.add(status);
  const component = createSacredSidebar<FixtureSession>(renderer, {
    id: "textbook-sacred-sidebar", theme, width: options.narrow ? 24 : 34, minWidth: 18, maxWidth: 44,
    identity: "Learner",
    navigation: [{ id: "new", label: "New lesson", hint: ":n" }, { id: "library", label: "Library", hint: ":l" }, { id: "settings", label: "Settings" }],
    sessions: options.empty ? [] : sessions,
    activity: options.empty ? [] : recentEvents(theme.profile.marks),
    onNavigate: (item) => { status.content = `Action activated: ${item.label} (preview only)`; },
    onSessionActivate: (value) => { status.content = `Session activated: ${value.title} (preview only)`; },
    onResizeRequest: (width) => { component.setWidth(width); },
    onFocusEscape: () => { component.focusNavigation(); },
  });
  stage.add(component.root);
  stage.add(content);
  // Its focus listeners must be removed before the text buffers below them are torn down.
  stage.whenClosed(() => component.destroy());
  if (options.sessionFocus) component.focusSessions();
  else component.focusNavigation();
  return stage;
}

export const SessionTree = story({ name: "Session tree", description: "Interactive actions, forked lesson sessions, recent activity, and resizable sidebar.", render: (renderer) => sidebar(renderer) });
export const Empty = story({ name: "No sessions yet", description: "First-run session state with navigation available.", render: (renderer) => sidebar(renderer, { empty: true }) });
export const FocusedSessions = story({ name: "Session keyboard focus", description: "Session list starts focused; Enter or click shows the activated session in the preview.", render: (renderer) => sidebar(renderer, { sessionFocus: true }) });
export const NarrowAscii = story({ name: "Narrow ASCII sidebar", description: "24-column sidebar with ASCII tree fallback and truncated labels.", render: (renderer) => sidebar(renderer, { narrow: true, env: ASCII }) });
export const Light = story({ name: "Light theme", description: "Sidebar and activation feedback on the shared light palette.", render: (renderer) => sidebar(renderer, { env: LIGHT }) });
