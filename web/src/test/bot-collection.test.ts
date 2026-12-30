import "fake-indexeddb/auto";
import { expect, test } from "bun:test";
import { IndexedDBStorageBackend } from "../lib/cloud-storage-backend";
import { STANDARD_KIT, STANDARD_LOOK, type BotLook } from "../keating/habits/bot-look";
import { DAY_MS, HOUR_MS } from "../keating/habits/calendar";
import { COLLECTION, collectionPiece, crateFinds, crateHoldings, howToEarn, originOf, progressToward } from "../keating/habits/collection";
import type { CrateRarity, HabitsCommand } from "../keating/habits/contracts";
import { admitPrivateStudy, applyHabitsCommand, createHabitsState, habitsSnapshot, migrateHabitsState, reconcileHabits, type HabitsState } from "../keating/habits/engine";
import { COSMETICS, LEGACY_COLLECTIBLES, cosmetic } from "../keating/habits/look-catalog";
import { HABIT_KIT, HABIT_QUESTS } from "../keating/habits/quest-catalog";
import { HabitsRepository } from "../keating/habits/store";

const firstDay = Date.parse("2026-11-02T09:00:00Z");
const scope = "test-learner";
const fresh = () => createHabitsState(firstDay, "lively", "seed", "UTC");
const run = (state: HabitsState, ...commands: HabitsCommand[]) => commands.map(command => applyHabitsCommand(state, command));
const studied = (state: HabitsState, days: number, from = 0) => {
  for (let day = from; day < from + days; day++) {
    reconcileHabits(state, firstDay + day * DAY_MS, "lively");
    admitPrivateStudy(state, { id: `day-${day}`, checkedAt: firstDay + day * DAY_MS, objective: "Loops", family: "loops", mastery: 1 });
  }
};
function openCrate(state: HabitsState, rarity: CrateRarity, gift: number) {
  state.crates.push({ id: "crate", rarity, gift, unlockAt: state.checkedAt, expiresAt: state.checkedAt + DAY_MS });
  const before = habitsSnapshot(state, scope);
  expect(applyHabitsCommand(state, { type: "claim", crateId: "crate" })).toBe(true);
  return crateFinds(before, habitsSnapshot(state, scope));
}

/** A version 1 save as the previous build wrote it, from a learner with a record worth keeping. */
function versionOne() {
  const { look: _look, cosmetics: _cosmetics, fresh: _fresh, loadouts: _loadouts, ...state } = fresh();
  return {
    ...state, version: 1, bestStreak: 7, workshopLP: 66, recessBest: 9100, lastResult: "Study recorded.",
    actual: { 20_000: "Loops", 20_001: "Fractions" }, inventory: { ...state.inventory, parts: 9, shards: 3, vouchers: 1 },
    quests: { receipt: { acceptedAt: 1, completedAt: 2 } }, blueprints: { protractor: 0 },
    keepsakes: [{ id: "chat-1", title: "Loops", sessionId: "chat-1", dueAt: firstDay + DAY_MS }],
    ownedKit: ["jetpack", "blaster", "star", "protractor"], equippedKit: { topper: "protractor", blaster: "blaster" },
    collectedTints: ["Chalk matte", "Anodized copper"], collectedFinishes: ["Hammered brass"], collectedRelics: ["Phosphor bookplate"],
  };
}

