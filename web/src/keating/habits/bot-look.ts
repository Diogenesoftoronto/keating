import { PROVIDER_CREDENTIALS_CHANGED_EVENT } from "../model-prefs";

/**
 * How the learner's bot looks right now: the one thing a surface needs in order to show him.
 *
 * `currentBotLook()` answers at once, so it is safe while rendering, and `subscribeBotLook()` says when the
 * answer has changed. The habits store is the only writer. It publishes each saved look here, and a mirror in
 * localStorage lets the next page draw the right bot on its first frame. The public pages draw him too, so
 * this module stays small: it knows the shape of a look and leaves the catalogue to `look-catalog.ts`.
 */
export type LookPart = "paint" | "trim" | "screen" | "face";
export type Temperament = "spirited" | "gentle" | "theatrical";

export interface BotLook {
  /** What the learner calls him. Never empty. */
  name: string;
  /** Catalogue ids, such as "paint:copper". `look-catalog.ts` holds what each one means. */
  paint: string;
  trim: string;
  screen: string;
  face: string;
  temperament: Temperament;
}

export interface CurrentBotLook extends BotLook {
  /** Fitted kit by slot (topper, antenna, pack, blaster, helper, boots). Ids are `HABIT_KIT` ids. */
  kit: Readonly<Record<string, string>>;
}

export const BOT_NAME = "Keating";
export const LOOK_PARTS = ["paint", "trim", "screen", "face"] as const satisfies readonly LookPart[];
export const STANDARD_LOOK: BotLook = Object.freeze({
  name: BOT_NAME, paint: "paint:cream", trim: "trim:green", screen: "screen:p1", face: "face:classic", temperament: "spirited",
});
/** Slots that are never bare: taking a piece off puts the standard one back. */
export const STANDARD_KIT: Readonly<Record<string, string>> = Object.freeze({ pack: "jetpack", blaster: "blaster", helper: "drone" });
export const STANDARD_BOT_LOOK: CurrentBotLook = Object.freeze({ ...STANDARD_LOOK, kit: STANDARD_KIT });

const MIRROR = "keating.bot-look.v1";
const listeners = new Set<() => void>();
let held: CurrentBotLook | undefined;
let checked = false;

/** Keeps the shape honest. An id the catalogue has since dropped simply draws as standard issue. */
function shaped(value: unknown): CurrentBotLook {
  const input = value && typeof value === "object" ? value as Partial<Record<keyof CurrentBotLook, unknown>> : {};
  const text = (key: keyof BotLook) => typeof input[key] === "string" && input[key] ? input[key] : STANDARD_LOOK[key];
  const kit = Object.entries(input.kit ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return Object.freeze({
    name: text("name"), paint: text("paint"), trim: text("trim"), screen: text("screen"), face: text("face"),
    temperament: input.temperament === "gentle" || input.temperament === "theatrical" ? input.temperament : "spirited",
    kit: Object.freeze({ ...STANDARD_KIT, ...Object.fromEntries(kit) }),
  });
}

function mirrored(): CurrentBotLook | null {
  try {
    const saved = localStorage.getItem(MIRROR);
    return saved ? shaped(JSON.parse(saved)) : null;
  } catch {
    return null; // A server render, blocked storage, or a mirror nobody can read.
  }
}

/** The same object until the look changes, so it can back `useSyncExternalStore`. */
export function currentBotLook(): CurrentBotLook {
  return held ??= mirrored() ?? STANDARD_BOT_LOOK;
}

/** For the habits store alone: records the look it has just saved or read. */
export function publishBotLook(look: BotLook, kit: Readonly<Record<string, string>>): void {
  const next = shaped({ ...look, kit });
  const text = JSON.stringify(next);
  const changed = text !== JSON.stringify(currentBotLook());
  try {
    // A bot still in standard issue leaves no mirror, so pages have nothing to check.
    if (text === JSON.stringify(STANDARD_BOT_LOOK)) localStorage.removeItem(MIRROR);
    else if (localStorage.getItem(MIRROR) !== text) localStorage.setItem(MIRROR, text);
  } catch { /* The look still holds for this visit. */ }
  if (!changed) return;
  held = next;
  for (const listener of [...listeners]) listener();
}

/** Asks the habits store who is signed in and what their bot wears. It publishes any difference. */
function check() {
  void import("./store").then(store => store.peekBotLook()).catch(() => { /* Storage is not ready yet. The next habits read publishes the look. */ });
}

/** Another tab changed the look. */
function restored(event: StorageEvent) {
  if (event.key && event.key !== MIRROR) return;
  held = undefined;
  for (const listener of [...listeners]) listener();
}

/** Calls back when the look changes here, in another tab, or because the learner signed in or out. */
export function subscribeBotLook(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = () => callback();
  if (!listeners.size) {
    window.addEventListener("storage", restored);
    window.addEventListener(PROVIDER_CREDENTIALS_CHANGED_EVENT, check);
  }
  listeners.add(listener);
  if (!checked) {
    checked = true;
    // The mirror may belong to a learner who has since signed out.
    if (mirrored()) check();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("storage", restored);
    window.removeEventListener(PROVIDER_CREDENTIALS_CHANGED_EVENT, check);
  };
}

/** True when his colours are the ones he was drawn in, whatever he has on. */
export function isStockPaint(look: Pick<CurrentBotLook, "paint" | "trim" | "screen">): boolean {
  return (["paint", "trim", "screen"] as const).every(part => look[part] === STANDARD_LOOK[part]);
}

/** True when the desk sprites can be shown exactly as drawn. Packs, blasters and helpers appear only in flight. */
export function isStockLook(look: Pick<CurrentBotLook, LookPart | "kit">): boolean {
  return LOOK_PARTS.every(part => look[part] === STANDARD_LOOK[part]) && !look.kit.topper && !look.kit.antenna && !look.kit.boots;
}
