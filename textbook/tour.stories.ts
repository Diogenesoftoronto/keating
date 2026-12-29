import type { CliRenderer } from "@opentui/core";
import { defineStories, story } from "textbook-sh";
import { TourScreen } from "../src/tui/host/tour-screen.js";
import { navigateTuiOnboarding, tuiOnboardingActionForKey, tuiOnboardingPages } from "../src/tui/onboarding.js";
import type { TerminalEnvironment } from "../src/tui/terminal-profile.js";
import { ASCII, LIGHT, StoryStage } from "./stage.js";

export default defineStories({
  title: "Keating/Tour",
  component: "TourScreen",
  description: "The keyboard tour, one idea per page beside the mark, which swings round between pages. Space goes on, the left arrow goes back.",
});

function tour(renderer: CliRenderer, options: { env?: TerminalEnvironment; page?: number; hasProvider?: boolean } = {}) {
  const stage = new StoryStage(renderer, "tour", options.env);
  const screen = new TourScreen(renderer, stage);
  const pages = tuiOnboardingPages({ hasProvider: options.hasProvider ?? true });
  let index = options.page ?? 0;
  const show = () => screen.show(pages, index, { columns: stage.width, height: stage.height });
  stage.whenSized(show);
  stage.whenPressed((key) => {
    const action = tuiOnboardingActionForKey(key);
    if (action === null || action === "skip") return;
    index = navigateTuiOnboarding(index, action, pages.length).pageIndex;
    show();
  });
  stage.add(screen.root);
  return stage;
}

export const FirstPage = story({ name: "First page", description: "Where a new learner starts. Space turns to the next page and swings the mark round.", render: (renderer) => tour(renderer) });
export const Keys = story({ name: "The keys", description: "The page with a table: a key and what it does.", render: (renderer) => tour(renderer, { page: 2 }) });
export const NoProvider = story({ name: "No provider yet", description: "The second page says what was found; here, nothing.", render: (renderer) => tour(renderer, { page: 1, hasProvider: false }) });
export const LastPage = story({ name: "Last page", description: "The mark comes square, and the keys offer a way out.", render: (renderer) => tour(renderer, { page: tuiOnboardingPages().length - 1 }) });
export const Ascii = story({ name: "ASCII and no color", description: "The mark in plain characters.", render: (renderer) => tour(renderer, { page: 2, env: ASCII }) });
export const Light = story({ name: "Light theme", description: "The tour on the shared light palette.", render: (renderer) => tour(renderer, { page: 3, env: LIGHT }) });