test("every piece says what it is and names a real way to earn it", () => {
  expect(new Set(COLLECTION.map(piece => piece.id)).size).toBe(COLLECTION.length);
  expect(new Set(COLLECTION.map(piece => piece.name)).size).toBe(COLLECTION.length);
  for (const piece of COLLECTION) {
    expect(piece.lore.length).toBeGreaterThan(15);
    expect(piece.rarity === "standard").toBe(piece.source.kind === "standard");
    if (piece.source.kind === "crate") expect(piece.rarity).toBe(piece.source.rarity);
    expect(howToEarn(piece.source)).toMatch(/\.$/);
    expect(originOf(piece.source)).toMatch(/\.$/);
  }
  for (const piece of HABIT_KIT) {
    const quests = HABIT_QUESTS.filter(quest => quest.kitId === piece.id);
    expect(quests.reduce((sum, quest) => sum + quest.blueprints, 0)).toBe(piece.blueprints);
    expect(piece.parts > 0).toBe(["bench", "quest", "expedition"].includes(piece.source.kind));
    if (piece.source.kind === "quest") expect(quests.map(quest => quest.id)).toEqual([piece.source.questId]);
    if (piece.source.kind === "expedition") expect(new Set(quests.map(quest => quest.expedition as string))).toEqual(new Set([piece.source.name]));
  }
  for (const item of COSMETICS) {
    expect(item.id.startsWith(`${item.part}:`)).toBe(true);
    if (item.part === "paint" || item.part === "trim" || item.part === "screen") expect(item.color).toMatch(/^#[0-9a-f]{6}$/);
  }
  for (const part of ["paint", "trim", "screen", "face"] as const) {
    expect(cosmetic(STANDARD_LOOK[part])).toMatchObject({ part, rarity: "standard" });
    // There is a real choice on the first day, before anything has been earned.
    expect(COSMETICS.filter(item => item.part === part && item.rarity === "standard").length).toBeGreaterThan(1);
  }
  for (const id of Object.values(LEGACY_COLLECTIBLES)) expect(cosmetic(id)?.source.kind).toBe("crate");
});

test("a version 1 save migrates in place, keeps its record and turns counted finds into pieces he can wear", async () => {
  const backend = new IndexedDBStorageBackend({ dbName: `habits-migration-${crypto.randomUUID()}`, version: 1, stores: [{ name: "settings" }] });
  let account = scope;
  const published: Array<{ look: BotLook; kit: Readonly<Record<string, string>> }> = [];
  const store = new HabitsRepository({
    backend: () => backend, scope: () => account, now: () => firstDay, seed: () => "unused", zone: () => "UTC", evidence: async () => [],
    publish: (look, kit) => { published.push({ look, kit }); },
  });
  const key = `keating:habits:v1:${scope}`;
  const receipt = { accepted: true, command: "{}" };
  await backend.set("settings", key, versionOne());
  await backend.set("settings", `${key}:receipt:grade%3Aone`, receipt);

  await store.peek();
  expect(published).toEqual([{ look: STANDARD_LOOK, kit: { ...STANDARD_KIT, topper: "protractor" } }]);
  expect(await backend.get("settings", key)).toMatchObject({ version: 1 });

  const snapshot = await store.read("calm");
  expect(snapshot).toMatchObject({
    bestStreak: 7, workshopLP: 66, recessBest: 9100, totalStudyDays: 2, look: STANDARD_LOOK, loadouts: [],
    inventory: { parts: 9, shards: 3, vouchers: 1 }, quests: { receipt: { completedAt: 2 } },
    keepsakes: [{ id: "chat-1", title: "Loops" }],
    // The bare pack and helper slots go back to standard issue. The chosen topper stays on.
    equippedKit: { ...STANDARD_KIT, topper: "protractor" },
  });
  const finds = ["paint:chalk", "paint:copper", "paint:brass", "relic:bookplate"];
  const earned = ["trim:verdigris", "trim:amber"];
  expect(snapshot.cosmetics.toSorted()).toEqual([...finds, ...earned].toSorted());
  expect(snapshot.ownedKit).toEqual(expect.arrayContaining(["star", "protractor", "lantern"]));
  expect(snapshot.fresh.toSorted()).toEqual([...finds, ...earned, "lantern"].toSorted());

  const saved = await backend.get<Record<string, unknown>>("settings", key);
  expect(saved).toMatchObject({ version: 2, seed: "seed" });
  expect(saved).not.toHaveProperty("collectedTints");
  expect(await backend.get<typeof receipt>("settings", `${key}:receipt:grade%3Aone`)).toEqual(receipt);
  // A second read finds nothing left to migrate or to grant.
  expect(await store.read("calm")).toEqual(snapshot);

  // The look belongs to the learner: another account on this device starts with its own bot.
  await store.dispatch("calm", { type: "style", part: "paint", id: "paint:copper" });
  expect(published.at(-1)?.look.paint).toBe("paint:copper");
  account = "account:someone-else";
  await store.peek();
  expect(published.at(-1)).toEqual({ look: STANDARD_LOOK, kit: STANDARD_KIT });
  expect(await backend.get("settings", "keating:habits:v1:account%3Asomeone-else")).toBeNull();
  expect((await store.read("calm")).look.paint).toBe("paint:cream");
  account = scope;
  expect((await store.read("calm")).look.paint).toBe("paint:copper");
});

test("dressing him up answers the learner and leaves the study news for the next visit", async () => {
  const backend = new IndexedDBStorageBackend({ dbName: `habits-news-${crypto.randomUUID()}`, version: 1, stores: [{ name: "settings" }] });
  const store = new HabitsRepository({ backend: () => backend, scope: () => scope, now: () => firstDay, seed: () => "seed", zone: () => "UTC", evidence: async () => [] });
  await store.read("lively");
  await store.dispatch("lively", { type: "acceptQuest", questId: HABIT_QUESTS.find(quest => !quest.expedition)!.id });
  const news = (await store.read("lively")).lastResult;
  expect(news).not.toBe("");
  const dressed = await store.dispatch("lively", { type: "style", part: "paint", id: "paint:duckegg" });
  expect(dressed).toMatchObject({ accepted: true, look: { paint: "paint:duckegg" } });
  expect(dressed.lastResult).toContain(cosmetic("paint:duckegg")!.name);
  expect(await store.read("lively")).toMatchObject({ look: { paint: "paint:duckegg" }, lastResult: news });
});

test("a save from a newer build is refused and left as it was", async () => {
  const backend = new IndexedDBStorageBackend({ dbName: `habits-newer-${crypto.randomUUID()}`, version: 1, stores: [{ name: "settings" }] });
  const store = new HabitsRepository({ backend: () => backend, scope: () => scope, now: () => firstDay, seed: () => "unused", evidence: async () => [] });
  const newer = { ...fresh(), version: 3 };
  await backend.set("settings", `keating:habits:v1:${scope}`, newer);
  await expect(store.read("calm")).rejects.toThrow("Saved Habits data is unavailable");
  await expect(store.peek()).rejects.toThrow("Saved Habits data is unavailable");
  expect(await backend.get<typeof newer>("settings", `keating:habits:v1:${scope}`)).toEqual(newer);
  for (const value of [null, "text", {}, { version: 2 }, { ...newer, version: 2, cosmetics: "all" }]) expect(migrateHabitsState(value)).toBeNull();
});

test("a damaged look falls back to standard issue without losing the collection", () => {
  const state = migrateHabitsState({
    ...fresh(), cosmetics: ["paint:copper", "paint:from-the-future"], fresh: ["paint:copper", "paint:gilded", 4],
    look: { name: " ​\n", paint: "paint:gilded", trim: "paint:copper", screen: 7, face: "face:spectacles", temperament: "furious" },
    equippedKit: { topper: "mortarboard", pack: "nothing", helper: 3 },
    loadouts: [
      { id: "loadout-1", name: "Field trip", look: { paint: "paint:copper", face: "face:deadpan" }, kit: { topper: "crown" } },
      { id: "loadout-2", name: "" }, null,
    ],
  });
  expect(state).toMatchObject({ look: STANDARD_LOOK, equippedKit: STANDARD_KIT, cosmetics: ["paint:copper", "paint:from-the-future"], fresh: ["paint:copper"] });
  expect(state?.loadouts).toEqual([{
    id: "loadout-1", name: "Field trip", look: { paint: "paint:copper", trim: "trim:green", screen: "screen:p1", face: "face:classic" }, kit: STANDARD_KIT,
  }]);
});

test("crates hold something new while there is something new to find, then shards", () => {
  const state = fresh();
  const parcels = crateHoldings("common");
  const found = parcels.map((_, index) => openCrate(state, "common", index % 2 ? 0.999 : 0).pieces.map(piece => piece.id));
  expect(found.flat().toSorted()).toEqual(parcels.map(piece => piece.id).toSorted());
  expect(state.fresh.toSorted()).toEqual(found.flat().toSorted());
  expect(openCrate(state, "common", 0.4)).toEqual({ pieces: [], shards: 1, shields: 0, vouchers: 0 });
  expect(state.lastResult).toBe("Inside the Study parcel: a blueprint shard.");

  // A Field box holds a piece seven times in ten.
  expect(openCrate(state, "uncommon", 0.699).pieces).toHaveLength(1);
  expect(openCrate(state, "uncommon", 0.7)).toMatchObject({ pieces: [], shards: 2 });

  const rare = openCrate(state, "rare", 0.1);
  expect(rare).toMatchObject({ shards: 0, shields: 1, vouchers: 0 });
  expect(rare.pieces).toHaveLength(1);
  expect(state.lastResult).toBe(`Inside the Phosphor crate: ${rare.pieces[0]!.name} and a Streak Rescue Shield.`);
  // Only one shield can be held, so the next draw is a voucher.
  expect(openCrate(state, "rare", 0.1)).toMatchObject({ shields: 0, vouchers: 1 });
  while (crateHoldings("rare").some(piece => !state.cosmetics.includes(piece.id) && !state.ownedKit.includes(piece.id))) openCrate(state, "rare", 0.9);
  expect(openCrate(state, "rare", 0.9)).toEqual({ pieces: [], shards: 3, shields: 0, vouchers: 0 });

  expect(openCrate(state, "masterwork", 0.5).pieces.map(piece => piece.id).toSorted()).toEqual(["paint:gilded", "relic:bookmark"]);
  expect(openCrate(state, "masterwork", 0.5)).toEqual({ pieces: [], shards: 5, shields: 0, vouchers: 0 });
});

test("a crate's contents are settled when it arrives, not when it is opened", () => {
  const open = (wait: number) => {
    const state = fresh();
    state.pity = { misses: 5, belowRare: 0, belowMasterwork: 0 };
    admitPrivateStudy(state, { id: "receipt", checkedAt: firstDay, objective: "Loops", family: "loops", mastery: 1 });
    reconcileHabits(state, firstDay + wait * HOUR_MS, "lively");
    expect(applyHabitsCommand(state, { type: "claim", crateId: "receipt" })).toBe(true);
    return { cosmetics: state.cosmetics, ownedKit: state.ownedKit, shards: state.inventory.shards };
  };
  expect(open(4)).toEqual(open(60));
});

test("milestones hand over their pieces once, and a lost streak does not take them back", () => {
  const state = fresh();
  studied(state, 2);
  expect(state.fresh).toEqual([]);
  studied(state, 1, 2);
  expect(state.fresh).toEqual(["trim:verdigris"]);
  expect(state.lastResult).toEndWith("New in the workshop: Verdigris.");
  studied(state, 4, 3);
  expect(state.ownedKit).toEqual(expect.arrayContaining(["lantern", "satchel"]));
  expect(run(state, { type: "seen", ids: state.fresh })).toEqual([true]);
  reconcileHabits(state, firstDay + 60 * DAY_MS, "lively");
  expect(habitsSnapshot(state, scope)).toMatchObject({ streak: 0, bestStreak: 7, fresh: [] });
  expect(state.ownedKit.filter(id => id === "lantern")).toHaveLength(1);

  // A long record that meets the catalogue for the first time gets one short line, not a roll call.
  const veteran = fresh();
  Object.assign(veteran, { workshopLP: 400, bestStreak: 30, lastResult: "" });
  reconcileHabits(veteran, firstDay, "lively");
  expect(veteran.fresh.length).toBeGreaterThan(5);
  expect(veteran.lastResult).toBe(`${veteran.fresh.length} new pieces are waiting in the workshop.`);
});

test("locked pieces show how far there is to go", () => {
  const state = fresh();
  studied(state, 2);
  state.inventory.shards = 9;
  const snapshot = habitsSnapshot(state, scope);
  expect(progressToward(collectionPiece("trim:verdigris")!.source, snapshot)).toEqual({ have: 2, need: 3 });
  expect(progressToward(collectionPiece("paint:rose")!.source, snapshot)).toEqual({ have: 3, need: 3 });
  expect(progressToward(collectionPiece("paint:gilded")!.source, snapshot)).toBeNull();
});

test("shards buy pieces outright, and Companion Off stops trades but never the dressing-up", () => {
  const state = fresh();
  state.inventory.shards = 4;
  expect(run(state, { type: "unlock", id: "face:deadpan" }, { type: "unlock", id: "face:deadpan" }, { type: "unlock", id: "nightcap" }))
    .toEqual([true, false, false]);
  expect(state.lastResult).toBe("Nightcap takes 3 blueprint shards.");
  expect(run(state, { type: "unlock", id: "paint:gilded" })).toEqual([false]);
  expect(state.inventory.shards).toBe(2);

  reconcileHabits(state, firstDay, "off");
  expect(run(state, { type: "unlock", id: "galoshes" }, { type: "craft", kitId: "pilot" })).toEqual([false, false]);
  expect(run(state, { type: "style", part: "face", id: "face:deadpan" }, { type: "rename", name: "Ada" }, { type: "equip", kitId: "jetpack" })).toEqual([true, true, true]);
  expect(state.look).toMatchObject({ name: "Ada", face: "face:deadpan" });
});

test("he wears only what the learner owns, and an emptied slot goes back to standard issue", () => {
  const state = fresh();
  expect(run(state, { type: "style", part: "paint", id: "paint:gilded" }, { type: "style", part: "trim", id: "paint:duckegg" }, { type: "equip", kitId: "crown" }))
    .toEqual([false, false, false]);
  expect(state).toMatchObject({ look: STANDARD_LOOK, equippedKit: STANDARD_KIT });
  state.ownedKit.push("crown", "calc");
  state.fresh.push("crown", "calc");
  expect(run(state, { type: "style", part: "paint", id: "paint:duckegg" }, { type: "equip", kitId: "crown" }, { type: "equip", kitId: "crown" }, { type: "equip", kitId: "calc" }))
    .toEqual([true, true, true, true]);
  expect(state).toMatchObject({ look: { paint: "paint:duckegg" }, equippedKit: { topper: "crown", pack: "calc" }, fresh: [] });
  expect(run(state, { type: "unequip", slot: "topper" }, { type: "unequip", slot: "pack" }, { type: "unequip", slot: "pack" })).toEqual([true, true, false]);
  expect(state.equippedKit).toEqual(STANDARD_KIT);
});

test("his name is tidied, capped and never empty", () => {
  const state = fresh();
  const renamed = (name: string) => { run(state, { type: "rename", name }); return state.look.name; };
  expect(renamed("  Ada \u0007 Lovelace​ ")).toBe("Ada Lovelace");
  expect(state.lastResult).toBe("He answers to Ada Lovelace now.");
  expect(renamed("Профессор Шестерёнкин")).toBe("Профессор Шестер");
  expect([...renamed("🤖".repeat(40))]).toHaveLength(16);
  expect(renamed("   ")).toBe("Keating");
});

test("loadouts keep an outfit, update by name and leave his name and manner alone", () => {
  const state = fresh();
  state.ownedKit.push("crown");
  run(state, { type: "style", part: "paint", id: "paint:duckegg" }, { type: "equip", kitId: "crown" }, { type: "saveLoadout", name: " Field  trip " });
  expect(state.loadouts).toEqual([{
    id: "loadout-1", name: "Field trip", look: { paint: "paint:duckegg", trim: "trim:green", screen: "screen:p1", face: "face:classic" }, kit: { ...STANDARD_KIT, topper: "crown" },
  }]);
  run(state, { type: "rename", name: "Ada" }, { type: "temperament", value: "gentle" }, { type: "style", part: "paint", id: "paint:cream" }, { type: "unequip", slot: "topper" });
  expect(run(state, { type: "applyLoadout", id: "loadout-1" }, { type: "applyLoadout", id: "missing" })).toEqual([true, false]);
  expect(state).toMatchObject({ look: { name: "Ada", temperament: "gentle", paint: "paint:duckegg" }, equippedKit: { topper: "crown" } });

  run(state, { type: "style", part: "screen", id: "screen:p3" }, { type: "saveLoadout", name: "field trip" });
  expect(state.loadouts).toHaveLength(1);
  expect(state.loadouts[0]).toMatchObject({ id: "loadout-1", name: "field trip", look: { screen: "screen:p3" } });
  for (let index = 2; index <= 6; index++) run(state, { type: "saveLoadout", name: `Outfit ${index}` });
  expect(run(state, { type: "saveLoadout", name: "One too many" }, { type: "saveLoadout", name: "  " })).toEqual([false, false]);
  expect(run(state, { type: "deleteLoadout", id: "loadout-2" }, { type: "saveLoadout", name: "One more" })).toEqual([true, true]);
  expect(new Set(state.loadouts.map(item => item.id)).size).toBe(6);
});

test("he takes what he earned to another device, once however often the file is read, and a way back leaves no trace", async () => {
  const device = (name: string, now: number) => {
    const backend = new IndexedDBStorageBackend({ dbName: `habits-${name}-${crypto.randomUUID()}`, version: 1, stores: [{ name: "settings" }] });
    return { backend, store: new HabitsRepository({ backend: () => backend, scope: () => scope, now: () => now, seed: () => name, zone: () => "UTC", evidence: async () => [] }) };
  };
  const key = `keating:habits:v1:${scope}`;
  const there = fresh();
  studied(there, 3);
  there.inventory = { ...there.inventory, parts: 9, shards: 3 };
  there.cosmetics.push("paint:copper");
  run(there, { type: "style", part: "paint", id: "paint:copper" }, { type: "rename", name: "Bolt" }, { type: "saveLoadout", name: "Sunday" });
  there.crates = [{ id: "answer-1", rarity: "common", gift: 0, unlockAt: there.checkedAt, expiresAt: there.checkedAt + 3 * DAY_MS }];
  const old = device("old", there.checkedAt);
  expect(await old.store.pack()).toBeNull();
  await old.backend.set("settings", key, there);
  const file = JSON.parse(JSON.stringify(await old.store.pack()));
  expect(file).not.toHaveProperty("seed");

  // A computer he was never on: all of it is there, and he looks the same.
  const empty = device("empty", there.checkedAt);
  await (await empty.store.unpack("lively", file))();
  expect(await empty.backend.keys("settings")).toEqual([]);
  await empty.store.unpack("lively", file);
  const arrived = await empty.store.read("lively");
  expect(arrived).toMatchObject({ streak: 3, totalStudyDays: 3, look: { name: "Bolt", paint: "paint:copper" }, inventory: there.inventory, crates: [{ id: "answer-1" }], loadouts: [{ name: "Sunday" }] });
  await empty.store.dispatch("lively", { type: "claim", crateId: "answer-1" });
  const opened = await empty.store.read("lively");
  await empty.store.unpack("lively", file);
  expect(await empty.store.read("lively")).toEqual(opened);

  // One with a record of its own: his name and looks here stay, the days join, and nothing is paid twice.
  const here = fresh();
  studied(here, 2, 3);
  here.inventory = { ...here.inventory, parts: 2, cogs: 40 };
  run(here, { type: "rename", name: "Nut" }, { type: "saveLoadout", name: "Work" }, { type: "saveLoadout", name: "sunday" });
  const own = device("own", here.checkedAt);
  await own.backend.set("settings", key, here);
  await own.store.unpack("lively", file);
  const joined = await own.store.read("lively");
  expect(joined).toMatchObject({ streak: 5, bestStreak: 5, totalStudyDays: 5, look: { name: "Nut", paint: "paint:cream" }, inventory: { parts: 9, shards: 3, cogs: 40 } });
  expect(joined.cosmetics).toContain("paint:copper");
  expect(joined.loadouts.map(({ id, name, look }) => [id, name, look.paint])).toEqual([["loadout-1", "Work", "paint:cream"], ["loadout-2", "sunday", "paint:cream"]]);

  await expect(own.store.unpack("lively", { version: 2 })).rejects.toThrow("unavailable");
  expect(await own.store.read("lively")).toEqual(joined);
});
