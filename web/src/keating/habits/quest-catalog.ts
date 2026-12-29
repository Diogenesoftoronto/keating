import type { ItemRarity, Provenance } from "./look-catalog";

export type RecessWeaponId = "pulse" | "gavel" | "scatter" | "beam" | "wave" | "burst" | "ricochet" | "boomerang";
export type RecessHelperId = "drone" | "scribe" | "sentinel" | "aegis";

export interface RecessLoadout {
  weapon: RecessWeaponId;
  weaponName: string;
  helper: RecessHelperId;
  helperName: string;
  perks: {
    /** Extra charge recovered from sparks and cells (Flask pack). */
    chargeGain: number;
    /** Extra graze radius in px (Hourglass pack). */
    grazeRadius: number;
    /** Score multiplier bonus on kills (Calculator pack). */
    scoreBonus: number;
    /** Focus speed multiplier (Keycap boots). */
    focusSpeed: number;
    /** Starting spark progress toward Power 2 / first helper (any equipped topper). */
    headStart: number;
  };
}

export type KitSlot = "topper" | "antenna" | "pack" | "blaster" | "helper" | "boots";

export interface HabitKitPiece {
  id: string;
  name: string;
  slot: KitSlot;
  subject: string;
  blueprints: number;
  parts: number;
  rarity: ItemRarity;
  source: Provenance;
  lore: string;
  art?: { sheet: "toppers" | "packs" | "blasters" | "hats" | "antenna" | "extras"; cell: number };
  /** Boots he wears at the desk, as the colour their uppers take. */
  color?: string;
  weapon?: RecessWeaponId;
  helper?: RecessHelperId;
  recessEffect?: string;
}

export interface HabitQuest {
  id: string;
  title: string;
  subject: string;
  prompt: string;
  why: string;
  minutes: number;
  kitId: string;
  blueprints: number;
  parts: number;
  expedition?: "Kitchen chemistry" | "A month of money";
  requires?: string;
}

const HEAD_START = "Head start toward Power 2 and your first helper.";
const STANDARD_FLIGHT = "Flies like the standard jetpack.";
const FOR_SHOW = "For show. It changes nothing in flight.";

