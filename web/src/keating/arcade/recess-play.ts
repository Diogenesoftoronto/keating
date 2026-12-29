import type { RecessPack, RecessResult } from "../../components/recess/types";
import type { HabitLesson } from "../habits/lesson";
import { recessPlainText } from "../habits/recess-lesson";
import { gameItemId, type GameContent } from "./content";
import { SKILL_BY_KIND, gameContentFromLesson } from "./lesson-content";
import { missCards, type MissCard } from "./record";
import type { GameCheck } from "./session";

/* A Recess flight as the learner record keeps it. Its questions go by the ids the arcade's boards know them
 * by, so an idea met in a gate and again on a board that day is one piece of evidence. */

export interface RecessPlay {
  topic: string;
  /** What the flight asked and how it was first answered: its gates, then the Second Wind question. */
  checks: readonly GameCheck[];
  content: Pick<GameContent, "id" | "origin" | "items">;
  /** The misses as flashcards. A question about a picture makes none: a card could not show it. */
  cards: readonly MissCard[];
}

/** A flight over the learner's own chat. A demo flight says nothing about their lessons, so it has no record. */
export function recessPlay(lesson: HabitLesson, pack: RecessPack, result: Pick<RecessResult, "gates" | "wind">): RecessPlay {
  const asked = [...pack.gates, ...(pack.revive ?? [])];
  const checks: GameCheck[] = [], pictured = new Set<string>();
  for (const answer of [...result.gates, ...(result.wind ? [result.wind] : [])]) {
    const question = asked.find(item => answer.id ? item.id === answer.id : item.q === answer.q);
    const itemId = answer.id ?? gameItemId("rq", answer.kind ?? "", answer.q, answer.right);
    if (checks.some(check => check.itemId === itemId)) continue;
    if (question?.image) pictured.add(itemId);
    checks.push({
      itemId, skill: answer.kind ? SKILL_BY_KIND[answer.kind] : "recall", ...(answer.kind ? { kind: answer.kind } : {}), prompt: answer.q, right: answer.right,
      picked: answer.picked, ok: answer.ok, credit: answer.ok ? 1 : 0, ...(question?.source ? { source: { ...question.source } } : {}),
    });
  }
  const known = gameContentFromLesson(lesson);
  const topic = known?.topic ?? (recessPlainText(pack.title) || "Lesson");
  const content = known ?? { id: `recess:${pack.id}`, origin: "chat" as const, items: [] };
  return { topic, checks, content, cards: missCards({ checks: checks.filter(check => !pictured.has(check.itemId)) }, content) };
}
