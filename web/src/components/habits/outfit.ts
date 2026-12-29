import { LOOK_PARTS, type CurrentBotLook, type LookPart } from "../../keating/habits/bot-look";
import type { CollectionPiece } from "../../keating/habits/collection";
import type { HabitLoadout, HabitLookCommand } from "../../keating/habits/contracts";
import { cosmetic } from "../../keating/habits/look-catalog";
import { kitPiece, type KitSlot } from "../../keating/habits/quest-catalog";

/** Where a piece is kept in the workshop: by the part of him it changes. Relics only sit there. */
export type Shelf = LookPart | KitSlot | "relic";
export const shelfOf = (piece: CollectionPiece): Shelf => ("part" in piece ? piece.part : piece.slot);

/** The id of what he has on from a shelf, if anything. */
export function wornFrom(look: CurrentBotLook, shelf: Shelf): string | undefined {
  if (shelf === "relic") return undefined;
  return LOOK_PARTS.includes(shelf as LookPart) ? look[shelf as LookPart] : look.kit[shelf];
}
export const wears = (look: CurrentBotLook, piece: CollectionPiece) => wornFrom(look, shelfOf(piece)) === piece.id;

/** The change that puts a piece on him, or null for a relic. */
export function wear(piece: CollectionPiece): HabitLookCommand | null {
  if (!("part" in piece)) return { type: "equip", kitId: piece.id };
  return piece.part === "relic" ? null : { type: "style", part: piece.part, id: piece.id };
}

/** How he would look in a piece the learner may not own yet. */
export function tryOn(look: CurrentBotLook, piece: CollectionPiece): CurrentBotLook {
  if (!("part" in piece)) return { ...look, kit: { ...look.kit, [piece.slot]: piece.id } };
  return piece.part === "relic" ? look : { ...look, [piece.part]: piece.id };
}

export function isWearing(look: CurrentBotLook, { look: colours, kit }: Pick<HabitLoadout, "look" | "kit">): boolean {
  return LOOK_PARTS.every(part => look[part] === colours[part]) && [...Object.keys(kit), ...Object.keys(look.kit)].every(slot => kit[slot] === look.kit[slot]);
}

/** His outfit in words, for anyone who cannot see it. */
export function describeOutfit(look: CurrentBotLook): string {
  const named = (id: string) => cosmetic(id)?.name ?? "standard issue";
  const worn = [look.kit.topper, look.kit.antenna, look.kit.boots].flatMap(id => kitPiece(id ?? "")?.name ?? []);
  const colours = `${look.name}, painted ${named(look.paint)} with ${named(look.trim)} trim`;
  return worn.length ? `${colours} and wearing: ${worn.join(", ")}` : colours;
}
