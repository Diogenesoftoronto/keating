import { expect, test } from "bun:test";
import { Color, type Mesh, type MeshStandardMaterial, type Object3D, Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { dressModel } from "../components/companion/bot-model";
import { parseColor } from "../components/companion/bot-paint";
import { redrawFace } from "../components/companion/faces";
import { BOT_SCREEN, drawBotFace, drawnFace, screenPose } from "../components/live/bot-face";
import { STANDARD_BOT_LOOK, STANDARD_KIT, type CurrentBotLook } from "../keating/habits/bot-look";
import { cosmetic } from "../keating/habits/look-catalog";
import { kitPiece } from "../keating/habits/quest-catalog";
import { liveFace } from "../keating/live-character";

const wearing = (look: Partial<CurrentBotLook>): CurrentBotLook => ({ ...STANDARD_BOT_LOOK, ...look, kit: { ...STANDARD_KIT, ...look.kit } });

async function model(): Promise<Object3D> {
  const glb = await Bun.file(new URL("../../public/models/keating-bot/keating-bot.glb", import.meta.url)).arrayBuffer();
  const loader = new GLTFLoader().register(() => ({ name: "testBadge", loadTexture: async () => new Texture() }));
  return (await loader.parseAsync(glb, "")).scene;
}
/** Every colour on a mesh, as 0–255 channels. */
function coloursOf(scene: Object3D, name: string): number[][] {
  const colors = (scene.getObjectByName(name) as Mesh).geometry.getAttribute("color"), color = new Color();
  const found = new Set(Array.from({ length: colors.count }, (_, i) => color.fromArray(colors.array, i * 3).getHex()));
  return [...found].map(hex => [hex >> 16, (hex >> 8) & 255, hex & 255]);
}
/** How far the nearest colour on a mesh is from the one that was asked for, allowing for the light it was modelled in. */
const miss = (scene: Object3D, name: string, hex: string) => {
  const want = parseColor(hex), size = Math.hypot(...want);
  return Math.min(...coloursOf(scene, name).map(got => Math.hypot(...got.map((value, c) => value / Math.hypot(...got) - want[c]! / size))));
};

test("the 3D bot takes the paint the drawn one does, and takes it off again", async () => {
  const scene = await model(), stock = JSON.stringify(["HeadShell", "EarLeftShell", "BootLeftShell", "HeadHardware"].map(name => coloursOf(scene, name)));
  const outfit = dressModel(scene, BOT_SCREEN), look = wearing({ paint: "paint:blueprint", trim: "trim:amber", screen: "screen:p3", kit: { boots: "galoshes" } });
  const joints = coloursOf(scene, "HeadHardware");
  expect(outfit.wear(look)).toBe(true);
  expect(miss(scene, "HeadShell", cosmetic(look.paint)!.color!)).toBeLessThan(0.05);
  expect(miss(scene, "EarLeftShell", cosmetic(look.trim)!.color!)).toBeLessThan(0.05);
  expect(miss(scene, "BootLeftShell", kitPiece("galoshes")!.color!)).toBeLessThan(0.05);
  expect(coloursOf(scene, "HeadHardware")).toEqual(joints);
  // Another phosphor is as bright as the green, so the stage lights treat it alike.
  const peaks = (light: readonly string[]) => light.map(color => Math.max(...(color.startsWith("#") ? parseColor(color) : color.match(/\d+/g)!.map(Number))));
  expect(outfit.light).not.toEqual([...BOT_SCREEN]);
  expect(peaks(outfit.light)).toEqual(peaks(BOT_SCREEN));
  // Gilded cloth shines on him, and not on the rubber he has on his feet.
  const metal = (name: string) => ((scene.getObjectByName(name) as Mesh).material as MeshStandardMaterial).metalness;
  outfit.wear(wearing({ paint: "paint:gilded", kit: { boots: "galoshes" } }));
  expect([metal("HeadShell") > 0, metal("BootLeftShell"), metal("BootRightShell")]).toEqual([true, 0, 0]);
  outfit.wear(wearing({ paint: "paint:gilded" }));
  expect(metal("BootLeftShell")).toBe(metal("HeadShell"));
  outfit.wear(look);
  // It is asked before every frame, so the same look costs nothing.
  expect(outfit.wear(look)).toBe(false);
  outfit.wear(STANDARD_BOT_LOOK);
  expect(outfit.light).toEqual([...BOT_SCREEN]);
  expect(JSON.stringify(["HeadShell", "EarLeftShell", "BootLeftShell", "HeadHardware"].map(name => coloursOf(scene, name)))).toBe(stock);
});

test("a face set follows the live face", () => {
  const voice = (output: number) => screenPose(liveFace("speaking", "learner", 1, { input: 0, output }, true), "speaking", undefined, 0);
  // The wave on the oscilloscope is as tall as his voice is loud.
  const swing = (output: number) => {
    const [wave] = redrawFace("face:oscilloscope", drawnFace(voice(output)), 0)!.strokes, heights = wave!.kind === "line" ? wave!.points.map(([, y]) => y) : [];
    return Math.max(...heights) - Math.min(...heights);
  };
  expect(swing(0.7)).toBeGreaterThan(swing(0) * 2);
  // A lost call never leaves him grinning.
  const troubled = drawnFace(screenPose(liveFace("troubled", "learner", 1, { input: 0, output: 0 }, true), "troubled", undefined, 0));
  const mouth = ({ strokes }: { strokes: readonly unknown[] }) => JSON.stringify(strokes.slice(-14));
  expect(mouth(redrawFace("face:dotmatrix", troubled, 0)!)).not.toBe(mouth(redrawFace("face:dotmatrix", { ...troubled, sad: false }, 0)!));

  // One set stands in for the whole face, and another is worn over it.
  const marks = (face: string) => {
    const made = { fill: 0, stroke: 0 }, light = { addColorStop: () => {} };
    const canvas = new Proxy({} as Record<string, unknown>, {
      get: (_, name) => (String(name).startsWith("create") ? () => light : () => { if (name === "fill" || name === "stroke") made[name]++; }),
      set: () => true,
    });
    drawBotFace(canvas as unknown as CanvasRenderingContext2D, 256, 192, voice(0), BOT_SCREEN, redrawFace(face, drawnFace(voice(0)), 0));
    return made;
  };
  const classic = marks("face:classic");
  expect(marks("face:deadpan")).toEqual({ fill: 3, stroke: 0 });
  expect(marks("face:spectacles")).toEqual({ fill: classic.fill, stroke: classic.stroke + 5 });
});
