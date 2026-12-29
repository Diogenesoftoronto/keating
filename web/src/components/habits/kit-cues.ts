import { COLLECTION, ownsPiece } from "../../keating/habits/collection";
import type { HabitCrate, HabitsCommand, HabitsSnapshot } from "../../keating/habits/contracts";

type Holdings = Pick<HabitsSnapshot, "crates" | "cosmetics" | "ownedKit">;

/** The crate an accepted command opens, whether the learner waited for it or solved a problem to skip the wait. */
export function openedCrate(command: HabitsCommand, before: Pick<HabitsSnapshot, "crates">): HabitCrate | undefined {
  const id = command.type === "claim" ? command.crateId : command.type === "grade" && command.target?.kind === "crate" ? command.target.id : undefined;
  return before.crates.find(crate => crate.id === id);
}

/** The one cue an accepted change to his kit is worth, or null. An opened crate speaks for whatever was inside it. */
export function kitCue(command: HabitsCommand, before: Holdings, after: Holdings): string | null {
  const crate = openedCrate(command, before);
  if (crate) return `kit.crate.open.${crate.rarity}`;
  if (COLLECTION.some(piece => ownsPiece(after, piece) && !ownsPiece(before, piece))) return "kit.unlock";
  switch (command.type) {
    case "equip": case "applyLoadout": return "kit.equip";
    case "unequip": return "kit.unequip";
    case "style": return command.part === "face" ? "kit.equip" : "kit.paint";
    default: return null;
  }
}
