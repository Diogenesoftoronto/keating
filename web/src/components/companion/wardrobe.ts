import { STANDARD_LOOK, type CurrentBotLook } from "../../keating/habits/bot-look";
import { cosmetic } from "../../keating/habits/look-catalog";
import { HABIT_KIT, kitPiece } from "../../keating/habits/quest-catalog";
import { KIT_FITS, KIT_SHEETS, type KitSheet } from "../habits/kit-art";
import { FINISHES, parseColor, type PaintColors } from "./bot-paint";
import type { DressJob, Dressed, KitCell } from "./dress-job";
import type { DresserReply, DresserRequest } from "./dresser.worker";
import { sheetUrl, type Sprite } from "./sprites";

export { liveFace } from "./live-face";

/** What the catalogue says each part of a look lays down. Standard issue leaves a part as it was drawn. */
export function colorsOf(look: CurrentBotLook): PaintColors {
	const worn = (part: "paint" | "trim" | "screen") => (look[part] === STANDARD_LOOK[part] ? undefined : cosmetic(look[part]));
	const color = (hex: string | undefined) => (hex ? parseColor(hex) : null);
	const housing = worn("paint"), boots = color(kitPiece(look.kit.boots ?? "")?.color), paint = color(housing?.color);
	return {
		housing: paint && { color: paint, finish: FINISHES[housing?.finish ?? "satin"] },
		boots: boots && { color: boots, finish: FINISHES.enamel },
		trim: color(worn("trim")?.color), screen: color(worn("screen")?.color),
	};
}

/** The picture of a piece and how it goes on him. Null for a piece that is not worn on his head. */
export function kitCell(id: string | undefined): KitCell & { sheet: KitSheet } | null {
	const art = id ? kitPiece(id)?.art : undefined, fit = id ? KIT_FITS[id] : undefined;
	return art && fit ? { ...fit, sheet: art.sheet, url: KIT_SHEETS[art.sheet], cell: art.cell } : null;
}

export function sheetJob(sheet: string, look: CurrentBotLook, url = sheetUrl(sheet)): DressJob {
	return {
		kind: "sheet", sheet, url, parts: `/brand/stop-motion-v1/parts/${sheet}.webp`,
		face: look.face, colors: colorsOf(look), topper: kitCell(look.kit.topper), antenna: kitCell(look.kit.antenna),
	};
}

// The dresser is a worker, so the page keeps moving while he changes. Without one the page does the work itself.
let dresser: Worker | null | undefined, asked = 0;
const waiting = new Map<number, { settle(dressed: Dressed): void; fail(error: Error): void }>();

function hire(): Worker | null {
	try {
		const worker = new Worker(new URL("./dresser.worker.ts", import.meta.url), { type: "module" });
		worker.onmessage = ({ data }: MessageEvent<DresserReply>) => {
			const job = waiting.get(data.id);
			waiting.delete(data.id);
			if ("dressed" in data) job?.settle(data.dressed);
			else job?.fail(new Error(data.error));
		};
		worker.onerror = () => {
			worker.terminate();
			dresser = null;
			for (const { fail } of waiting.values()) fail(new Error("The dresser stopped."));
			waiting.clear();
		};
		return worker;
	} catch {
		return null;
	}
}

async function run(job: DressJob): Promise<Dressed> {
	const worker = dresser === undefined ? dresser = hire() : dresser;
	if (worker) {
		try {
			return await new Promise<Dressed>((settle, fail) => {
				const id = ++asked;
				waiting.set(id, { settle, fail });
				worker.postMessage({ id, job } satisfies DresserRequest);
			});
		} catch (error) {
			if (dresser) throw error; // The job failed. The worker is well.
		}
	}
	return (await import("./dress-job")).dress(job);
}

/** Turns finished work into a picture the browser has already decoded, so it can be shown without a flash. */
async function hang({ picture }: Dressed): Promise<HTMLImageElement> {
	const image = new Image();
	image.src = URL.createObjectURL(picture);
	try {
		await image.decode();
		return image;
	} catch (error) {
		URL.revokeObjectURL(image.src);
		throw error;
	}
}

/** Two looks that draw alike share their sheets, whatever their bots are called. */
const signature = (look: CurrentBotLook) => [look.paint, look.trim, look.screen, look.face, look.kit.topper, look.kit.antenna, look.kit.boots].join("|");
const keyOf = (sheet: string, look: CurrentBotLook) => `${signature(look)}~${sheet}`;

/** A finished sheet. The image is kept so that the browser keeps it decoded. */
interface Outfit extends Sprite { image: HTMLImageElement }
/** Finished sheets, the last used at the end. */
const rack = new Map<string, Outfit>();
const holders = new Map<string, number>();
const RACK = 48;

