import type { Seat } from "../companion/bot-sheet";
import antenna from "./art/kit-antenna.webp";
import blasters from "./art/kit-blasters.webp";
import extras from "./art/kit-extras.webp";
import hats from "./art/kit-hats.webp";
import packs from "./art/kit-packs.webp";
import toppers from "./art/kit-toppers.webp";

/** The pictures of his kit. Every sheet is four cells across and two down. `scripts/generate-bot-kit.mjs` draws the last three. */
export const KIT_SHEETS = { toppers, packs, blasters, hats, antenna, extras } as const;
export type KitSheet = keyof typeof KIT_SHEETS;

/** How a piece goes on him in the stop-motion sheets. */
export interface KitFit {
	seat: Seat;
	/** How much of the picture shows, from the top. The rest is inside him. */
	depth: number;
	/** Moulded in his own plastic, so it is painted with him. Paper, cloth and fruit keep their colours. */
	painted: boolean;
}

/** Stands in the hatch on a collar, with its peg out of sight. */
const plugged = (x: number, y: number, size = 1.25): KitFit => ({ seat: { x, y, size, front: 0.3 }, depth: y, painted: true });
/** Comes down over the hatch and the edge of his head. */
const pulledOn = (x: number, y: number, size: number, painted = true): KitFit => ({ seat: { x, y, size, front: 0.95 }, depth: 1, painted });
/** Caps the ball at the end of his antenna. */
const perched = (x: number, y: number, size = 0.85): KitFit => ({ seat: { x, y, size, front: 0.4 }, depth: y, painted: false });

/** By kit id. Places are fractions of the piece's cell, measured from the art. */
export const KIT_FITS: Readonly<Record<string, KitFit>> = {
	protractor: plugged(0.501, 0.844), metronome: plugged(0.484, 0.885), sprout: plugged(0.461, 0.844), quill: plugged(0.324, 0.865),
	bubble: plugged(0.503, 0.792), chart: plugged(0.47, 0.781), tilde: plugged(0.484, 0.781), star: plugged(0.469, 0.813),
	inkwell: plugged(0.501, 0.833, 1), lantern: plugged(0.501, 0.875, 1.3),
	mortarboard: pulledOn(0.557, 0.7, 1.55), nightcap: pulledOn(0.431, 0.76, 1.6), deerstalker: pulledOn(0.5, 0.76, 1.6, false),
	beret: pulledOn(0.487, 0.73, 1.6), crown: pulledOn(0.5, 0.75, 1.35, false), propeller: pulledOn(0.5, 0.87, 1.3),
	pilot: perched(0.509, 0.719), paperboat: perched(0.501, 0.729, 0.95), pennant: perched(0.156, 0.94), apple: perched(0.501, 0.875),
	moon: perched(0.495, 0.865), weathercock: perched(0.51, 0.948, 1), ampersand: perched(0.475, 0.844), planet: perched(0.495, 0.771, 0.95),
};
