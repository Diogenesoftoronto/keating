import { currentBotLook, isStockLook } from "../../keating/habits/bot-look";
import { HABIT_KIT } from "../../keating/habits/quest-catalog";
import { botPicture, flightPicture } from "../companion/sprites";
import { kitPicture } from "../habits/kit-picture";
import manifest from "./art-manifest.json";
import type { RecessBotArt } from "./types";

const files = import.meta.glob<string>("./art/*.webp", { query: "?url&no-inline", import: "default", eager: true });
const url = (name: string) => files[`./art/${name}`];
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
  const poses = await Promise.all(Object.entries(manifest.poses[cast]).map(async ([role, path]) => {
    const pose = await loadImage(url(path)).catch(() => null);
    return pose ? [[role, pose] as const] : [];
  }));
  return { ...art, img, cast, poses: Object.fromEntries(poses.flat()) };
}

const DRESSING_TIME = 3000;
/**
 * Keating Bot as the learner has dressed him, made ready while they are still choosing how to fly. Null for a bot in
 * standard issue. A slow device that needs longer flies him this once as he was drawn, and has him dressed by the next flight.
 */
async function dressed<Picture>(dress: () => Promise<Picture>): Promise<Picture | null> {
  if (isStockLook(currentBotLook())) return null;
  let timer = 0;
  const late = new Promise<null>(resolve => { timer = window.setTimeout(resolve, DRESSING_TIME, null); });
  const picture = await Promise.race([dress().catch(() => null), late]);
  window.clearTimeout(timer);
  return picture;
}

async function loadPilot(): Promise<Pick<RecessBotArt, "sheet" | "margin">> {
  const src = url(manifest.sheet), pilot = await dressed(() => flightPicture(src));
  return pilot ? { sheet: pilot.image, margin: pilot.margin } : { sheet: await loadImage(src) };
}

async function loadRivalSheets(): Promise<RecessBotArt["rivalSheets"]> {
  const entries = await Promise.all(Object.entries(manifest.rivals).map(async ([id, path]) => {
    const src = url(path);
    const image = src && await loadImage(src).catch(() => null);
    return image ? [[id, image] as const] : [];
  }));
  return Object.fromEntries(entries.flat());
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
  const [pilot, flip, selectedToy, equipment, rivalSheets] = await Promise.all([
    loadPilot(),
    loadImage(url(manifest.fx.src)).then(img => ({ img, rows: manifest.fx.rows, cell: manifest.fx.cell })).catch(() => null),
    toy ? loadToy(cast) : Promise.resolve(null),
    loadEquipment(kit),
    toy ? loadRivalSheets() : undefined,
    dressed(() => botPicture(url(manifest.sit))).then(image => { sittingBot = image?.src ?? url(manifest.sit); }),
  ]);
  // A sheet with a margin has his hat on already.
  if (pilot.margin) delete equipment.topper;
  return { ...pilot, flip, toy: selectedToy, equipment, rivalSheets, keycapBoots: kit.includes("keyboots"), rows: manifest.rows, hasJetpack: manifest.hasJetpack };
}
