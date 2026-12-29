/**
 * Dresses the 3D bot of the live stage. His model is built in flat colours, one to a vertex, from the palette the sheets
 * were drawn in (`artwork/keating-bot-rig/build.mjs`). Each goes through the painter of the sheets, so he comes out in the
 * same paint. His hat and the piece on his antenna are the pictures the sheets use, standing in the room to face the camera.
 */
import * as T from "three";
import type { CurrentBotLook } from "../../keating/habits/bot-look";
import { cosmetic } from "../../keating/habits/look-catalog";
import { kitPicture } from "../habits/kit-picture";
import { FINISHES, PART, paintColor, paintSheet, parseColor, type Coat, type PaintColors, type RGB } from "./bot-paint";
import { colorsOf, kitCell } from "./wardrobe";

/** The model is measured in millimetres. The lid takes a hat at its middle, and a ball ends the antenna. */
const LID = new T.Vector3(0, 124.5, 0), BALL = new T.Vector3(-6, 42, 0);
/** Kit is sized in heights of the drawn screen. This model's own screen is taller for its head, so one height counts as 66 millimetres here. */
const SCREEN = 66;
/** How far a piece is brought towards the camera, in metres, so the curve of his brow does not cut into it. */
const FORWARD = 0.05;
/** How rough and how metallic each finish is under the lights of the stage. Satin is how the model ships. */
const SHEEN = { satin: [0.28, 0], matte: [0.62, 0], enamel: [0.14, 0], metal: [0.3, 0.55] } as const;

type Picture = CanvasImageSource & { width: number; height: number };
function pen(width: number, height: number): CanvasRenderingContext2D | null {
	return Object.assign(document.createElement("canvas"), { width, height }).getContext("2d", { willReadFrequently: true });
}

/** The mark on his chest is printed in his trim. */
function reprint(map: T.Texture, mark: Picture, colors: PaintColors) {
	const { width, height } = mark, c = pen(width, height);
	if (!c) return;
	c.drawImage(mark, 0, 0);
	const pixels = c.getImageData(0, 0, width, height);
	paintSheet(pixels, new Uint8Array(width * height).fill(PART.body), colors);
	c.putImageData(pixels, 0, 0);
	map.image = c.canvas;
	map.needsUpdate = true;
}

