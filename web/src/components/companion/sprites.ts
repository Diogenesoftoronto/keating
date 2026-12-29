import { currentBotLook, isStockLook, isStockPaint, type CurrentBotLook } from "../../keating/habits/bot-look";

/**
 * Finds the art for him in a given look. A bot in standard issue uses the sheets exactly as they ship. For any other look
 * this brings in the wardrobe, which the public pages would otherwise carry for nothing.
 */
export interface Sprite {
	url: string;
	/** Clear space above each frame, as a share of the frame, for whatever he wears on his head. */
	headroom: number;
}
type Wardrobe = typeof import("./wardrobe");

const loaded = new Map<string, Promise<Sprite | null>>();
const ready = new Map<string, Sprite>();
let wardrobe: Wardrobe | undefined;

/** The wardrobe, once some bot on the page has needed it. */
export const openWardrobe = (): Wardrobe | undefined => wardrobe;
export const sheetUrl = (sheet: string) => `/brand/stop-motion-v1/keatingbot-${sheet}.avif`;

function stockSprite(sheet: string): Promise<Sprite | null> {
	const url = sheetUrl(sheet);
	let sprite = loaded.get(url);
	if (!sprite) {
		sprite = new Promise(resolve => {
			const image = new Image();
			image.onload = () => {
				if (!image.naturalWidth || !image.naturalHeight) return resolve(null);
				ready.set(url, { url, headroom: 0 });
				resolve(ready.get(url)!);
			};
			image.onerror = () => resolve(null);
			image.src = url;
		});
		loaded.set(url, sprite);
	}
	return sprite;
}

/** The art for one sheet, such as "body-idle", when it is already at hand. */
export function readySprite(sheet: string, look: CurrentBotLook): Sprite | undefined {
	return isStockLook(look) ? ready.get(sheetUrl(sheet)) : wardrobe?.readySheet(sheet, look);
}

/** Fetches the art, and dresses it when he is out of standard issue. If that fails he appears as he was drawn. Null when there is no art at all. */
export async function loadSprite(sheet: string, look: CurrentBotLook): Promise<Sprite | null> {
	if (!isStockLook(look)) {
		try {
			wardrobe ??= await import("./wardrobe");
			const dressed = await wardrobe.dressSheet(sheet, look);
			if (dressed) return dressed;
		} catch { /* The wardrobe would not load, which leaves the stock sheet. */ }
	}
	return stockSprite(sheet);
}

async function plainPicture(url: string): Promise<HTMLImageElement> {
	const image = new Image();
	image.src = url;
	await image.decode();
	return image;
}

/**
 * For canvases, such as a game: any picture of him, painted in the learner's colours. A sheet of frames says how many it
 * holds each way. Only sheets that have been measured can take a hat, a face set or boots, so those stay as drawn here.
 */
export async function botPicture(url: string, { columns = 1, rows = 1, look = currentBotLook() }: { columns?: number; rows?: number; look?: CurrentBotLook } = {}): Promise<HTMLImageElement> {
	if (!isStockPaint(look)) {
		try {
			wardrobe ??= await import("./wardrobe");
			return await wardrobe.paintPicture(url, columns, rows, look);
		} catch { /* The picture as it is will do. */ }
	}
	return plainPicture(url);
}

/**
 * The sheet he flies Recess with, dressed in full. When he wears something, every frame has clear space on all sides to
 * hold it: `margin`, as a share of the frame. Draw the frame that much larger about the same middle and he keeps his size.
 */
export async function flightPicture(url: string, look = currentBotLook()): Promise<{ image: HTMLImageElement; margin: number }> {
	if (!isStockLook(look)) {
		try {
			wardrobe ??= await import("./wardrobe");
			const outfit = await wardrobe.dressSheet("flight", look, url);
			if (outfit) return { image: outfit.image, margin: outfit.headroom };
		} catch { /* The sheet as it ships will do. */ }
	}
	return { image: await plainPicture(url), margin: 0 };
}

/**
 * For a game that must not keep the learner waiting. `wear` gets him the moment he is dressed. The promise settles then,
 * or after `patience` milliseconds if that comes first: a slow device starts with him as he was drawn, and he changes when
 * his clothes are ready. A bot in standard issue has nothing to wait for.
 */
export async function dressedInTime<Picture>(dress: () => Promise<Picture>, wear: (picture: Picture) => void, patience = 3000): Promise<void> {
	if (isStockLook(currentBotLook())) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<void>(resolve => { timer = setTimeout(resolve, patience); });
	await Promise.race([dress().then(wear, () => {}), late]);
	clearTimeout(timer);
}
