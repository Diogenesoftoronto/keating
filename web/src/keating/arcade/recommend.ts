import type { RecessQuestionKind } from "../../components/recess/types";
import type { RecessMastery } from "../habits/recess-mastery";
import { gameFit, gameInfo, type PlayableId } from "./catalog";
import type { GameContent, GameSkill } from "./content";
import { SKILL_BY_KIND } from "./lesson-content";
import type { ArcadeMemory } from "./memory";
import type { ArcadeGameId } from "./session";

/* Which game to offer first, and why. The reason is always a fact the learner can check: what the lesson
 * holds, what they have been missing, or how many cards are due. */

export interface ArcadeSituation {
  /** What this chat can feed the games. */
  lesson: GameContent | null;
  /** Whether Recess has enough of this chat to fly on. */
  recess: boolean;
  /** The deck with the most cards due, as game content, and how many of its cards are due. */
  due: GameContent | null;
  dueCount: number;
  /** How the learner has done on each kind of question, from the games they have played. */
  mastery: RecessMastery;
  memory: ArcadeMemory;
  now: number;
}

export interface ArcadePick {
  game: PlayableId;
  /** What it would be played on. */
  feed: "lesson" | "due";
  reason: string;
}

const HOUR = 60 * 60 * 1000;
/** This many due cards are worth a session of their own. */
const DUE_ENOUGH = 5;
/** Items at which a game has all it can use of a lesson. */
const PLENTY: Record<ArcadeGameId, number> = { trace: 2, misprint: 9, bookmoth: 10 };

/** Right and missed for a skill, over the kinds of question that exercise it. */
export function skillRecord(mastery: RecessMastery, skill: GameSkill): { right: number; missed: number } {
  const out = { right: 0, missed: 0 };
  for (const [kind, record] of Object.entries(mastery)) {
    if (!record || SKILL_BY_KIND[kind as RecessQuestionKind] !== skill) continue;
    out.right += record.right;
    out.missed += record.missed;
  }
  return out;
}

/** Above 1 for a skill the learner misses, 1 for one they have not been asked for, below it for one they have. */
function need(mastery: RecessMastery, skills: readonly GameSkill[]): number {
  const each = skills.map(skill => {
    const { right, missed } = skillRecord(mastery, skill), seen = right + missed;
    return seen < 1 ? 1 : 0.6 + (missed + 0.5) / (seen + 1);
  });
  return Math.max(...each);
}

const MISSED: Record<GameSkill, string> = {
  ordering: "steps in order", discrimination: "telling right from nearly right", recall: "bringing back a term", transfer: "using an idea somewhere new",
};

/** What the lesson of this page is called: it is played on where it was taught. */
export const lessonName = (lesson: GameContent | null) => lesson?.origin === "repository" ? "This repository" : lesson?.origin === "paper" ? "This paper" : "This chat";

function reasonFor(id: ArcadeGameId, situation: ArcadeSituation, has: string): string {
  const [skill] = [...gameInfo(id).trains].sort((a, b) => {
    const miss = (item: GameSkill) => { const { right, missed } = skillRecord(situation.mastery, item); return missed / Math.max(1, right + missed); };
    return miss(b) - miss(a);
  });
  const { right, missed } = skillRecord(situation.mastery, skill);
  const here = lessonName(situation.lesson);
  if (missed >= 1.5 && missed >= right * 0.5) return `${here} has ${has}, and ${MISSED[skill]} is what you have missed most lately.`;
  if (right + missed < 1) return `${here} has ${has}, and you have not tried ${id === "trace" ? "putting them in order" : id === "misprint" ? "telling the true ones from the wrong ones" : "playing them"} yet.`;
  return `${here} has ${has}.`;
}

/**
 * The game to offer first. A pile of due cards comes before anything; otherwise the game that trains what
 * the learner misses most, on a lesson that can fill it, and not the one they have just played.
 */
export function recommendGame(situation: ArcadeSituation): ArcadePick | null {
  const { lesson, due, dueCount, mastery, memory, now, recess } = situation;
  const justPlayed = (id: ArcadeGameId) => now - (memory[id]?.at ?? -Infinity) < HOUR;
  if (due && dueCount >= DUE_ENOUGH && gameFit("bookmoth", due).ready && !justPlayed("bookmoth")) {
    return { game: "bookmoth", feed: "due", reason: `${dueCount} cards are due in “${due.title}”, and Bookmoth deals those first.` };
  }
  const options = (["trace", "misprint", "bookmoth"] as const).map(id => {
    const fit = gameFit(id, lesson);
    const score = fit.ready ? need(mastery, gameInfo(id).trains) * Math.min(1, 0.4 + 0.6 * fit.count / PLENTY[id]) * (justPlayed(id) ? 0.5 : 1) : 0;
    return { id, fit, score };
  }).filter(option => option.score > 0).sort((a, b) => b.score - a.score);
  const [best] = options;
  if (best) return { game: best.id, feed: "lesson", reason: reasonFor(best.id, situation, best.fit.has) };
  if (recess) return { game: "recess", feed: "lesson", reason: "This chat has enough in it to fly through." };
  if (due && dueCount && gameFit("bookmoth", due).ready) return { game: "bookmoth", feed: "due", reason: `${dueCount === 1 ? "1 card is" : `${dueCount} cards are`} due in “${due.title}”.` };
  return null;
}
