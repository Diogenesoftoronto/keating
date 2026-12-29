import { BOT_NAME, type LookPart, type Temperament } from "./bot-look";
import type { CrateRarity } from "./contracts";

/** The figures a milestone can count. `collection.ts` reads each one from the learner's record. */
export type MilestoneMetric = "streak" | "days" | "points" | "quests" | "expeditions";
export type ItemRarity = "standard" | CrateRarity;

/** Where a piece comes from. Every catalogue entry names one, so a locked piece can say how to earn it. */
export type Provenance =
  | { kind: "standard" }
  | { kind: "quest"; questId: string }
  | { kind: "expedition"; name: string }
  | { kind: "bench" }
  | { kind: "crate"; rarity: CrateRarity }
  | { kind: "milestone"; metric: MilestoneMetric; count: number }
  | { kind: "shards"; cost: number };

/** A piece that changes how the bot is drawn, or a relic that only sits on the shelf. */
export interface Cosmetic {
  /** Namespaced by part, such as "paint:chalk". */
  id: string;
  part: LookPart | "relic";
  name: string;
  rarity: ItemRarity;
  source: Provenance;
  lore: string;
  /** The colour a paint, trim or phosphor lays down, as #rrggbb. Faces and relics have none. */
  color?: string;
  /** How a paint takes the light. Satin unless it says otherwise. */
  finish?: "matte" | "enamel" | "metal";
  /** A relic's cell in the kit-extras sheet. */
  cell?: number;
}

const standard = { rarity: "standard", source: { kind: "standard" } } as const;
const crate = (rarity: CrateRarity) => ({ rarity, source: { kind: "crate", rarity } } as const);
const shards = (rarity: ItemRarity, cost: number) => ({ rarity, source: { kind: "shards", cost } } as const);
const milestone = (rarity: ItemRarity, metric: MilestoneMetric, count: number) => ({ rarity, source: { kind: "milestone", metric, count } } as const);

export const COSMETICS: readonly Cosmetic[] = [
  // Housing paint: the head, torso, limbs and boot uppers.
  { id: "paint:cream", part: "paint", name: "Bakelite cream", ...standard, color: "#e3ccab",
    lore: "The shell he was issued in, warm as an old telephone." },
  { id: "paint:typewriter", part: "paint", name: "Typewriter grey", ...standard, color: "#a9aba6",
    lore: "Office grey, from the years when ideas arrived with a carriage return." },
  { id: "paint:duckegg", part: "paint", name: "Duck-egg blue", ...standard, color: "#9cc3c1",
    lore: "The pale blue of library walls painted once, in 1958, and never since." },
  { id: "paint:chalk", part: "paint", name: "Chalk matte", ...crate("common"), color: "#eeece6", finish: "matte",
    lore: "The soft white of a blackboard ledge after a long proof." },
  { id: "paint:copper", part: "paint", name: "Anodized copper", ...crate("common"), color: "#c97c50", finish: "metal",
    lore: "Kettle-bright, with the faint blush of a well-used coil." },
  { id: "paint:enamel", part: "paint", name: "Green enamel", ...crate("common"), color: "#5f9a77", finish: "enamel",
    lore: "Reading-lamp green, baked on in three patient coats." },
  { id: "paint:buckram", part: "paint", name: "Library buckram", ...crate("uncommon"), color: "#96444a",
    lore: "Oxblood bookcloth, the binding of volumes nobody may take home." },
  { id: "paint:brass", part: "paint", name: "Hammered brass", ...crate("uncommon"), color: "#b8964a", finish: "metal",
    lore: "Instrument brass, the kind that is played rather than displayed." },
  { id: "paint:rose", part: "paint", name: "Marginalia rose", ...shards("uncommon", 3), color: "#dc98a2",
    lore: "The pink of a pencilled heart beside a line worth keeping." },
  { id: "paint:blueprint", part: "paint", name: "Blueprint blue", ...milestone("uncommon", "points", 180), color: "#4a76b4",
    lore: "Cyanotype blue, for a bot who has spent real hours at the bench." },
  { id: "paint:slate", part: "paint", name: "Blackboard slate", ...milestone("rare", "streak", 14), color: "#5d6872", finish: "matte",
    lore: "A fortnight of days in a row leaves this much chalk on a person." },
  { id: "paint:ink", part: "paint", name: "India ink", ...milestone("rare", "days", 30), color: "#3d424e", finish: "enamel",
    lore: "Thirty study days, ground fine and poured over the whole machine." },
  { id: "paint:gilded", part: "paint", name: "Gilded cloth", ...crate("masterwork"), color: "#d9a53a", finish: "metal",
    lore: "Gold leaf over linen. It arrives only in a Gilded folio." },

  // Trim: the ear caps, cuff studs, boot stripes and chest badge.
  { id: "trim:green", part: "trim", name: "Phosphor green", ...standard, color: "#29993b",
    lore: "The green he was built with, matched to his own screen." },
  { id: "trim:cobalt", part: "trim", name: "Ribbon blue", ...standard, color: "#2f66d0",
    lore: "Typewriter-ribbon blue, for the second colour on the spool." },
  { id: "trim:red", part: "trim", name: "Correction red", ...standard, color: "#cf4a3f",
    lore: "The colour of a tutor’s pencil, used kindly." },
  { id: "trim:verdigris", part: "trim", name: "Verdigris", ...milestone("common", "streak", 3), color: "#1f9e98",
    lore: "What copper becomes when it keeps turning up." },
  { id: "trim:amber", part: "trim", name: "Signal amber", ...milestone("common", "points", 60), color: "#e39a17",
    lore: "The lamp that says a machine is thinking, not stuck." },
  { id: "trim:violet", part: "trim", name: "Proofreader’s violet", ...crate("uncommon"), color: "#7d52c8",
    lore: "Indelible pencil. It does not rub out, so it is used with care." },
  { id: "trim:ivory", part: "trim", name: "Piano ivory", ...shards("uncommon", 2), color: "#efe6cf",
    lore: "Pale keys for a quiet machine. Best against a dark housing." },
  { id: "trim:graphite", part: "trim", name: "Pencil graphite", ...shards("uncommon", 2), color: "#5a5f68",
    lore: "A soft 2B grey, the colour of a first draft." },

  // Screen tints, named for the cathode-ray phosphors they imitate.
  { id: "screen:p1", part: "screen", name: "P1 green", ...standard, color: "#4fe852",
    lore: "The classic terminal phosphor. It is what he woke up with." },
  { id: "screen:p3", part: "screen", name: "P3 amber", ...standard, color: "#ffb52e",
    lore: "Easier on late-night eyes, or so every amber monitor claimed." },
  { id: "screen:p4", part: "screen", name: "P4 paper white", ...crate("uncommon"), color: "#eef1e6",
    lore: "The white of an early word processor: one lit page and no margins." },
  { id: "screen:p11", part: "screen", name: "P11 blue", ...shards("uncommon", 3), color: "#5cb4ff",
    lore: "Oscilloscope blue, quick to fade and very sure of itself." },
  { id: "screen:darkroom", part: "screen", name: "Darkroom red", ...milestone("rare", "days", 14), color: "#ff5a47",
    lore: "A safelight glow. Fourteen study days, and nothing overexposed." },

  // Faces: the pixels on the glass. `components/companion/faces.ts` draws every set.
  { id: "face:classic", part: "face", name: "Classic", ...standard,
    lore: "The face he was drawn with, wink included." },
  { id: "face:dotmatrix", part: "face", name: "Dot matrix", ...standard,
    lore: "Every expression he has, printed one pin at a time. The tongue uses the red half of the ribbon." },
  { id: "face:brighteyed", part: "face", name: "Bright-eyed", ...crate("uncommon"),
    lore: "Tall eyes with a catch-light, as if the answer has just arrived." },
  { id: "face:deadpan", part: "face", name: "Deadpan", ...shards("uncommon", 2),
    lore: "Two level bars and a level mouth. He is delighted. You will have to take his word." },
  { id: "face:spectacles", part: "face", name: "Spectacles", ...milestone("rare", "quests", 5),
    lore: "Round frames, for someone who finished five quests and read every line of them." },
  { id: "face:oscilloscope", part: "face", name: "Oscilloscope", ...crate("rare"),
    lore: "One line across the glass. It moves when he has something to say." },

  // Relics are kept on the shelf and never worn.
  { id: "relic:bookplate", part: "relic", name: "Phosphor bookplate", ...crate("rare"), cell: 4,
    lore: "Ex libris, in green light. Paste it inside the cover of anything you mean to finish." },
  { id: "relic:paperweight", part: "relic", name: "Fern paperweight", ...crate("rare"), cell: 6,
    lore: "A fern under glass, heavy enough to hold a page open while you think. That is its whole job." },
  { id: "relic:bookmark", part: "relic", name: "Gold-leaf bookmark", ...crate("masterwork"), cell: 5,
    lore: "It keeps your place and asks nothing." },
];