export const HABIT_KIT: readonly HabitKitPiece[] = [
  { id: "jetpack", name: "Jetpack", slot: "pack", subject: "standard", blueprints: 0, parts: 0, art: { sheet: "packs", cell: 0 },
    rarity: "standard", source: { kind: "standard" },
    lore: "Twin tanks, factory fitted. They have never once been late.",
    recessEffect: "Balanced flight thrusters." },
  { id: "blaster", name: "Pulse blaster", slot: "blaster", subject: "standard", blueprints: 0, parts: 0, art: { sheet: "blasters", cell: 0 },
    rarity: "standard", source: { kind: "standard" },
    lore: "Standard issue, and dependable as a full stop.",
    weapon: "pulse", recessEffect: "Twin pulse bolts with homing wing shots at Power 3." },
  { id: "drone", name: "Spark drone", slot: "helper", subject: "standard", blueprints: 0, parts: 0, art: { sheet: "extras", cell: 0 },
    rarity: "standard", source: { kind: "standard" },
    lore: "A small round machine with large opinions. It copies everything he does.",
    helper: "drone", recessEffect: "Companion wingman at Power 2+ that mirrors your fire." },
  { id: "star", name: "First-quest star", slot: "topper", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "toppers", cell: 7 },
    rarity: "common", source: { kind: "milestone", metric: "quests", count: 1 },
    lore: "Pinned on after your first finished quest, and worn with some ceremony.",
    recessEffect: HEAD_START },
  { id: "gavel", name: "Gavel blaster", slot: "blaster", subject: "law", blueprints: 2, parts: 5, art: { sheet: "blasters", cell: 1 },
    rarity: "uncommon", source: { kind: "quest", questId: "library" },
    lore: "Order in the court. Each ruling arrives as a shockwave.",
    weapon: "gavel", recessEffect: "Heavy piercing shockwave bolts that punch through rows." },
  { id: "megaphone", name: "Megaphone scatter", slot: "blaster", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "blasters", cell: 2 },
    rarity: "common", source: { kind: "bench" },
    lore: "For the answer you want the back row to hear.",
    weapon: "scatter", recessEffect: "Wide 3-to-7-bolt acoustic fan; Shift tightens the cone." },
  { id: "magnifier", name: "Lens beam", slot: "blaster", subject: "workshop", blueprints: 0, parts: 5, art: { sheet: "blasters", cell: 3 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "A reading glass that learned what sunlight is for.",
    weapon: "beam", recessEffect: "High-speed piercing prism ray along your aim line." },
  { id: "tuningfork", name: "Harmonic fork", slot: "blaster", subject: "workshop", blueprints: 0, parts: 5, art: { sheet: "blasters", cell: 5 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "Struck once at concert pitch. The room is still ringing.",
    weapon: "wave", recessEffect: "Braided sine-wave bolts that sweep wide lanes." },
  { id: "pipette", name: "Pipette burst", slot: "blaster", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "blasters", cell: 6 },
    rarity: "common", source: { kind: "bench" },
    lore: "Measured drops, delivered far faster than the lab manual allows.",
    weapon: "burst", recessEffect: "Rapid-fire droplet stream with fast cadence." },
  { id: "bankbrush", name: "Bank-shot brush", slot: "blaster", subject: "workshop", blueprints: 0, parts: 5, art: { sheet: "blasters", cell: 4 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "A sable brush that believes every wall is part of the canvas.",
    weapon: "ricochet", recessEffect: "Ink skips off the side walls. Hold Shift for a narrower angle." },
  { id: "returnstamp", name: "Return stamp", slot: "blaster", subject: "workshop", blueprints: 0, parts: 5, art: { sheet: "blasters", cell: 7 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "RETURN TO SENDER, it says, and it means it.",
    weapon: "boomerang", recessEffect: "Stamps arc back to you. Move sideways to tag a new row on the return." },
  { id: "scribe", name: "Magnet scribe", slot: "helper", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "extras", cell: 1 },
    rarity: "common", source: { kind: "bench" },
    lore: "A notebook that collects loose things: sparks, cells, the odd stray idea.",
    helper: "scribe", recessEffect: "Companion at Power 2+ that pulls sparks and cells from 2× farther." },
  { id: "sentinel", name: "Sentinel pod", slot: "helper", subject: "workshop", blueprints: 0, parts: 6, art: { sheet: "extras", cell: 2 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "It watches the margins so you can watch the page.",
    helper: "sentinel", recessEffect: "Companion at Power 2+ that auto-locks foes with homing ticks." },
  { id: "aegis", name: "Aegis prism", slot: "helper", subject: "workshop", blueprints: 0, parts: 6, art: { sheet: "extras", cell: 3 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "A cut gem that always arrives at exactly the right moment.",
    helper: "aegis", recessEffect: "Orbiting shield companion at Power 2+ that parries enemy bullets." },
  { id: "protractor", name: "Protractor topper", slot: "topper", subject: "maths", blueprints: 2, parts: 5, art: { sheet: "toppers", cell: 0 },
    rarity: "uncommon", source: { kind: "quest", questId: "receipt" },
    lore: "One hundred and eighty degrees of certainty, worn at a slight angle.",
    recessEffect: HEAD_START },
  { id: "sprout", name: "Leaf-sprout topper", slot: "topper", subject: "biology", blueprints: 2, parts: 5, art: { sheet: "toppers", cell: 2 },
    rarity: "uncommon", source: { kind: "quest", questId: "leaves" },
    lore: "Two cotyledons. It has been classified, and it does not mind.",
    recessEffect: HEAD_START },
  { id: "tilde", name: "Tilde topper", slot: "topper", subject: "spanish", blueprints: 2, parts: 5, art: { sheet: "toppers", cell: 6 },
    rarity: "uncommon", source: { kind: "quest", questId: "room" },
    lore: "The small wave that puts the year into año.",
    recessEffect: HEAD_START },
  { id: "keyboots", name: "Keycap boots", slot: "boots", subject: "coding", blueprints: 2, parts: 5, color: "#c9ccd1",
    rarity: "uncommon", source: { kind: "quest", questId: "trace" },
    lore: "Shift on the left foot, Enter on the right. He steps through loops in them.",
    recessEffect: "15% faster movement while holding Shift to focus." },
  { id: "hourglass", name: "Hourglass pack", slot: "pack", subject: "history", blueprints: 2, parts: 6, art: { sheet: "packs", cell: 2 },
    rarity: "uncommon", source: { kind: "quest", questId: "datestone" },
    lore: "The past, carried between the shoulders, running at its usual speed.",
    recessEffect: "Wider close-call graze radius for faster bomb refills." },
  { id: "quill", name: "Quill topper", slot: "topper", subject: "literature", blueprints: 2, parts: 5, art: { sheet: "toppers", cell: 3 },
    rarity: "uncommon", source: { kind: "quest", questId: "simile" },
    lore: "A feather like a question mark, or a feather that is one.",
    recessEffect: HEAD_START },
  { id: "metronome", name: "Metronome topper", slot: "topper", subject: "music", blueprints: 2, parts: 5, art: { sheet: "toppers", cell: 1 },
    rarity: "uncommon", source: { kind: "quest", questId: "clap" },
    lore: "It keeps time for him, which leaves his hands free.",
    recessEffect: HEAD_START },
  { id: "flask", name: "Flask pack", slot: "pack", subject: "chemistry", blueprints: 8, parts: 12, art: { sheet: "packs", cell: 1 },
    rarity: "rare", source: { kind: "expedition", name: "Kitchen chemistry" },
    lore: "Five quests of kitchen chemistry, stoppered and strapped on.",
    recessEffect: "25% stronger charge refills from sparks and charge cells." },
  { id: "calc", name: "Calculator pack", slot: "pack", subject: "finance", blueprints: 8, parts: 12, art: { sheet: "packs", cell: 4 },
    rarity: "rare", source: { kind: "expedition", name: "A month of money" },
    lore: "It has balanced a month of money and would like to tell you about it.",
    recessEffect: "10% bonus points on cleared enemies." },

  // Built at the bench from parts.
  { id: "chart", name: "Trend-line topper", slot: "topper", subject: "workshop", blueprints: 0, parts: 5, art: { sheet: "toppers", cell: 5 },
    rarity: "uncommon", source: { kind: "bench" },
    lore: "Up and to the right. He drew the axes himself.",
    recessEffect: HEAD_START },
  { id: "bubble", name: "Speech-bubble topper", slot: "topper", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "toppers", cell: 4 },
    rarity: "common", source: { kind: "bench" },
    lore: "Left blank, so that you go first.",
    recessEffect: HEAD_START },
  { id: "beret", name: "Beret", slot: "topper", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "hats", cell: 3 },
    rarity: "common", source: { kind: "bench" },
    lore: "Worn at the angle of someone with opinions about commas.",
    recessEffect: HEAD_START },
  { id: "pilot", name: "Pilot light", slot: "antenna", subject: "workshop", blueprints: 0, parts: 3, art: { sheet: "antenna", cell: 0 },
    rarity: "common", source: { kind: "bench" },
    lore: "A small amber bulb. It means somebody is home.",
    recessEffect: FOR_SHOW },
  { id: "bedroll", name: "Bedroll pack", slot: "pack", subject: "workshop", blueprints: 0, parts: 4, art: { sheet: "packs", cell: 5 },
    rarity: "common", source: { kind: "bench" },
    lore: "For field trips, and for lessons that run past dark.",
    recessEffect: STANDARD_FLIGHT },
  { id: "wellingtons", name: "Red wellingtons", slot: "boots", subject: "workshop", blueprints: 0, parts: 3, color: "#c23b34",
    rarity: "common", source: { kind: "bench" },
    lore: "For wading into a subject up to the shins.",
    recessEffect: FOR_SHOW },

  // Granted by the learner's own record.
  { id: "lantern", name: "Study lantern", slot: "topper", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 7 },
    rarity: "rare", source: { kind: "milestone", metric: "streak", count: 7 },
    lore: "The lantern from the windowsill, lit seven days running and now his to carry.",
    recessEffect: HEAD_START },
  { id: "mortarboard", name: "Mortarboard", slot: "topper", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 0 },
    rarity: "rare", source: { kind: "milestone", metric: "expeditions", count: 1 },
    lore: "Awarded at the end of a whole expedition. The tassel goes on the left.",
    recessEffect: HEAD_START },
  { id: "pennant", name: "Pennant", slot: "antenna", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 2 },
    rarity: "uncommon", source: { kind: "milestone", metric: "quests", count: 3 },
    lore: "Run up the mast when three quests are done.",
    recessEffect: FOR_SHOW },
  { id: "weathercock", name: "Weathercock", slot: "antenna", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 5 },
    rarity: "rare", source: { kind: "milestone", metric: "days", count: 21 },
    lore: "Honest about the wind, which is more than the forecast manages.",
    recessEffect: FOR_SHOW },
  { id: "planet", name: "Small planet", slot: "antenna", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 7 },
    rarity: "rare", source: { kind: "milestone", metric: "points", count: 300 },
    lore: "Discovered by accident, while looking for something else.",
    recessEffect: FOR_SHOW },
  { id: "satchel", name: "Satchel pack", slot: "pack", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "packs", cell: 6 },
    rarity: "uncommon", source: { kind: "milestone", metric: "days", count: 7 },
    lore: "Buckled canvas with room for one more book. There is always one more book.",
    recessEffect: STANDARD_FLIGHT },
  { id: "daybook", name: "Daybook pack", slot: "pack", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "packs", cell: 3 },
    rarity: "uncommon", source: { kind: "milestone", metric: "points", count: 120 },
    lore: "A hundred and twenty points of bench work, ruled into columns and buckled shut.",
    recessEffect: STANDARD_FLIGHT },
  { id: "notepad", name: "Reporter’s notepad", slot: "pack", subject: "milestone", blueprints: 0, parts: 0, art: { sheet: "packs", cell: 7 },
    rarity: "rare", source: { kind: "milestone", metric: "quests", count: 10 },
    lore: "Ten quests of notes, most of them legible.",
    recessEffect: STANDARD_FLIGHT },

  // Found in crates.
  { id: "crown", name: "Paper crown", slot: "topper", subject: "crate", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 4 },
    rarity: "common", source: { kind: "crate", rarity: "common" },
    lore: "Folded from a page of rough working. The working was correct.",
    recessEffect: HEAD_START },
  { id: "paperboat", name: "Paper boat", slot: "antenna", subject: "crate", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 1 },
    rarity: "common", source: { kind: "crate", rarity: "common" },
    lore: "Folded from a margin. It has crossed several puddles and one syllabus.",
    recessEffect: FOR_SHOW },
  { id: "propeller", name: "Propeller cap", slot: "topper", subject: "crate", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 5 },
    rarity: "uncommon", source: { kind: "crate", rarity: "uncommon" },
    lore: "The propeller does not help him fly. He has been told.",
    recessEffect: HEAD_START },
  { id: "apple", name: "Teacher’s apple", slot: "antenna", subject: "crate", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 3 },
    rarity: "uncommon", source: { kind: "crate", rarity: "uncommon" },
    lore: "An apple for the teacher. He is not sure which of you that is.",
    recessEffect: FOR_SHOW },
  { id: "nightshift", name: "Night-shift boots", slot: "boots", subject: "crate", blueprints: 0, parts: 0, color: "#3b4048",
    rarity: "uncommon", source: { kind: "crate", rarity: "uncommon" },
    lore: "Soft-soled. They do not wake the library.",
    recessEffect: FOR_SHOW },
  { id: "deerstalker", name: "Deerstalker", slot: "topper", subject: "crate", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 2 },
    rarity: "rare", source: { kind: "crate", rarity: "rare" },
    lore: "For following an argument back to the scene of the crime.",
    recessEffect: HEAD_START },

  // Pieced together from blueprint shards.
  { id: "nightcap", name: "Nightcap", slot: "topper", subject: "trade", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 1 },
    rarity: "uncommon", source: { kind: "shards", cost: 3 },
    lore: "For study sessions that began with “just one more page”.",
    recessEffect: HEAD_START },
  { id: "inkwell", name: "Inkwell topper", slot: "topper", subject: "trade", blueprints: 0, parts: 0, art: { sheet: "hats", cell: 6 },
    rarity: "uncommon", source: { kind: "shards", cost: 4 },
    lore: "Pieced together from four blueprint shards. It has never spilled, so far.",
    recessEffect: HEAD_START },
  { id: "moon", name: "Crescent moon", slot: "antenna", subject: "trade", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 4 },
    rarity: "uncommon", source: { kind: "shards", cost: 3 },
    lore: "For lessons that began after dark and ended when they were finished.",
    recessEffect: FOR_SHOW },
  { id: "ampersand", name: "Ampersand", slot: "antenna", subject: "trade", blueprints: 0, parts: 0, art: { sheet: "antenna", cell: 6 },
    rarity: "rare", source: { kind: "shards", cost: 5 },
    lore: "And another thing.",
    recessEffect: FOR_SHOW },
  { id: "galoshes", name: "Yellow galoshes", slot: "boots", subject: "trade", blueprints: 0, parts: 0, color: "#e0b02c",
    rarity: "uncommon", source: { kind: "shards", cost: 2 },
    lore: "Worn over the argument to keep it dry.",
    recessEffect: FOR_SHOW },
];

