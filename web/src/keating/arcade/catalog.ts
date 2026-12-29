import type { GameContent, GameSkill } from "./content";
import { bookmothReady, mothCards } from "./bookmoth";
import { misprintReady, printTexts } from "./misprint";
import type { ArcadeGameId } from "./session";
import { traceReady } from "./trace";

/* Every game Keating has, in one list: what it trains, how it plays, and what it needs from a lesson. */

/** Recess flies over the chat in its own shell; the rest of the ids are boards the arcade opens itself. */
export type PlayableId = ArcadeGameId | "recess";
/** Activities Keating sets in the chat, or that wait in Coming up. */
export type ActivityId = "quiz" | "flashcards" | "language";

export interface GameInfo {
  id: PlayableId;
  name: string;
  /** What the learner does, in one line. */
  play: string;
  trains: readonly GameSkill[];
  /** A usual session. */
  minutes: string;
  /** Three lines at most, shown before the first game and from the pause card. */
  rules: readonly string[];
}

export const ARCADE_GAMES: readonly GameInfo[] = [
  {
    id: "trace", name: "Trace", play: "Wire the steps in order before the pulse runs out of wire.", trains: ["ordering"], minutes: "1–3 min",
    rules: [
      "Pick the step that comes next to run the wire to it. The last step lights the lamp.",
      "The pulse follows your wire. If it meets a loose end, or you pick a wrong step, a fuse blows. Three fuses to a circuit.",
      "Some steps belong to another circuit, so leave them out. A circuit you miss comes round once more at the end.",
    ],
  },
  {
    id: "misprint", name: "Misprint", play: "Strike the wrong lines before the press takes them.", trains: ["discrimination"], minutes: "2–3 min",
    rules: [
      "Lines from the lesson come off the press. Strike the ones that are wrong and leave the true ones alone.",
      "A misprint that goes under the roller costs a drop of ink, and so does a true line struck out. Five clean strikes win a drop back.",
      "On a page proof exactly one line is wrong. Find it.",
    ],
  },
  {
    id: "bookmoth", name: "Bookmoth", play: "Put back the words a moth is eating. No clock, only turns.", trains: ["recall", "transfer"], minutes: "2–4 min",
    rules: [
      "Each bite is a line with its words missing. Put the right slip in the hole before the bite lands.",
      "Sure of a slip? Say so first: it shakes off twice the dust, and costs a page if you are wrong.",
      "Right answers earn sparks for the lamp, smoke and tape. Three in a row daze the moth for a turn.",
    ],
  },
  {
    id: "recess", name: "Recess", play: "Fly through this chat and answer gates to power up the robot.", trains: ["recall", "discrimination", "transfer"], minutes: "2 min",
    rules: ["Dodge what the lesson throws at you.", "Fly through the gate with the right answer.", "Gates you miss are in the flight log afterwards."],
  },
];

export const gameInfo = (id: PlayableId): GameInfo => ARCADE_GAMES.find(game => game.id === id)!;

export interface ActivityInfo {
  id: ActivityId;
  name: string;
  play: string;
  trains: readonly GameSkill[];
  minutes: string;
  /** Asks Keating for one, as a draft the learner can edit before sending. */
  ask: string;
}

export const ARCADE_ACTIVITIES: readonly ActivityInfo[] = [
  {
    id: "quiz", name: "Quiz round", play: "Keating writes the questions, marks them and explains what you missed.", trains: ["recall", "transfer"], minutes: "3–5 min",
    ask: "Quiz me on the current topic, one question at a time.",
  },
  {
    id: "flashcards", name: "Flashcard recall", play: "Say the answer, turn the card, rate yourself. Cards come back when they are due.", trains: ["recall"], minutes: "1–5 min",
    ask: "Make flashcards to help me review the current topic.",
  },
  {
    id: "language", name: "Language practice", play: "Type, choose or say the phrase, in the language you are learning.", trains: ["recall", "discrimination"], minutes: "3 min",
    ask: "Set me a short round of language practice on the phrases from this chat.",
  },
];

export const SKILL_LABELS: Record<GameSkill, string> = { recall: "Recall", ordering: "Ordering", discrimination: "Telling apart", transfer: "Using it" };

/** How much a lesson gives a game to work with, and what it would need when that is not enough. */
export interface GameFit {
  ready: boolean;
  /** Sequences, statements or cards. */
  count: number;
  /** "3 sequences", for the arcade's list. */
  has: string;
  needs: string;
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function gameFit(id: ArcadeGameId, content: GameContent | null): GameFit {
  if (id === "trace") {
    const count = content ? content.items.filter(item => item.type === "sequence").length : 0;
    return { ready: Boolean(content && traceReady(content)), count, has: counted(count, "sequence", "sequences"), needs: "Needs steps in an order: a process, a timeline or a method." };
  }
  if (id === "misprint") {
    const count = content ? printTexts(content).length + content.items.filter(item => item.type === "fault").length : 0;
    return { ready: Boolean(content && misprintReady(content)), count, has: counted(count, "line to proofread", "lines to proofread"), needs: "Needs a few more plain statements to get wrong." };
  }
  const count = content ? mothCards(content).length : 0;
  return { ready: Boolean(content && bookmothReady(content)), count, has: counted(count, "card", "cards"), needs: "Needs a few more terms or questions to make cards of." };
}

/** What to ask Keating for when a lesson cannot feed a game yet. */
export const FEED_DRAFTS: Record<ArcadeGameId, string> = {
  trace: "Walk me through the main process in this topic as a numbered list of short steps, in the order they happen.",
  misprint: "Summarise what we have covered so far as six short, plain statements.",
  bookmoth: "List the key terms from this topic, each with a one-line meaning.",
};