/** Keeps a sheet from being cleared away while a bot on the page is showing it. */
export function holdSheet({ url }: Sprite): () => void {
	holders.set(url, (holders.get(url) ?? 0) + 1);
	return () => {
		const left = (holders.get(url) ?? 1) - 1;
		if (left) holders.set(url, left);
		else holders.delete(url);
	};
}

function put(key: string, sprite: Outfit) {
	rack.set(key, sprite);
	for (const [old, { url }] of rack) {
		if (rack.size <= RACK) break;
		if (old === key || holders.has(url)) continue;
		rack.delete(old);
		URL.revokeObjectURL(url);
	}
}

export function readySheet(sheet: string, look: CurrentBotLook): Sprite | undefined {
	return rack.get(keyOf(sheet, look));
}

/** Another pose in the same outfit and at the same scale, to stand still in while the one that was asked for is dressed. */
export function standIn(sheet: string, look: CurrentBotLook): Sprite | undefined {
	const same = keyOf(sheet.slice(0, 5), look);
	return [...rack].filter(([key]) => key.startsWith(same)).at(-1)?.[1];
}

interface Order { job: DressJob; done: Promise<Outfit | null>; settle(sprite: Outfit | null): void }
const orders = new Map<string, Order>();
/** Keys still to be started, the most wanted last. Someone trying on colours should see the newest first. */
let queue: string[] = [];
let busy = 0;

async function work() {
	if (busy >= 2) return;
	const key = queue.pop(), order = key === undefined ? undefined : orders.get(key);
	if (key === undefined || !order) return;
	busy++;
	let sprite: Outfit | null = null;
	try {
		const dressed = await run(order.job), image = await hang(dressed), finished = { url: image.src, headroom: dressed.headroom, image };
		put(key, finished);
		sprite = finished;
	} catch { /* He keeps the art he was drawn with. */ }
	orders.delete(key);
	busy--;
	order.settle(sprite);
	void work();
}

/** Dresses one of his sheets. Null when it could not be done. `url` says where to find a sheet from outside the stop-motion set. */
export function dressSheet(sheet: string, look: CurrentBotLook, url?: string): Promise<Outfit | null> {
	const key = keyOf(sheet, look), finished = rack.get(key);
	if (finished) {
		rack.delete(key);
		rack.set(key, finished);
		return Promise.resolve(finished);
	}
	let order = orders.get(key);
	if (!order) {
		let settle!: Order["settle"];
		const done = new Promise<Outfit | null>(resolve => { settle = resolve; });
		orders.set(key, order = { job: sheetJob(sheet, look, url), done, settle });
		queue.push(key);
	} else if (queue.includes(key)) queue = [...queue.filter(other => other !== key), key];
	void work();
	return order.done;
}

/**
 * Painted pictures and kit. Each one is kept in the last few colours it was asked for, the newest at the end. It may be on
 * show by its address alone, so trying paint on one picture must never clear away another.
 */
const painted = new Map<string, Map<string, Promise<HTMLImageElement>>>();
const COATS = 4;

function repaint(url: string, look: CurrentBotLook, order: (colors: PaintColors) => DressJob): Promise<HTMLImageElement> {
	const colours = `${look.paint}|${look.trim}|${look.screen}`, coats = painted.get(url) ?? new Map<string, Promise<HTMLImageElement>>();
	painted.set(url, coats);
	let image = coats.get(colours);
	if (!image) {
		// Only the part maps of the stop-motion sheets say which pixels are boots.
		image = run(order({ ...colorsOf(look), boots: null })).then(hang);
		image.catch(() => coats.delete(colours));
	}
	coats.delete(colours);
	coats.set(colours, image);
	for (const [oldest, old] of coats) {
		if (coats.size <= COATS) break;
		coats.delete(oldest);
		void old.then(({ src }) => URL.revokeObjectURL(src), () => {});
	}
	return image;
}

/** A picture of him that has no part map, painted by eye. */
export function paintPicture(url: string, columns: number, rows: number, look: CurrentBotLook): Promise<HTMLImageElement> {
	return repaint(url, look, colors => ({ kind: "picture", url, columns, rows, colors }));
}

/** One of the kit sheets, moulded in his colours. What was never plastic keeps its own. */
export function paintKit(sheet: KitSheet, look: CurrentBotLook): Promise<HTMLImageElement> {
	const url = KIT_SHEETS[sheet], cells = HABIT_KIT.flatMap(({ id, art }) => art?.sheet === sheet && KIT_FITS[id]?.painted !== false ? [art.cell] : []);
	return repaint(url, look, colors => ({ kind: "kit", url, cells, colors }));
}