const kitById = new Map(HABIT_KIT.map(piece => [piece.id, piece]));

export function kitPiece(id: string): HabitKitPiece | undefined {
  return kitById.get(id);
}

export const RECESS_WEAPONS = HABIT_KIT.filter((piece): piece is HabitKitPiece & { weapon: RecessWeaponId } => Boolean(piece.weapon));
export const RECESS_HELPERS = HABIT_KIT.filter((piece): piece is HabitKitPiece & { helper: RecessHelperId } => Boolean(piece.helper));

export function resolveRecessLoadout(equipped: Readonly<Record<string, string>> | readonly string[]): RecessLoadout {
  const ids = Array.isArray(equipped) ? equipped : Object.values(equipped);
  const blasterPiece = RECESS_WEAPONS.find(piece => ids.includes(piece.id)) ?? RECESS_WEAPONS[0]!;
  const helperPiece = RECESS_HELPERS.find(piece => ids.includes(piece.id)) ?? RECESS_HELPERS[0]!;
  const hasTopper = HABIT_KIT.some(piece => piece.slot === "topper" && ids.includes(piece.id));
  return {
    weapon: blasterPiece.weapon,
    weaponName: blasterPiece.name,
    helper: helperPiece.helper,
    helperName: helperPiece.name,
    perks: {
      chargeGain: ids.includes("flask") ? 1.25 : 1,
      grazeRadius: ids.includes("hourglass") ? 34 : 26,
      scoreBonus: ids.includes("calc") ? 1.1 : 1,
      focusSpeed: ids.includes("keyboots") ? 1.15 : 1,
      headStart: hasTopper ? 4 : 0,
    },
  };
}

