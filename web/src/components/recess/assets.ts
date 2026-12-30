import { currentBotLook, isStockLook } from "../../keating/habits/bot-look";
import { HABIT_KIT } from "../../keating/habits/quest-catalog";
import { botPicture, dressedInTime, flightPicture } from "../companion/sprites";
import { kitPicture } from "../habits/kit-picture";
import manifest from "./art-manifest.json";
import type { RecessBotArt } from "./types";

const files = import.meta.glob<string>("./art/*.webp", { query: "?url&no-inline", import: "default", eager: true });
const url = (name: string) => files[`./art/${name}`] ?? `/games/recess/cast-1/${name}`;
/** Where he waits for take-off. `loadRecessArt` puts him in the learner's colours. */
export let sittingBot = url(manifest.sit);

const imageCache = new Map<string, Promise<HTMLImageElement>>();
function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const image = new Image();
  const loading = new Promise<HTMLImageElement>((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("A Recess sprite did not load."));
    image.src = src;
  }).catch((error: unknown) => {
    if (imageCache.get(src) === loading) imageCache.delete(src);
    throw error;
  });
  imageCache.set(src, loading);
  if (imageCache.size > 32) {
    const earliest = imageCache.keys().next().value;
    if (earliest) imageCache.delete(earliest);
  }
  return loading;
}

type Cast = keyof typeof manifest.toys;
function findCast(value: string): Cast | undefined {
  if (Object.hasOwn(manifest.toys, value)) return value as Cast;
  if (["french", "japanese", "spanish"].includes(value)) return "languages";
  return undefined;
}

async function loadToy(key: string): Promise<RecessBotArt["toy"]> {
  const cast = findCast(key);
  if (!cast) return null;
  const { src, ...art } = manifest.toys[cast];
  const img = await loadImage(url(src)).catch(() => null);
  if (!img) return null;
  const poses: Record<string, HTMLImageElement> = {};
  for (const [role, path] of Object.entries(manifest.poses[cast])) {
    void loadImage(url(path)).then(image => { poses[role] = image; }, () => {});
  }
  return { ...art, img, cast, poses };
}

type Pilot = Pick<RecessBotArt, "sheet" | "margin">;
/**
 * Keating Bot as the learner has dressed him, made ready while they are still choosing how to fly. On a slow device he may
 * still be as he was drawn when this settles. He changes here once his clothes are ready, even if he is in the air by then.
 */
async function loadPilot(): Promise<Pilot> {
  const src = url(manifest.sheet), pilot: Partial<Pilot> = {};
  await dressedInTime(() => flightPicture(src), ({ image, margin }) => { pilot.sheet = image; pilot.margin = margin; });
  if (pilot.sheet) return pilot as Pilot;
  const plain = await loadImage(src);
  pilot.sheet ??= plain; // His clothes may have come while this loaded.
  return pilot as Pilot;
}

/** Puts the bot who waits for take-off in the learner's colours. */
function seat(): Promise<void> {
  const look = currentBotLook(), src = url(manifest.sit);
  if (isStockLook(look)) sittingBot = src;
  return dressedInTime(() => botPicture(src), image => { if (look === currentBotLook()) sittingBot = image.src; });
}

// Only the machines encountered this flight. Their ink drawings stand in while the paint arrives.
function loadRivalSheets(): RecessBotArt["rivalSheets"] {
  const sheets = {};
  for (const [id, path] of Object.entries(manifest.rivals)) {
    let started = false;
    let image: HTMLImageElement | undefined;
    Object.defineProperty(sheets, id, {
      enumerable: true,
      get() {
        if (!started) {
          started = true;
          void loadImage(url(path)).then(loaded => { image = loaded; }, () => {});
        }
        return image;
      },
    });
  }
  return sheets;
}

async function loadEquipment(ids: readonly string[]): Promise<RecessBotArt["equipment"]> {
  const selected = HABIT_KIT.filter(piece =>
    piece.rarity !== "standard" && piece.art && ids.includes(piece.id)
    && (piece.slot === "topper" || piece.slot === "pack" || piece.slot === "blaster"));
  const sprites = await Promise.all(selected.map(async ({ art, slot }) => {
    if (!art) return [];
    const image = await kitPicture(art.sheet).catch(() => null);
    return image ? [[slot, { image, cell: art.cell }] as const] : [];
  }));
  return Object.fromEntries(sprites.flat());
}

export async function loadRecessArt(cast: string, toy: boolean, kit: readonly string[]): Promise<RecessBotArt> {
  // The pilot is required. Take the skin available at launch so a late download cannot
  // switch the geometry of the Wall of Text in the middle of a flight.
  const parts = toy ? new Image() : undefined;
  if (parts) parts.src = "/games/recess/parts-1.webp";
  let selectedToy: RecessBotArt["toy"] = null;
  let flip: RecessBotArt["flip"] = null;
  if (toy) void loadToy(cast).then(value => { selectedToy = value; });
  void loadImage(url(manifest.fx.src)).then(img => { flip = { img, rows: manifest.fx.rows, cell: manifest.fx.cell }; }, () => {});
  const [pilot, equipment] = await Promise.all([loadPilot(), loadEquipment(kit), seat()]);
  const hatless = { ...equipment, topper: undefined }; // A sheet with a margin has his hat on already.
  return {
    get sheet() { return pilot.sheet; },
    get margin() { return pilot.margin; },
    get equipment() { return pilot.margin ? hatless : equipment; },
    parts, rivalSheets: toy ? loadRivalSheets() : undefined,
    get flip() { return flip; },
    get toy() { return selectedToy; },
    keycapBoots: kit.includes("keyboots"), rows: manifest.rows, hasJetpack: manifest.hasJetpack,
  };
}