const byId = new Map(COSMETICS.map(item => [item.id, item]));

export function cosmetic(id: string): Cosmetic | undefined {
  return byId.get(id);
}

export const TEMPERAMENTS: readonly { id: Temperament; name: string; summary: string }[] = [
  { id: "spirited", name: "Spirited", summary: "Cheers a right answer. Shakes his head at a wrong one, then offers a hint." },
  { id: "gentle", name: "Gentle", summary: "Nods at a right answer. A wrong one gets a hint and nothing else." },
  { id: "theatrical", name: "Theatrical", summary: "Hoists a trophy or breaks into a dance for a right answer. Reels at a wrong one, then offers a hint." },
];

/** Names version 1 saves kept for crate finds, mapped to the pieces they now are. */
export const LEGACY_COLLECTIBLES: Readonly<Record<string, string>> = {
  "Chalk matte": "paint:chalk", "Anodized copper": "paint:copper", "Green enamel": "paint:enamel",
  "Library buckram": "paint:buckram", "Hammered brass": "paint:brass", "Gilded cloth": "paint:gilded",
  "Phosphor bookplate": "relic:bookplate", "Gold-leaf bookmark": "relic:bookmark",
};

export const RARITY_NAMES: Readonly<Record<ItemRarity, string>> = {
  standard: "Standard issue", common: "Common", uncommon: "Uncommon", rare: "Rare", masterwork: "Masterwork",
};
export const CRATE_NAMES: Readonly<Record<CrateRarity, string>> = {
  common: "Study parcel", uncommon: "Field box", rare: "Phosphor crate", masterwork: "Gilded folio",
};

export const BOT_NAME_LIMIT = 16;
export const LOADOUT_NAME_LIMIT = 24;

/** Tidies a label the learner typed and drops control and invisible formatting characters. */
export function cleanLabel(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const label = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return [...label].slice(0, limit).join("").trim();
}

/** An empty name falls back to the one he came with. */
export function cleanBotName(value: unknown): string {
  return cleanLabel(value, BOT_NAME_LIMIT) || BOT_NAME;
}