export const HABIT_QUESTS: readonly HabitQuest[] = [
  { id: "receipt", subject: "maths", title: "Work out the tax on a receipt",
    prompt: "Use a receipt or a made-up total. Write the pre-tax amount and rate, calculate tax, then compare with the receipt or check your result another way. Explain one choice in your method.",
    why: "Apply percentages to a total and check the result.", minutes: 15, kitId: "protractor", blueprints: 2, parts: 5 },
  { id: "leaves", subject: "biology", title: "Five leaves, five different shapes",
    prompt: "Choose five leaves from plants or a field guide. Label each as lobed, toothed, smooth-edged, compound, or needle. Describe the features you observed and one tricky classification.",
    why: "Classify leaves by their observable features.", minutes: 30, kitId: "sprout", blueprints: 2, parts: 5 },
  { id: "room", subject: "spanish", title: "Describe your room in Spanish",
    prompt: "Write five sentences about things in a room. Use ser at least twice and estar at least twice. Explain why you chose the verb in two sentences.",
    why: "Choose between ser and estar in a concrete setting.", minutes: 10, kitId: "tilde", blueprints: 2, parts: 5 },
  { id: "trace", subject: "coding", title: "Trace a loop before you run it",
    prompt: "Write every value taken by i in range(1, 5), then compare with the program output. Explain what happens at the upper bound and predict what changes for range(0, 5, 2).",
    why: "Predict loop behavior and spot off-by-one errors.", minutes: 15, kitId: "keyboots", blueprints: 2, parts: 5 },
  { id: "datestone", subject: "history", title: "Read a date as a primary source",
    prompt: "Find an old date in a book, on a stamp, or in a museum catalogue. Describe the object, the date and what it actually establishes. Add one context fact and explain where you checked it.",
    why: "Separate historical evidence from interpretation.", minutes: 25, kitId: "hourglass", blueprints: 2, parts: 6 },
  { id: "simile", subject: "literature", title: "Catch a simile and a metaphor",
    prompt: "Find or write a short simile and metaphor. Label each one and explain what is compared. Change one into the other and explain what the wording changes.",
    why: "Recognize figurative language and explain its effect.", minutes: 15, kitId: "quill", blueprints: 2, parts: 5 },
  { id: "clap", subject: "music", title: "Clap a tune, then write its rhythm",
    prompt: "Choose a short tune and clap its first line. Write the beat counts or note values, mark the bar lines, and explain how you checked one difficult bar.",
    why: "Connect the rhythm you hear to written note values.", minutes: 10, kitId: "metronome", blueprints: 2, parts: 5 },
  { id: "library", subject: "law", title: "Read how a newspaper reports a trial",
    prompt: "Use a news report or an example from a lesson. Identify three words that signal an allegation and one phrase that reports a verdict. Explain why the distinction matters.",
    why: "Read the difference between a claim and a court finding.", minutes: 25, kitId: "gavel", blueprints: 2, parts: 5 },
  { id: "x-changes", subject: "chemistry", title: "Five changes while a meal is made",
    prompt: "List five changes you observe while someone cooks, or use an example from your lesson. Classify each as physical or chemical and explain one ambiguous case.",
    why: "Use the formation of a new substance as evidence.", minutes: 20, kitId: "flask", blueprints: 2, parts: 3, expedition: "Kitchen chemistry" },
  { id: "x-gas", subject: "chemistry", title: "Explain a gas-producing reaction",
    prompt: "Use a demonstration or a lesson description of vinegar and baking soda. Make a prediction about gas production, describe the evidence, then explain how it compares with your prediction.",
    why: "Use an observation to test a prediction about a reaction.", minutes: 20, kitId: "flask", blueprints: 2, parts: 3, expedition: "Kitchen chemistry", requires: "x-changes" },
  { id: "x-rust", subject: "chemistry", title: "Rust race",
    prompt: "Compare observations of steel in dry, tap-water and salt-water conditions from a published example or lesson. Explain which comparison matters and what you would control in a fair test.",
    why: "Isolate one variable in an oxidation experiment.", minutes: 15, kitId: "flask", blueprints: 2, parts: 3, expedition: "Kitchen chemistry", requires: "x-gas" },
  { id: "x-bonds", subject: "chemistry", title: "Add up the bonds",
    prompt: "Use a bond-energy table from your lesson. Show which bonds break and form when methane burns. Compute the net energy and explain the sign.",
    why: "Connect energy estimates to the bonds broken and formed.", minutes: 20, kitId: "flask", blueprints: 1, parts: 2, expedition: "Kitchen chemistry", requires: "x-rust" },
  { id: "x-page", subject: "chemistry", title: "Your lab page",
    prompt: "Write a short report tying together the physical changes, gas production, rust, and bond energies. Give one prediction, one observation, and one way you revised your explanation.",
    why: "Synthesize evidence across the expedition.", minutes: 40, kitId: "flask", blueprints: 1, parts: 3, expedition: "Kitchen chemistry", requires: "x-bonds" },
  { id: "b-1", subject: "finance", title: "Make a one-week spending record",
    prompt: "Build a week of fictional spending entries. Give several realistic amounts and check the total. Explain one choice in how you recorded them.",
    why: "Turn small purchases into a usable budget record.", minutes: 10, kitId: "calc", blueprints: 2, parts: 3, expedition: "A month of money" },
  { id: "b-2", subject: "finance", title: "Sort your spending into four piles",
    prompt: "Organize the entries from your fictional budget into needs, wants, savings, and uncertain. Show each subtotal and explain one borderline choice.",
    why: "Explain how categorization changes a budget decision.", minutes: 15, kitId: "calc", blueprints: 2, parts: 3, expedition: "A month of money", requires: "b-1" },
  { id: "b-3", subject: "finance", title: "Compare two prices",
    prompt: "Choose two hypothetical prices for the same item, normalize for the quantity, and work out the difference as a percentage. Explain which amount is your denominator.",
    why: "Use a common baseline when comparing prices.", minutes: 15, kitId: "calc", blueprints: 1, parts: 2, expedition: "A month of money", requires: "b-2" },
  { id: "b-4", subject: "finance", title: "What if you saved it instead?",
    prompt: "Use a figure from your fictional budget. Calculate what it would be worth after a year at a hypothetical 5% annual rate compounded monthly. Show the formula and check its assumptions.",
    why: "Distinguish annual and monthly rates in a compound-interest calculation.", minutes: 20, kitId: "calc", blueprints: 2, parts: 3, expedition: "A month of money", requires: "b-3" },
  { id: "b-5", subject: "finance", title: "Your money page",
    prompt: "Write a short analysis of the fictional budget, the comparison, and the savings calculation. Explain one choice you would change and what the figures tell you about it.",
    why: "Use calculations to defend a budget decision.", minutes: 30, kitId: "calc", blueprints: 1, parts: 3, expedition: "A month of money", requires: "b-4" },
];
