import type { PlayableId } from "../keating/arcade/catalog";

interface LandingGame {
  id: PlayableId;
  name: string;
  /** What the player does. The boards say it in the arcade's own words. */
  play: string;
  /** What the recording shows, for whoever cannot see it. */
  shows: string;
}

/** The games in the order the page shows them. Each has a recording in `/landing/games/`, one on light paper and one on dark. */
export const LANDING_GAMES: readonly LandingGame[] = [
  {
    id: "recess", name: "Recess",
    play: "In Recess, the robot puts on a jetpack and flies through the words you just read. When a gate comes down, the right answer is the way through.",
    shows: "Keating’s robot flies a jetpack over a chat about trees, and words fall out of the lines. A gate asks: true or false, soil gives a tree the carbon for its wood? The robot flies through False.",
  },
  {
    id: "trace", name: "Trace", play: "Wire the steps in order before the pulse runs out of wire.",
    shows: "Five steps from sunlight to wood, wired in order until a lamp lights up.",
  },
  {
    id: "misprint", name: "Misprint", play: "Strike the wrong lines before the press takes them.",
    shows: "A printed sheet about trees. In the line “The tree lost about 74 kilos”, the word lost is struck out and gained is written in.",
  },
  {
    id: "bookmoth", name: "Bookmoth", play: "Put back the words a moth is eating. No clock, only turns.",
    shows: "A moth has eaten a word out of “The tree gained about 74 kilos”. The slip with the word gained goes back into the hole.",
  },
];
