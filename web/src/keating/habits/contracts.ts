import type { BotLook, LookPart, Temperament } from "./bot-look";

export type HabitsMode = "lively" | "calm" | "off";
export type AwayTone = "off" | "gentle" | "spirited" | "dramatic";
export type CareNeed = "charge" | "tune" | "shine";
export type CareCondition = Record<CareNeed, number>;
export type CrateRarity = "common" | "uncommon" | "rare" | "masterwork";
export type LessonGradeKind = "micro" | "repair" | "teach" | "lesson" | "assignment" | "transfer" | "rescue";
export type Rubric = readonly [number, number, number];

export interface HabitCrate {
  id: string;
  rarity: CrateRarity;
  unlockAt: number;
  expiresAt: number;
}

export interface RankedHabitReceipt {
  id: string;
  subject: string;
  family: string;
  checkedAt: number;
  points: number;
}

export interface HabitKeepsake {
  id: string;
  title: string;
  sessionId?: string;
  dueAt: number;
  dusty: boolean;
}

export interface HabitQuestProgress {
  acceptedAt: number;
  completedAt: number | null;
}

/** An outfit saved under a name: the colours, the face and the fitted kit. His own name and manner stay as they are. */
export interface HabitLoadout {
  id: string;
  name: string;
  look: Pick<BotLook, LookPart>;
  kit: Record<string, string>;
}

export interface HabitInventory {
  sparks: number;
  cogs: number;
  polish: number;
  parts: number;
  shards: number;
  shields: number;
  vouchers: number;
}

export interface HabitsSnapshot {
  scope: string;
  day: string;
  dayEndsAt: number;
  streak: number;
  bestStreak: number;
  totalStudyDays: number;
  actualStudyDays: string[];
  rescuedDays: string[];
  studiedToday: boolean;
  rescueUntil: number | null;
  rescueObjective: string | null;
  pauseUntil: number | null;
  restDays: string[];
  tone: AwayTone;
  away: { message: string; stage: "wobble" | "snuffed" | "dusty" | "sheet" } | null;
  condition: CareCondition;
  inventory: HabitInventory;
  crates: HabitCrate[];
  keepsakes: HabitKeepsake[];
  quests: Record<string, HabitQuestProgress>;
  blueprints: Record<string, number>;
  ownedKit: string[];
  equippedKit: Record<string, string>;
  look: BotLook;
  /** Ids of the paints, trims, screens, faces and relics earned so far. Standard issue is not listed. */
  cosmetics: string[];
  /** Ids of kit and cosmetics the learner has not looked at yet. */
  fresh: string[];
  loadouts: HabitLoadout[];
  workshopLP: number;
  overchargeUntil: number | null;
  shelfBonusUntil: number | null;
  dailyBountyUntil: number | null;
  weekendBountyUntil: number | null;
  recessBest: number;
  lastResult: string;
}

export interface HabitsDispatchResult extends HabitsSnapshot {
  outcome: "accepted" | "rejected" | "replayed";
  accepted: boolean;
}

export interface HabitsGrade {
  type: "grade";
  scope: string;
  id: string;
  objective: string;
  kind: LessonGradeKind;
  rubric: Rubric;
  target?: { kind: "quest" | "crate" | "shelf" | "care" | "workshop"; id: string };
  attemptedAt?: number;
  lesson?: { sessionId: string; title: string };
}

export type HabitsCommand =
  | { type: "tone"; value: AwayTone }
  | { type: "planRest"; day: string }
  | { type: "pause"; days: number }
  | { type: "resume" }
  | { type: "dismissAway" }
  | { type: "care"; need: CareNeed }
  | { type: "topUp" }
  | { type: "claim"; crateId: string }
  | { type: "activateWorkshopBonus" }
  | { type: "unlock"; id: string }
  | { type: "unequip"; slot: string }
  | { type: "style"; part: LookPart; id: string }
  | { type: "rename"; name: string }
  | { type: "temperament"; value: Temperament }
  | { type: "seen"; ids: readonly string[] }
  | { type: "saveLoadout"; name: string }
  | { type: "applyLoadout"; id: string }
  | { type: "deleteLoadout"; id: string }
  | { type: "acceptQuest"; questId: string }
  | { type: "craft"; kitId: string }
  | { type: "equip"; kitId: string }
  /** `game` names an arcade game other than Recess: it earns the same rewards under the same daily limit, and leaves the charge and the Recess best alone. */
  | { type: "runEnd"; runId: string; scope?: string; game?: string; result: { quit: boolean; score?: number; care: { used: number; cogs: number; sparks: number; chargeDelta?: number } } }
  | { type: "rankedStudy"; scope: string; receipt: RankedHabitReceipt }
  | HabitsGrade;

/** Dressing the bot. It costs nothing and risks nothing, so these commands work in every companion mode. */
export type HabitLookCommand = Extract<HabitsCommand, { type: "equip" | "unequip" | "style" | "rename" | "temperament" | "seen" | "saveLoadout" | "applyLoadout" | "deleteLoadout" }>;
