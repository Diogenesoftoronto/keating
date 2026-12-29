import type { CrateRarity, HabitsSnapshot } from "./contracts";
import { COSMETICS, CRATE_NAMES, type Cosmetic, type MilestoneMetric, type Provenance } from "./look-catalog";
import { HABIT_KIT, HABIT_QUESTS, type HabitKitPiece } from "./quest-catalog";

/** Anything the learner can collect: kit he is fitted with, a colour or face he wears, or a relic on the shelf. */
export type CollectionPiece = Cosmetic | HabitKitPiece;

export const COLLECTION: readonly CollectionPiece[] = [...COSMETICS, ...HABIT_KIT];

const byId = new Map(COLLECTION.map(piece => [piece.id, piece]));

export function collectionPiece(id: string): CollectionPiece | undefined {
  return byId.get(id);
}

/** Every piece a crate of this rarity can hold. */
export function crateHoldings(rarity: CrateRarity): readonly CollectionPiece[] {
  return COLLECTION.filter(({ source }) => source.kind === "crate" && source.rarity === rarity);
}

type StudyRecord = Pick<HabitsSnapshot, "bestStreak" | "totalStudyDays" | "workshopLP" | "quests">;

/** The learner's figure for a milestone. A best streak counts even after the streak has ended. */
export function milestoneCount(record: StudyRecord, metric: MilestoneMetric): number {
  const done = (id: string) => record.quests[id]?.completedAt != null;
  switch (metric) {
    case "streak": return record.bestStreak;
    case "days": return record.totalStudyDays;
    case "points": return record.workshopLP;
    case "quests": return HABIT_QUESTS.filter(quest => done(quest.id)).length;
    case "expeditions": {
      const names = new Set(HABIT_QUESTS.flatMap(quest => quest.expedition ?? []));
      return [...names].filter(name => HABIT_QUESTS.every(quest => quest.expedition !== name || done(quest.id))).length;
    }
  }
}

const questTitle = (id: string) => HABIT_QUESTS.find(quest => quest.id === id)?.title ?? id;
const several = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const milestoneSteps: Readonly<Record<MilestoneMetric, { todo(count: number): string; done(count: number): string }>> = {
  streak: { todo: count => `Study ${count} days in a row.`, done: count => `For a ${count}-day streak.` },
  days: { todo: count => `Study on ${several(count, "day")}.`, done: count => `For ${several(count, "study day")}.` },
  points: { todo: count => `Earn ${count} workshop points.`, done: count => `For ${count} workshop points.` },
  quests: { todo: count => count === 1 ? "Finish your first quest." : `Finish ${count} quests.`,
    done: count => count === 1 ? "For your first finished quest." : `For ${count} finished quests.` },
  expeditions: { todo: count => count === 1 ? "Finish an expedition." : `Finish ${count} expeditions.`,
    done: count => count === 1 ? "For a finished expedition." : `For ${count} finished expeditions.` },
};

/** Tells the learner how to earn a locked piece. */
export function howToEarn(source: Provenance): string {
  switch (source.kind) {
    case "standard": return "He came with it.";
    case "quest": return `Finish the quest “${questTitle(source.questId)}”, then build it at the bench.`;
    case "expedition": return `Finish the expedition “${source.name}”, then build it at the bench.`;
    case "bench": return "Build it at the bench.";
    case "crate": return `Found in a ${CRATE_NAMES[source.rarity]}.`;
    case "milestone": return milestoneSteps[source.metric].todo(source.count);
    case "shards": return `Trade ${several(source.cost, "blueprint shard")}.`;
  }
}

/** Says where an owned piece came from. */
export function originOf(source: Provenance): string {
  switch (source.kind) {
    case "standard": return "Standard issue.";
    case "quest": return `From the quest “${questTitle(source.questId)}”.`;
    case "expedition": return `From the expedition “${source.name}”.`;
    case "bench": return "Built at the bench.";
    case "crate": return `Found in a ${CRATE_NAMES[source.rarity]}.`;
    case "milestone": return milestoneSteps[source.metric].done(source.count);
    case "shards": return `Traded for ${several(source.cost, "blueprint shard")}.`;
  }
}

/** How far the learner is toward a piece that can be counted. Null when it comes down to luck or a build. */
export function progressToward(source: Provenance, record: StudyRecord & Pick<HabitsSnapshot, "inventory">): { have: number; need: number } | null {
  if (source.kind === "milestone") return { have: Math.min(source.count, milestoneCount(record, source.metric)), need: source.count };
  if (source.kind === "shards") return { have: Math.min(source.cost, record.inventory.shards), need: source.cost };
  return null;
}

export function ownsPiece(holdings: Pick<HabitsSnapshot, "cosmetics" | "ownedKit">, piece: CollectionPiece): boolean {
  return piece.rarity === "standard" || ("part" in piece ? holdings.cosmetics : holdings.ownedKit).includes(piece.id);
}

/** True when the learner can build a locked piece, or trade for it, with what is in the drawer now. */
export function canMake(state: Pick<HabitsSnapshot, "cosmetics" | "ownedKit" | "inventory" | "blueprints">, piece: CollectionPiece): boolean {
  if (ownsPiece(state, piece)) return false;
  if (piece.source.kind === "shards") return state.inventory.shards >= piece.source.cost;
  return !("part" in piece) && piece.parts > 0 && state.inventory.parts >= piece.parts && (state.blueprints[piece.id] ?? 0) >= piece.blueprints;
}

/** What changed hands between two snapshots, for the card that shows an opened crate. */
export interface CrateFinds { pieces: CollectionPiece[]; shards: number; shields: number; vouchers: number }
export function crateFinds(before: HabitsSnapshot, after: HabitsSnapshot): CrateFinds {
  const gained = (key: "shards" | "shields" | "vouchers") => Math.max(0, after.inventory[key] - before.inventory[key]);
  return {
    pieces: COLLECTION.filter(piece => ownsPiece(after, piece) && !ownsPiece(before, piece)),
    shards: gained("shards"), shields: gained("shields"), vouchers: gained("vouchers"),
  };
}
