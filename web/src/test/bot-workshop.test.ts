import { expect, test } from "bun:test";
import { describeOutfit, isWearing, shelfOf, tryOn, wear, wears, wornFrom } from "../components/habits/outfit";
import { kitCue, openedCrate } from "../components/habits/kit-cues";
import { STANDARD_BOT_LOOK, STANDARD_KIT, type CurrentBotLook } from "../keating/habits/bot-look";
import { DAY_MS, HOUR_MS } from "../keating/habits/calendar";
import { COLLECTION, collectionPiece } from "../keating/habits/collection";
import type { CrateRarity, HabitsCommand } from "../keating/habits/contracts";
import { applyHabitsCommand, createHabitsState, habitsSnapshot, type HabitsState } from "../keating/habits/engine";

const firstDay = Date.parse("2026-11-02T09:00:00Z");
const fresh = () => createHabitsState(firstDay, "lively", "seed", "UTC");
const piece = (id: string) => collectionPiece(id)!;
const lookOf = (state: HabitsState): CurrentBotLook => ({ ...state.look, kit: state.equippedKit });

test("trying a piece on shows what wearing it would, and leaves the saved look alone", () => {
  for (const item of COLLECTION) {
    const state = fresh(), before = lookOf(structuredClone(state)), preview = tryOn(before, item), command = wear(item);
    expect(before).toEqual(lookOf(state));
    if (!command) {
      // Relics sit on the shelf. There is nothing to put on.
      expect(shelfOf(item)).toBe("relic");
      expect(preview).toEqual(before);
      expect(wornFrom(preview, "relic")).toBeUndefined();
      continue;
    }
    expect(wears(preview, item)).toBe(true);
    if ("part" in item) state.cosmetics.push(item.id); else state.ownedKit.push(item.id);
    expect(applyHabitsCommand(state, command)).toBe(true);
    expect(lookOf(state)).toEqual(preview);
  }
});

test("an outfit counts as worn only when every colour and every slot matches", () => {
  const look: CurrentBotLook = { ...STANDARD_BOT_LOOK, name: "Ada", temperament: "gentle", paint: "paint:duckegg", kit: { ...STANDARD_KIT, topper: "crown" } };
  const { paint, trim, screen, face } = look, saved = { look: { paint, trim, screen, face }, kit: { ...look.kit } };
  expect(isWearing(look, saved)).toBe(true);
  expect(isWearing({ ...look, face: "face:deadpan" }, saved)).toBe(false);
  expect(isWearing({ ...look, kit: { ...look.kit, antenna: "pennant" } }, saved)).toBe(false);
  expect(isWearing({ ...look, kit: STANDARD_KIT }, saved)).toBe(false);
});

test("his outfit reads as a sentence, and kit that shows only in flight is left out", () => {
  expect(describeOutfit(STANDARD_BOT_LOOK)).toBe("Keating, painted Bakelite cream with Phosphor green trim");
  const dressed = { ...STANDARD_BOT_LOOK, name: "Ada", paint: "paint:ink", kit: { ...STANDARD_KIT, topper: "crown", antenna: "pennant", boots: "wellingtons" } };
  expect(describeOutfit(dressed)).toBe(`Ada, painted ${piece("paint:ink").name} with Phosphor green trim and wearing: Paper crown, Pennant, Red wellingtons`);
  // A piece from a newer build has no name here yet.
  expect(describeOutfit({ ...STANDARD_BOT_LOOK, paint: "paint:unheard-of", kit: { ...STANDARD_KIT, topper: "unheard-of" } })).toBe("Keating, painted standard issue with Phosphor green trim");
});

/** The cue for the last of these commands. */
function cueAfter(state: HabitsState, ...commands: HabitsCommand[]): string | null {
  let cue: string | null = null;
  for (const command of commands) {
    const before = habitsSnapshot(state, "test");
    expect(applyHabitsCommand(state, command)).toBe(true);
    cue = kitCue(command, before, habitsSnapshot(state, "test"));
  }
  return cue;
}

test("each change to his kit announces itself once, by what the learner did", () => {
  const state = fresh();
  state.ownedKit.push("crown");
  state.cosmetics.push("face:deadpan");
  expect(cueAfter(state, { type: "equip", kitId: "crown" })).toBe("kit.equip");
  expect(cueAfter(state, { type: "style", part: "face", id: "face:deadpan" })).toBe("kit.equip");
  for (const [part, id] of [["paint", "paint:duckegg"], ["trim", "trim:red"], ["screen", "screen:p3"]] as const) expect(cueAfter(state, { type: "style", part, id })).toBe("kit.paint");
  expect(cueAfter(state, { type: "saveLoadout", name: "Field trip" })).toBeNull();
  expect(cueAfter(state, { type: "unequip", slot: "topper" })).toBe("kit.unequip");
  expect(cueAfter(state, { type: "applyLoadout", id: state.loadouts[0]!.id })).toBe("kit.equip");
  expect(cueAfter(state, { type: "rename", name: "Ada" }, { type: "temperament", value: "gentle" })).toBeNull();

  state.inventory.shards = 99;
  const traded = COLLECTION.find(item => item.source.kind === "shards")!;
  expect(cueAfter(state, { type: "unlock", id: traded.id })).toBe("kit.unlock");
});

test("an opened crate speaks for what was in it, however the learner opened it", () => {
  for (const rarity of ["common", "uncommon", "rare", "masterwork"] satisfies CrateRarity[]) {
    const state = fresh();
    state.crates.push({ id: "crate", rarity, gift: 7, unlockAt: state.checkedAt, expiresAt: state.checkedAt + DAY_MS });
    expect(cueAfter(state, { type: "claim", crateId: "crate" })).toBe(`kit.crate.open.${rarity}`);
  }
  // A problem solved to skip the wait opens the crate it names. Any other answer opens nothing.
  const waiting = fresh();
  waiting.crates.push({ id: "early", rarity: "rare", gift: 7, unlockAt: waiting.checkedAt + HOUR_MS, expiresAt: waiting.checkedAt + DAY_MS });
  const answer = { type: "grade", scope: "test", id: "answer-1", objective: "Loops", kind: "repair", rubric: [2, 2, 2] } satisfies HabitsCommand;
  expect(openedCrate(answer, waiting)).toBeUndefined();
  expect(cueAfter(waiting, { ...answer, target: { kind: "crate", id: "early" } })).toBe("kit.crate.open.rare");
  // The answer is a day's study as well, and brings the next crate.
  expect(waiting.crates.map(crate => crate.id === "early")).toEqual([false]);
});