/** One place on him that holds a piece of kit. */
function socket(joint: T.Object3D | undefined, at: T.Vector3) {
	const sprite = new T.Sprite(new T.SpriteMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
	const place = new T.Vector3(), view = new T.Vector3(), up = new T.Vector3();
	sprite.visible = false;
	let width = 0, asked = 0;
	return {
		sprite,
		/** He keeps what he has on until the new piece is painted. */
		async fill(id: string | undefined, look: CurrentBotLook) {
			const turn = ++asked, kit = joint && kitCell(id), sheet = kit ? await kitPicture(kit.sheet, look).catch(() => null) : null;
			if (turn !== asked) return;
			const size = sheet ? sheet.naturalWidth / 4 : 0, c = sheet && pen(size, size);
			sprite.visible = Boolean(c);
			if (!kit || !c) return;
			c.drawImage(sheet, kit.cell % 4 * size, Math.floor(kit.cell / 4) * size, size, size * kit.depth, 0, 0, size, size * kit.depth);
			sprite.material.map?.dispose();
			sprite.material.map = new T.CanvasTexture(c.canvas);
			sprite.material.map.colorSpace = T.SRGBColorSpace;
			sprite.material.needsUpdate = true;
			sprite.center.set(kit.seat.x, 1 - kit.seat.y);
			width = kit.seat.size * SCREEN;
		},
		/** Stands the piece on its joint, as upright as he is. It is a picture, so it never turns away. */
		follow(camera: T.Camera) {
			if (!sprite.visible || !joint) return;
			joint.updateWorldMatrix(true, false);
			joint.localToWorld(place.copy(at));
			const distance = view.subVectors(camera.position, place).length();
			up.set(0, 1, 0).transformDirection(joint.matrixWorld).transformDirection(camera.matrixWorldInverse);
			sprite.position.copy(place).addScaledVector(view, FORWARD / distance);
			sprite.scale.setScalar(width * joint.matrixWorld.getMaxScaleOnAxis() * (1 - FORWARD / distance));
			sprite.material.rotation = -Math.atan2(up.x, up.y);
		},
	};
}

/** Finds what can be dressed on a model that has just been loaded. `screen` holds the colours of its lit screen. */
export function dressModel(model: T.Object3D, screen: readonly string[]) {
	const color = new T.Color(), shells = new Map<T.MeshStandardMaterial, number>();
	const coats: Array<{ colors: T.BufferAttribute; stock: T.BufferAttribute; part: number }> = [];
	model.traverse(object => {
		if (!(object instanceof T.Mesh) || !(object.material instanceof T.MeshStandardMaterial)) return;
		const colors = object.geometry.getAttribute("color") as T.BufferAttribute | undefined, part = object.name.startsWith("Boot") ? PART.boots : PART.body;
		if (!colors) return;
		coats.push({ colors, stock: colors.clone(), part });
		if (!object.name.endsWith("Shell")) return;
		// Every shell shares one material, and his boots may not be of the same stuff as the rest of him.
		if (part === PART.boots) object.material = object.material.clone();
		shells.set(object.material, part);
	});
	const badge = model.getObjectByName("KeatingBadge") as T.Mesh<T.BufferGeometry, T.MeshStandardMaterial> | undefined, map = badge?.material.map, mark = map?.image as Picture | undefined;
	// Trial models have other shapes, so only the one these places were measured on is given a hat.
	const mine = Boolean(badge), topper = socket(mine ? model.getObjectByName("Head") : undefined, LID), antenna = socket(mine ? model.getObjectByName("Antenna") : undefined, BALL);
	let worn: CurrentBotLook | undefined;
	// The two can overlap. One of them is always in front, or they would trade places as his head turns.
	antenna.sprite.renderOrder = 1;

	const outfit = {
		/** The colours of his lit screen in this look. */
		light: screen,
		/** What to add to the scene he stands in. */
		pieces: [topper.sprite, antenna.sprite] as const,
		/** Puts a look on him, and says whether that changed anything. Cheap enough to ask before every frame. */
		wear(look: CurrentBotLook): boolean {
			if (look === worn) return false;
			worn = look;
			// The lights of the stage put the shine on him, so every coat goes on plain.
			const { housing, boots, trim, screen: tint } = colorsOf(look), plain = (coat: Coat | null) => coat && { ...coat, finish: FINISHES.satin };
			const colors = { housing: plain(housing), boots: plain(boots), trim, screen: tint }, mixed = new Map<string, RGB>();
			for (const { colors: attribute, stock, part } of coats) {
				for (let i = 0; i < attribute.count; i++) {
					const hex = color.fromBufferAttribute(stock, i).getHex(), key = `${part} ${hex}`;
					let paint = mixed.get(key);
					if (!paint) {
						const [r, g, b] = paintColor([hex >> 16, (hex >> 8) & 255, hex & 255], part, colors);
						color.setRGB(r / 255, g / 255, b / 255, T.SRGBColorSpace);
						mixed.set(key, paint = [color.r, color.g, color.b]);
					}
					attribute.setXYZ(i, ...paint);
				}
				attribute.needsUpdate = true;
			}
			for (const [shell, part] of shells) [shell.roughness, shell.metalness] = SHEEN[part === PART.boots && colors.boots ? "enamel" : cosmetic(look.paint)?.finish ?? "satin"];
			if (map && mark) reprint(map, mark, colors);
			// As bright as the green it stands in for. Any brighter, and the stage washes the colour out of it.
			outfit.light = tint ? screen.map(hex => `rgb(${tint.map(value => Math.round(value / Math.max(...tint) * Math.max(...parseColor(hex)))).join(" ")})`) : screen;
			void topper.fill(look.kit.topper, look);
			void antenna.fill(look.kit.antenna, look);
			return true;
		},
		/** Keeps his hat on. Call it once his joints are where this frame wants them. */
		follow(camera: T.Camera) {
			topper.follow(camera);
			antenna.follow(camera);
		},
		dispose() {
			for (const { material } of outfit.pieces) { material.map?.dispose(); material.dispose(); }
		},
	};
	return outfit;
}
