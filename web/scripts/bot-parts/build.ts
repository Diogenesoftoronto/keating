#!/usr/bin/env bun
// Turns the masks from `masks.mjs` into what the app ships.
//
//   bun web/scripts/bot-parts/build.ts                  # every sheet
//   bun web/scripts/bot-parts/build.ts --check out/     # also draw what was measured over each sheet, to look at
//   bun web/scripts/bot-parts/build.ts --only flight    # the whole flight sheet, or stop-motion sheets by name
//
// Two results. A part map per sheet (half size, four greys) in public/brand/stop-motion-v1/parts/ tells the painter which
// pixels are housing, boots and glass. The rest stay as drawn and stand in front of whatever he wears: his props, and his
// antenna in the frames where it is nearer than a hat would be. One rig, companion/bot-rig.json, holds for every frame the
// corners of the glass, the hatch a topper plugs into, how far the head leans, the antenna's ball and where the eyes and
// mouth sit. `rig.ts` beside it reads the packed numbers back. The rows of his flight sheet are measured one by one and
// put back together as "flight", 96 frames long.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { PART, guessParts, type Pixels } from "../../src/components/companion/bot-paint";
import { CELL, FLIGHT_ROWS, HEIGHT, STOP_MOTION, WEB, WIDTH, openSheet, sheetNames } from "./sheets.mjs";

const MASKS = join(WEB, "../.keating/bot-parts");
const MAPS = join(STOP_MOTION, "parts");
const RIG = join(WEB, "src/components/companion/bot-rig.json");
const AREA = CELL * CELL;
/** The size the glass is flattened to before the face is measured. */
const FLAT = { width: 96, height: 72 };

const checkAt = process.argv.indexOf("--check");
const checks = checkAt > 0 ? resolve(process.argv[checkAt + 1] ?? "bot-rig-check") : null;
const onlyAt = process.argv.indexOf("--only");
const only = onlyAt > 0 ? process.argv[onlyAt + 1]!.split(",") : null;

type XY = [x: number, y: number];
/** Clockwise from the top left. */
type Corners = [XY, XY, XY, XY];
/** A drawn eye or mouth, as fractions of the glass. */
interface Mark { x: number; y: number; width: number; height: number }
interface Frame { glass: Corners | null; hatch: XY | null; lean: number; tip: XY | null; eyes: Mark[]; mouth: Mark | null }

/**
 * The expression drawn in each frame, read by eye from the flattened faces. a: arched, happy eyes. w: a wink. o: open.
 * d: closed, lids down. b: closed, level bars. x: squeezed shut. l: white eyes, glancing somewhere. r: round and alarmed.
 * s: spirals. A dot marks the waiting dots and a dash a face that is turned away or hidden.
 */
const EXPRESSIONS: Record<string, string> = {
	"body-art": "aaaxdbad", "body-astronomy": "owaaoado", "body-balloon": "aaaaooaa", "body-biology": "wowooaow",
	"body-blank-idle": "--------", "body-blank-sitting": "--------", "body-catching": "ooooaaoa",
	"body-celebrating": "aaaaaa-a", "body-chemistry": "oowaoaao", "body-clapping": "aaaaaaxa", "body-coding": "aooooaao",
	"body-connecting": "adddaada", "body-dancing": "aaaa-aaa", "body-dizzy": "asssssaa", "body-economics": "aaaaaaax",
	"body-electronics": "oooooaao", "body-falling": "rrrrrrrr", "body-flipping": "wwwwwwww", "body-geography": "aaaxxaoa",
	"body-greeting": "wwwwwwww", "body-headphones": "adaaadaa", "body-held": "oooooooo", "body-idle": "wwbdwwww",
	"body-importing": "wwwwwwww", "body-juggling": "llllllll", "body-landing": "xaaaaaaa", "body-language": "aaabxaad",
	"body-ledge-sitting": "aaaallla", "body-listening": "oooooaoo", "body-loading": "lo....wl", "body-lotus": "aaddddaa",
	"body-magnifier": "ooooooaa", "body-maths": "oowoaoao", "body-music": "odddaoao", "body-mycology": "wowooodw",
	"body-palaeontology": "ooaaoaoo", "body-paper-plane": "aaoooaoa", "body-peeking": "aaaaooaa",
	"body-philosophy": "aabbbaaa", "body-physics": "oooooooo", "body-plug": "oooooaaa", "body-pointing-left": "aaaxaaxx",
	"body-pointing-right": "aaaxaaaa", "body-pushing": "ooxxoooa", "body-quiz": "ooooaaoo", "body-reading": "wlllllaw",
	"body-science": "ooxxoaxo", "body-settled": "wwbwwwbw", "body-shrug": "oooooooa", "body-sitting": "wwwawaad",
	"body-sleeping": "dddddddd", "body-sorting": "wwwwwwww", "body-speaking": "waawaaaw", "body-startled": "aooaoooa",
	"body-success": "aaaxaaaa", "body-sweeping": "ooooooaa", "body-tapping": "aabbaaad", "body-tea-break": "aaabbada",
	"body-thinking": "oooodooo", "body-thumbs-up": "aaaaaxaa", "body-trophy": "aaaa-aaa", "body-typing": "alllllll",
	"body-umbrella": "oooaoooa", "body-understanding": "oooowaoo", "body-walking": "www---ww", "body-waving": "wwwwwwww",
	"body-writing": "oooooaaa", "body-yawning": "bbaaaxda",
	"flight-hover": "ooxoooxo", "flight-hit": "xxxxxswo", "flight-cheer": "aaa---aa", "flight-launch": "ooxooooo",
	"flight-aimFire": "xxxxxxxx", "flight-eureka": "ooxxooxa", "flight-land": "ooxoaoaa", "flight-bank": "ooxoooxo",
	"flight-focus": "oooooooo", "flight-blank": "--------",
};
/** Every sheet not named above is all smiles. */
const HAPPY = "aaaaaaaa";

const mark = (x: number, y: number, width: number, height: number): Mark => ({ x, y, width, height });
/** Frames a mask cannot settle: he has his back turned, or a lens, a telescope or a trophy covers part of the glass. Read off a grid. */
const BY_HAND: Record<string, Record<number, Partial<Frame>>> = {
	"body-astronomy": {
		1: { eyes: [mark(0.29, 0.52, 0.28, 0.2), mark(0.86, 0.52, 0.28, 0.2)], mouth: mark(0.58, 0.87, 0.35, 0.24) },
		2: { eyes: [mark(0.29, 0.51, 0.28, 0.14), mark(0.86, 0.52, 0.28, 0.14)], mouth: mark(0.57, 0.86, 0.2, 0.06) },
		3: { eyes: [mark(0.31, 0.53, 0.28, 0.15), mark(0.88, 0.53, 0.28, 0.15)], mouth: mark(0.58, 0.86, 0.2, 0.06) },
	},
	"body-biology": { 2: { eyes: [mark(0.29, 0.55, 0.24, 0.17), mark(0.86, 0.55, 0.24, 0.17)], mouth: mark(0.56, 0.85, 0.3, 0.1) } },
	"body-carrying": {
		2: { mouth: mark(0.7, 0.84, 0.34, 0.24) },
		3: { eyes: [mark(0.49, 0.47, 0.38, 0.2), mark(1.05, 0.46, 0.2, 0.2)], mouth: mark(0.76, 0.8, 0.33, 0.2) },
		4: { eyes: [mark(0.49, 0.43, 0.38, 0.18), mark(1.06, 0.42, 0.2, 0.18)], mouth: mark(0.74, 0.74, 0.34, 0.2) },
	},
	"body-celebrating": { 6: { glass: null, hatch: [130.7, 45.3], lean: 10, tip: [158.4, 28.3] } },
	"body-coding": { 4: { mouth: mark(0.54, 0.92, 0.17, 0.07) } },
	"body-dancing": {
		3: { hatch: [120, 34], lean: -6, eyes: [mark(0.46, 0.47, 0.34, 0.2), mark(0.99, 0.48, 0.15, 0.2)], mouth: mark(0.73, 0.83, 0.35, 0.25) },
		4: { glass: null, hatch: [138.7, 34.7], lean: 0, tip: [169, 15.5] },
	},
	"body-juggling": { 5: { eyes: [mark(0.25, 0.6, 0.27, 0.43), mark(0.78, 0.62, 0.25, 0.42)], mouth: mark(0.5, 0.94, 0.32, 0.16) } },
	// The lid looks out over the top of the sign he lifts, though the rest of his head is behind it.
	"body-lifting": { 5: { hatch: [120, 42], lean: -2 }, 6: { hatch: [117, 33], lean: -4 } },
	// He looks down at the bar, and what lies over his eyes are his brows.
	"body-loading": Object.fromEntries([0, 7].map(frame => [frame, { eyes: [mark(0.3, 0.72, 0.24, 0.34), mark(0.81, 0.73, 0.2, 0.34)], mouth: mark(0.55, 0.95, 0.24, 0.08) }])),
	"body-magnifier": {
		3: { glass: [[123.7, 128], [193, 137.6], [178.7, 186.7], [110.4, 169.6]], eyes: [mark(0.28, 0.55, 0.15, 0.31), mark(0.82, 0.58, 0.15, 0.31)], mouth: mark(0.48, 0.92, 0.34, 0.28) },
		4: { glass: [[123.7, 100.3], [189.9, 105.6], [186.7, 161.6], [114.7, 150.4]], eyes: [mark(0.3, 0.48, 0.15, 0.28), mark(0.82, 0.5, 0.15, 0.28)], mouth: mark(0.47, 0.85, 0.36, 0.3) },
		5: { glass: [[113, 68.3], [179.2, 61.9], [187.7, 118.4], [110.9, 126.9]], eyes: [mark(0.27, 0.52, 0.15, 0.26), mark(0.8, 0.52, 0.15, 0.26)], mouth: mark(0.46, 0.86, 0.36, 0.28) },
		6: { glass: [[99.4, 52], [158.6, 43.7], [165.7, 93.2], [106.5, 101.5]], eyes: [mark(0.3, 0.51, 0.28, 0.21), mark(0.85, 0.5, 0.28, 0.21)], mouth: mark(0.47, 0.93, 0.36, 0.32) },
		7: { glass: [[82.1, 41.6], [161, 25.6], [176, 80], [88, 91.7]], eyes: [mark(0.27, 0.46, 0.22, 0.22), mark(0.8, 0.46, 0.22, 0.22)], mouth: mark(0.47, 0.83, 0.36, 0.32) },
	},
	"body-running": {
		1: { mouth: mark(0.73, 0.84, 0.42, 0.29) }, 4: { mouth: mark(0.7, 0.84, 0.42, 0.29) }, 5: { mouth: mark(0.73, 0.84, 0.42, 0.29) },
		7: { eyes: [mark(0.31, 0.51, 0.33, 0.15), mark(0.95, 0.5, 0.1, 0.18)] },
	},
	"body-science": Object.fromEntries([2, 3, 6].map(frame => [frame, { eyes: [mark(0.38, 0.55, 0.27, 0.14), mark(0.92, 0.55, 0.27, 0.14)], mouth: mark(0.56, 0.84, 0.2, 0.06) }])),
	"body-sign": Object.fromEntries([3, 4, 5, 6, 7].map(frame => [frame, { hatch: [128.5, 55], lean: -3 }])),
	"body-trophy": {
		3: { glass: [[104, 51], [169.6, 51], [169.6, 102.4], [104, 102.4]], hatch: [137, 36], lean: 0 },
		4: { glass: [[100.3, 47], [169.6, 43.7], [175, 93.3], [102.4, 98.7]], hatch: [125.5, 29], lean: -3, tip: [75.2, 15.2] },
	},
	"body-typing": Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(frame => [frame, { eyes: [mark(0.23, 0.71, 0.28, 0.42), mark(0.79, 0.73, 0.26, 0.42)], mouth: mark(0.52, 0.945, 0.17, 0.07) }])),
	// The umbrella hides part of the lid, so its place is carried over from the frames before it opens.
	"body-umbrella": { 3: { hatch: [105, 43.5], lean: -4 }, 4: { hatch: [97.5, 51], lean: -6 }, 5: { hatch: [99.3, 51.6], lean: -5 }, 6: { hatch: [97.8, 50.9], lean: -6 }, 7: { hatch: [99.3, 51], lean: -5 } },
	"body-walking": {
		2: { glass: [[145, 57], [162.5, 51.5], [162.5, 98], [145, 102]], hatch: [128, 39], lean: 0, tip: [92.8, 23.5], eyes: [mark(0.49, 0.51, 0.38, 0.13), mark(1.08, 0.51, 0.2, 0.13)], mouth: mark(0.84, 0.83, 0.36, 0.24) },
		3: { glass: null, hatch: [127, 37.3], lean: 2, tip: [164.8, 19.7] },
		4: { glass: null, hatch: [126.4, 33], lean: 0, tip: [166.4, 17] },
		5: { glass: null, hatch: [122.7, 35.7], lean: 0, tip: [161, 17.6] },
		6: { glass: [[87.5, 52.2], [104.8, 52.2], [102.4, 93.5], [85.2, 93.5]], hatch: [120, 35.7], lean: 0, tip: [151.5, 20.3], eyes: [mark(-0.02, 0.49, 0.3, 0.26), mark(0.59, 0.49, 0.42, 0.26)], mouth: mark(0.2, 0.8, 0.44, 0.24) },
	},
	"flight-aimFire": { 1: { mouth: mark(0.51, 0.86, 0.28, 0.24) }, 7: { mouth: mark(0.47, 0.88, 0.28, 0.25) } },
	"flight-cheer": {
		2: { hatch: [138, 42], lean: 3, eyes: [mark(0.36, 0.45, 0.38, 0.19), mark(0.93, 0.5, 0.15, 0.19)], mouth: mark(0.62, 0.86, 0.37, 0.27) },
		3: { glass: null, hatch: [136, 39], lean: -3, tip: [106.3, 15.9] },
		4: { glass: null, hatch: [114.7, 41], lean: -5, tip: [147.9, 17] },
		5: { glass: null, hatch: [106, 45.6], lean: -11, tip: [143.1, 15.9] },
		6: { hatch: [111, 40], lean: -6 },
	},
	"flight-land": { 4: { glass: [[98, 58.3], [153.2, 70.8], [140.7, 120.6], [86.7, 104.4]], hatch: [142, 44.5], lean: 16, eyes: [mark(0.15, 0.52, 0.21, 0.19), mark(0.72, 0.54, 0.21, 0.2)], mouth: mark(0.38, 0.84, 0.12, 0.2) } },
	"head-flipping": { 3: { glass: null } },
};

/**
 * A head sheet is the same art as its body sheet, cropped and enlarged by prepare-stop-motion.py: 0.16 to 0.84 across and
 * 0.01 to 0.47 down, fitted to 224 px in the middle of the cell. What was measured on the body holds for it too.
 */
const HEAD = { scale: 224 / 0.68 / CELL, x: 16 - 0.16 * 224 / 0.68, y: (CELL - 0.46 * 224 / 0.68) / 2 - 0.01 * 224 / 0.68 };
const onHead = ([x, y]: XY): XY => [x * HEAD.scale + HEAD.x, y * HEAD.scale + HEAD.y];
const enlarged = (frame: Frame): Frame => ({ ...frame, glass: frame.glass && frame.glass.map(onHead) as Corners, hatch: frame.hatch && onHead(frame.hatch), tip: frame.tip && onHead(frame.tip) });

/**
 * Outlines for what SAM would not find: a prop to leave unpainted, a boot it missed, or a piece of his housing it took for
 * something else: hips or a pack for a boot, a muzzle for the glass. `props` stands in for whatever SAM made of the frame,
 * and `also` adds to it.
 */
const microscope: XY[] = [[161, 122], [179, 114], [199, 129], [212, 154], [209, 181], [221, 204], [221, 230], [141, 230], [141, 204], [161, 194], [145, 176], [161, 167], [158, 141]];
const disc = (x: number, y: number, radius: number) => Array.from({ length: 24 }, (_, i): XY => [x + radius * Math.cos(i * Math.PI / 12), y + radius * Math.sin(i * Math.PI / 12)]);
/** The middle of the stopwatch in each frame. */
const STOPWATCH: XY[] = [[171, 145], [171.3, 145], [172.5, 145], [172.5, 144], [175.7, 147], [175, 150], [175.7, 147.5], [177, 150.6]];
/** The tray his circuit board lies in, which is as cream as he is. */
const tray: XY[] = [[68, 187], [190, 187], [196, 224], [196, 242], [64, 242], [64, 224]];
const TRACED: Record<string, Record<number, { props?: XY[]; also?: XY[]; boots?: XY[]; body?: XY[] }>> = {
	// The wet end of his brush is green too.
	"body-art": {
		0: { also: [[58, 174], [66, 174], [76, 179], [84, 179], [94, 180], [101, 184], [101, 189], [95, 192.5], [88, 191], [83, 188], [74, 187], [62, 182]] },
		5: { also: [[90, 98], [93, 96], [98, 96], [103, 103], [104, 112], [108, 115], [114, 122], [113, 126], [106, 126], [101, 121], [99, 112], [95, 111], [90, 105]] },
	},
	"body-electronics": Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map(frame => [frame, { also: tray }])),
	"body-falling": { 7: { boots: [[30, 60], [66, 48], [102, 86], [92, 110], [62, 100], [30, 90]] } },
	"body-flipping": { 3: { boots: [[80, 38], [168, 36], [170, 56], [160, 72], [156, 80], [150, 92], [126, 95], [98, 96], [97, 86], [90, 86], [90, 76], [82, 64]] } },
	"body-history": { 0: { props: [[101, 156], [156, 156], [156, 180], [101, 180]] } },
	"body-leaning": { 3: { boots: [[152, 193], [184, 193], [184, 246], [152, 246]] } },
	"body-magnifier": { 3: { body: [[61, 206], [84, 200], [112, 196], [150, 204], [146, 209], [140, 217], [128, 222], [110, 219], [98, 216], [98, 233], [62, 234]] } },
	// One ear lights up with the beat.
	"body-music": { 1: { body: [[106, 169], [169, 166], [155, 194], [125, 195]] }, 2: { props: [[174, 59], [183, 61], [187, 80], [184, 99], [174, 101]] }, 6: { props: [[174, 57], [184, 59], [188, 78], [184, 97], [174, 99]] }, 3: { body: [[105, 171], [153, 171], [146, 190], [138, 197], [120, 197], [111, 190]] } },
	"body-plug": { 2: { also: [[180, 207], [194, 207], [194, 223], [180, 223]] }, 3: { also: [[179, 165], [193, 165], [193, 182], [179, 182]] } },
	"body-palaeontology": {
		0: { also: [[92, 118.5], [98.5, 119], [108.5, 129], [106.5, 133], [97, 140], [88.5, 135], [89.5, 126]] },
		4: { also: [[108, 136], [113, 136.5], [118.5, 143], [118, 149.5], [113, 154], [106.5, 154], [104, 158], [97, 160], [95, 164], [92, 163], [88, 159], [93, 156], [93, 150], [99, 146], [102, 141]] },
		7: { also: [[91.5, 118], [97.5, 118], [108.5, 129], [107, 133], [97.5, 139], [88, 134.5], [89, 126]] },
	},
	"body-plant": { 0: { body: [[72, 163], [137, 163], [115, 187], [96, 187]] } },
	"body-science": { 2: { props: microscope }, 6: { props: microscope } },
	"body-sitting": { 2: { body: [[118, 185], [160, 185], [158, 205], [150, 212], [128, 212], [122, 205]] }, 3: { body: [[118, 184], [148, 184], [146, 202], [122, 204]] } },
	"body-sorting": {
		3: { props: [[12, 116], [60, 107], [111, 114], [112, 159], [70, 167], [20, 165]] },
		4: { props: [[19, 124], [109, 122], [111, 168], [20, 169]] },
		5: { props: [[57, 126], [107, 122], [153, 122], [201, 128], [199, 172], [152, 168], [107, 167], [58, 168]] },
		6: { props: [[61, 119], [197, 119], [197, 166], [61, 166]] },
		7: { props: [[61, 119], [196, 119], [196, 166], [61, 166]] },
	},
	"body-stopwatch": Object.fromEntries(STOPWATCH.map(([x, y], frame) => [frame, { props: disc(x, y, 29.5) }])),
	"body-tapping": { 1: { props: [[161, 105], [217, 107], [203, 185], [147, 175]] } },
	// The trophy, with the hands that hold it up in front of his head.
	"body-trophy": { 3: { props: [[113, 7], [150, 7], [161, 13], [160, 24], [168, 28], [175, 44], [172, 54], [161, 55], [154, 50], [150, 43], [148, 36], [149, 30], [142, 31], [136, 35], [135, 41], [147, 42], [151, 52], [155, 60], [113, 60], [115, 50], [119, 43], [127, 41], [128, 35], [120, 30], [114, 30], [113, 38], [113, 46], [110, 55], [97, 54], [89, 50], [91, 38], [97, 28], [104, 25], [100, 15], [106, 11]] } },
	"flight-blank": { 7: { body: [[60, 130], [100, 130], [100, 190], [60, 190]] } },
	"flight-cheer": { 2: { boots: [[134, 194], [156, 194], [156, 220], [134, 220]] }, 4: { body: [[126, 120], [168, 120], [168, 175], [126, 175]] }, 5: { body: [[132, 116], [172, 116], [172, 169], [132, 169]] } },
	// Before it lights, the bulb he holds up is the colour of his housing.
	"flight-eureka": { 1: { props: disc(171.2, 130.4, 18) } },
	"flight-land": { 4: { body: [[60, 92], [74, 94], [82, 95.5], [88, 99], [90, 105], [88, 111], [84, 116], [80, 122], [60, 122]] } },
	"flight-hit": { 1: { boots: [[30, 88], [66, 88], [84, 98], [84, 134], [30, 134]] }, 3: { body: [[92, 160], [152, 160], [152, 222], [92, 222]] } },
	"head-astronomy": {
		1: { props: [[153, 170], [233, 136], [256, 139], [256, 205], [167, 205]] },
		2: { props: [[131, 165], [237, 138], [256, 138], [256, 205], [147, 205]] },
		3: { props: [[131, 165], [240, 138], [256, 138], [256, 205], [147, 205]] },
	},
	"head-connecting": { 5: { props: [[57, 177], [200, 177], [200, 205], [57, 205]] } },
};

/** The laurel in his history lessons sits on the head and is green, but the yellow green of leaves. */
const leafy = (r: number, g: number, b: number) => g > 40 && g > r * 1.08 && r > b * 1.45;

const add = (a: XY, b: XY, scale = 1): XY => [a[0] + b[0] * scale, a[1] + b[1] * scale];
const minus = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const dot = (a: XY, b: XY) => a[0] * b[0] + a[1] * b[1];
const size = (a: XY) => Math.hypot(a[0], a[1]);
const unit = (a: XY): XY => { const length = size(a) || 1; return [a[0] / length, a[1] / length]; };
const turn = (a: XY, degrees: number): XY => { const t = degrees * Math.PI / 180, c = Math.cos(t), s = Math.sin(t); return [a[0] * c - a[1] * s, a[0] * s + a[1] * c]; };
const round = (value: number, places = 1) => Number(value.toFixed(places));

/** Connected regions of a mask, largest first. */
function regions(mask: Uint8Array, width: number): number[][] {
	const seen = new Uint8Array(mask.length), found: number[][] = [];
	for (let start = 0; start < mask.length; start++) {
		if (!mask[start] || seen[start]) continue;
		const pixels = [start];
		seen[start] = 1;
		for (let next = 0; next < pixels.length; next++) {
			const i = pixels[next]!, x = i % width;
			for (const [j, inside] of [[i - 1, x > 0], [i + 1, x < width - 1], [i - width, i >= width], [i + width, i + width < mask.length]] as const) {
				if (inside && mask[j] && !seen[j]) { seen[j] = 1; pixels.push(j); }
			}
		}
		found.push(pixels);
	}
	return found.sort((a, b) => b.length - a.length);
}
const maskOf = (pixels: Iterable<number>, length: number) => { const mask = new Uint8Array(length); for (const i of pixels) mask[i] = 1; return mask; };
/** Grows a mask by `steps` pixels, into `into` only. */
function grow(mask: Uint8Array, steps: number, into?: Uint8Array): Uint8Array {
	let current = mask;
	for (let step = 0; step < steps; step++) {
		const next = current.slice();
		for (let i = 0; i < current.length; i++) {
			if (current[i] || (into && !into[i])) continue;
			const x = i % CELL;
			if ((x > 0 && current[i - 1]) || (x < CELL - 1 && current[i + 1]) || (i >= CELL && current[i - CELL]) || (i + CELL < current.length && current[i + CELL])) next[i] = 1;
		}
		current = next;
	}
	return current;
}
/** SAM stops a pixel short of the things he holds. Each pixel along their edge goes to the side whose colour it is nearer. */
function edged(mask: Uint8Array, pixels: Uint8ClampedArray, drawn: Uint8Array): Uint8Array {
	const wider = grow(mask, 1, drawn), next = mask.slice();
	for (let i = 0; i < AREA; i++) {
		if (mask[i] || !wider[i]) continue;
		const thing = [0, 0, 0, 0], him = [0, 0, 0, 0];
		for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
			const j = i + y * CELL + x;
			if (Math.abs(i % CELL + x - j % CELL) || j < 0 || j >= AREA || !drawn[j] || (wider[j] && !mask[j])) continue;
			const side = mask[j] ? thing : him;
			for (let c = 0; c < 3; c++) side[c]! += pixels[j * 4 + c]!;
			side[3]!++;
		}
		const off = (side: number[]) => [0, 1, 2].reduce((sum, c) => sum + (pixels[i * 4 + c]! - side[c]! / side[3]!) ** 2, 0);
		if (!him[3] || off(thing) <= off(him)) next[i] = 1;
	}
	return next;
}
/** Fills everything the outside cannot reach. */
function fillHoles(mask: Uint8Array): Uint8Array {
	const outside = regions(mask.map(value => (value ? 0 : 1)), CELL).filter(region => region.some(i => i < CELL || i >= AREA - CELL || i % CELL === 0 || i % CELL === CELL - 1));
	const filled = new Uint8Array(AREA).fill(1);
	for (const region of outside) for (const i of region) filled[i] = 0;
	return filled;
}
/** The middle of pixel `i` in a frame. */
const place = (i: number): XY => [i % CELL + 0.5, Math.floor(i / CELL) + 0.5];
const average = (points: XY[]): XY => [points.reduce((sum, point) => sum + point[0], 0) / points.length, points.reduce((sum, point) => sum + point[1], 0) / points.length];
const centre = (pixels: number[]) => average(pixels.map(place));

/** Whether a point is inside an outline. */
const within = ([x, y]: XY, outline: XY[] | undefined) => Boolean(outline) && outline!.reduce((inside, [ax, ay], index) => {
	const [bx, by] = outline![(index + 1) % outline!.length]!;
	return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !inside : inside;
}, false);

function hull(pixels: number[]): XY[] {
	const points = pixels.map(place).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const half = (input: XY[]) => {
		const chain: XY[] = [];
		for (const point of input) {
			while (chain.length > 1) {
				const a = chain.at(-2)!, b = chain.at(-1)!;
				if ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) > 0) break;
				chain.pop();
			}
			chain.push(point);
		}
		return chain.slice(0, -1);
	};
	return [...half(points), ...half(points.reverse())];
}

/** The four corners the rounded glass would have, clockwise from its top left, given roughly which way is up. */
function cornersOf(pixels: number[], up: XY): Corners | null {
	const outline = hull(pixels), middle = centre(pixels);
	if (outline.length < 4) return null;
	let best = { area: Infinity, up };
	for (let degrees = -44; degrees <= 44; degrees += 1) {
		const v = turn(unit(up), degrees), u: XY = [-v[1], v[0]];
		const across = outline.map(point => dot(point, u)), along = outline.map(point => dot(point, v));
		const area = (Math.max(...across) - Math.min(...across)) * (Math.max(...along) - Math.min(...along));
		// Of two boxes that fit alike, the one nearer the expected angle is his.
		if (area * (1 + Math.abs(degrees) / 400) < best.area) best = { area: area * (1 + Math.abs(degrees) / 400), up: v };
	}
	const edges = outline.map((from, index) => {
		const to = outline[(index + 1) % outline.length]!, along = minus(to, from), length = size(along);
		let normal: XY = unit([along[1], -along[0]]);
		const mid = add(from, along, 0.5);
		if (dot(normal, minus(mid, middle)) < 0) normal = [-normal[0], -normal[1]];
		return { mid, length, normal };
	}).filter(edge => edge.length > 0);
	const sides = [0, 90, 180, 270].map(degrees => {
		let normal = turn(best.up, degrees), point: XY = middle;
		for (const spread of [40, 24, 18]) {
			const mine = edges.filter(edge => dot(edge.normal, normal) > Math.cos(spread * Math.PI / 180));
			const total = mine.reduce((sum, edge) => sum + edge.length, 0);
			if (!total) break;
			normal = unit(mine.reduce((sum, edge) => add(sum, edge.normal, edge.length), [0, 0] as XY));
			point = mine.reduce((sum, edge) => add(sum, edge.mid, edge.length / total), [0, 0] as XY);
		}
		return { normal, offset: dot(normal, point) };
	});
	const meet = (a: (typeof sides)[number], b: (typeof sides)[number]): XY | null => {
		const cross = a.normal[0] * b.normal[1] - a.normal[1] * b.normal[0];
		return Math.abs(cross) < 0.3 ? null : [(a.offset * b.normal[1] - b.offset * a.normal[1]) / cross, (a.normal[0] * b.offset - b.normal[0] * a.offset) / cross];
	};
	const [top, right, bottom, left] = sides as [typeof sides[0], typeof sides[0], typeof sides[0], typeof sides[0]];
	const met = [meet(top, left), meet(top, right), meet(bottom, right), meet(bottom, left)];
	if (met.some(corner => !corner)) return null;
	const corners = met as Corners;
	// Something in front of the glass drags a corner out of place. Three good corners give the fourth, so take the
	// smallest shape that still covers what can be seen of the glass.
	const slip = size(add(minus(corners[0], corners[1]), minus(corners[2], corners[3]))) / Math.max(1, size(minus(corners[1], corners[0])));
	if (slip < 0.14) return corners;
	const covers = (shape: Corners) => {
		const inside = outline.filter(point => shape.every((from, index) => {
			const to = shape[(index + 1) % 4]!, along = unit(minus(to, from)), off = minus(point, from);
			return along[0] * off[1] - along[1] * off[0] > -3;
		}));
		return inside.length / outline.length;
	};
	const spread = (shape: Corners) => size(minus(shape[1], shape[0])) * size(minus(shape[3], shape[0]));
	return [0, 1, 2, 3].map(index => {
		const shape = corners.map((corner): XY => [...corner]) as Corners;
		shape[index] = add(minus(shape[(index + 1) % 4]!, shape[(index + 2) % 4]!), shape[(index + 3) % 4]!);
		return shape;
	}).filter(shape => covers(shape) > 0.9).sort((a, b) => spread(a) - spread(b))[0] ?? corners;
}

/** Where a point of the glass, 0–1 across and down, falls in the frame. */
const onGlass = ([tl, tr, br, bl]: Corners, u: number, v: number): XY => [
	(tl[0] * (1 - u) + tr[0] * u) * (1 - v) + (bl[0] * (1 - u) + br[0] * u) * v,
	(tl[1] * (1 - u) + tr[1] * u) * (1 - v) + (bl[1] * (1 - u) + br[1] * u) * v,
];

/** Flattens the glass and reads the drawn face from it: 1 for ink, 2 for the tongue, 3 for anything in front of the glass. */
function flatten(cell: Uint8ClampedArray, glass: Uint8Array, corners: Corners) {
	const face = new Uint8Array(FLAT.width * FLAT.height), colors = new Uint8ClampedArray(FLAT.width * FLAT.height * 3);
	for (let row = 0; row < FLAT.height; row++) for (let column = 0; column < FLAT.width; column++) {
		const [x, y] = onGlass(corners, (column + 0.5) / FLAT.width, (row + 0.5) / FLAT.height), i = row * FLAT.width + column;
		const x0 = Math.max(0, Math.min(CELL - 2, Math.floor(x - 0.5))), y0 = Math.max(0, Math.min(CELL - 2, Math.floor(y - 0.5)));
		const fx = Math.max(0, Math.min(1, x - 0.5 - x0)), fy = Math.max(0, Math.min(1, y - 0.5 - y0));
		for (let c = 0; c < 3; c++) {
			const at = (dx: number, dy: number) => cell[((y0 + dy) * CELL + x0 + dx) * 4 + c]!;
			colors[i * 3 + c] = (at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy;
		}
		const [r, g, b] = [colors[i * 3]!, colors[i * 3 + 1]!, colors[i * 3 + 2]!];
		if (!glass[Math.round(y - 0.5) * CELL + Math.round(x - 0.5)]) face[i] = 3;
		else if (r > 90 && r > g * 1.4) face[i] = 2;
		else if (Math.max(r, g, b) < 112) face[i] = 1;
	}
	return { face, colors };
}

/** Finds the two eyes and the mouth among the ink. */
function readFace(face: Uint8Array): Pick<Frame, "eyes" | "mouth"> {
	const { width, height } = FLAT;
	const shapes = regions(face.map(value => (value === 1 || value === 2 ? 1 : 0)), width).filter(pixels => pixels.length >= 14).map(pixels => {
		const xs = pixels.map(i => i % width), ys = pixels.map(i => Math.floor(i / width));
		const left = Math.min(...xs), right = Math.max(...xs) + 1, top = Math.min(...ys), bottom = Math.max(...ys) + 1;
		return { left, right, top, bottom, area: pixels.length, tongue: pixels.filter(i => face[i] === 2).length, x: (left + right) / 2, y: (top + bottom) / 2 };
	// The bezel's shadow and hands in front of the glass come in from its edge. So does an eye when his head is turned, but it is small.
	}).filter(shape => shape.top > 0 && shape.right - shape.left < width * 0.7 && (shape.left > 0 && shape.right < width || shape.bottom - shape.top < height * 0.3 && shape.right - shape.left < width * 0.3));
	const mark = (shape: (typeof shapes)[number]): Mark => ({ x: shape.x / width, y: shape.y / height, width: (shape.right - shape.left) / width, height: (shape.bottom - shape.top) / height });
	const upper = shapes.filter(shape => shape.y < height * 0.8 && !shape.tongue && shape.right - shape.left < width * 0.36);
	let pair: typeof shapes = [], score = -Infinity;
	for (const a of upper) for (const b of upper) {
		const gap = (b.x - a.x) / width, tilt = Math.abs(a.y - b.y) / height;
		if (gap < 0.3 || gap > 0.75 || tilt > 0.24) continue;
		const fit = Math.min(a.area, b.area) - tilt * 200 - Math.abs(gap - 0.5) * 80 - Math.abs((a.x + b.x) / 2 / width - 0.5) * 120;
		if (fit > score) { score = fit; pair = [a, b]; }
	}
	const lower = shapes.filter(shape => !pair.includes(shape) && shape.y > height * 0.42 && (!pair.length || shape.x > pair[0]!.x && shape.x < pair[1]!.x)).sort((a, b) => b.area - a.area)[0];
	return { eyes: pair.map(mark), mouth: lower ? mark(lower) : null };
}

async function loadMask(part: string, sheet: string): Promise<Uint8Array | null> {
	const path = join(MASKS, part, `${sheet}.png`);
	if (!existsSync(path)) return null;
	const { data, info } = await sharp(path).greyscale().raw().toBuffer({ resolveWithObject: true });
	return Uint8Array.from({ length: WIDTH * HEIGHT }, (_, i) => (data[i * info.channels]! > 127 ? 1 : 0));
}

const cut = (source: Uint8Array | null, frame: number) => {
	const cell = new Uint8Array(AREA), left = frame % 4 * CELL, top = Math.floor(frame / 4) * CELL;
	if (source) for (let y = 0; y < CELL; y++) cell.set(source.subarray((top + y) * WIDTH + left, (top + y) * WIDTH + left + CELL), y * CELL);
	return cell;
};

const rig: Record<string, Frame[]> = {};
mkdirSync(MAPS, { recursive: true });
if (checks) mkdirSync(checks, { recursive: true });
// Bodies come first, since a head sheet is read off its body.
const sheets = sheetNames().filter(sheet => !only || only.includes(sheet) || only.includes(sheet.replace("body-", "head-")) || only.includes(sheet.split("-")[0]!));

/** The antenna starts at the head and reaches well past it. A ball he is juggling does not start there, and a hand at his chin does not reach. */
function findAntenna(mask: Uint8Array, glass: number[], tumbling: boolean): number[] {
	const found = regions(mask, CELL).filter(region => region.length > 20);
	if (!glass.length) return found[0] ?? [];
	const middle = centre(glass), reach = Math.sqrt(glass.length) * 1.05;
	const spans = found.map(region => { const away = region.map(i => size(minus(place(i), middle))); return { region, from: Math.min(...away), to: Math.max(...away) }; });
	return spans.filter(({ region, to }) => to > reach && (tumbling || centre(region)[1] < middle[1])).sort((a, b) => a.from - b.from)[0]?.region ?? [];
}
/**
 * Whether a hat hides his antenna. It stands behind the lid and to his right, so it is out of sight when he turns that way,
 * and in a few frames it grows out of the lid itself. In every other view it is the nearer of the two, or clear of the hat.
 */
function underHat({ glass, hatch, tip, lean }: Frame, antenna: number[]): boolean {
	if (!glass || !hatch || !tip || !antenna.length) return false;
	const tall = size(minus(add(glass[0], glass[1]), add(glass[2], glass[3]))) / 2, points = antenna.map(place), away = points.map(point => size(minus(point, tip))), far = Math.max(...away);
	const from = (point: XY): XY => { const [x, y] = turn(minus(point, hatch), -lean); return [x / tall, -y / tall]; };
	const foot = from(average(points.filter((_, index) => away[index]! > far - 5))), face = from(onGlass(glass, 0.5, 0.5));
	return Math.abs(foot[0]) < 0.4 && foot[1] > -0.04 || face[0] < -0.1 && foot[1] > -0.2;
}
/** The sheets where he goes head over heels. In every other one his antenna is above his face. */
const TUMBLING = new Set(["body-falling", "body-flipping", "flight-hit"]);
/** In flight he looks both ways, so his antenna may lean either way. His head is up, but for the somersault when he is hit. */
const SOMERSAULT: Record<number, XY> = { 1: [1, 0], 2: [0, 1], 3: [-1, 0] };

/** The part map of his whole flight sheet, at the size the sheet is drawn. */
const flightMap = Buffer.alloc(WIDTH * CELL / 2 * FLIGHT_ROWS.length);

for (const sheet of sheets) {
	const inFlight = sheet.startsWith("flight-");
	const { data } = await (await openSheet(sheet)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const source: Pixels = { data: new Uint8ClampedArray(data), width: WIDTH, height: HEIGHT };
	const guess = guessParts(source, 4, 2);
	const [robots, screens, boots, antennas, props] = await Promise.all(["robot", "screen", "boots", "antenna", "props"].map(part => loadMask(part, sheet)));
	const map = new Uint8Array(WIDTH * HEIGHT), body = rig[sheet.replace("head-", "body-")], expressions = EXPRESSIONS[sheet] ?? HAPPY;
	const frames: Frame[] = [], flats: Uint8ClampedArray[] = [], wands: number[][] = [];
	for (let frame = 0; frame < 8; frame++) {
		const pixels = new Uint8ClampedArray(AREA * 4), left = frame % 4 * CELL, top = Math.floor(frame / 4) * CELL;
		const byHand = (BY_HAND[sheet] ?? BY_HAND[sheet.replace("head-", "body-")])?.[frame], outlines = TRACED[sheet]?.[frame] ?? (body && TRACED[sheet.replace("head-", "body-")]?.[frame]);
		const traced = outlines && body && !TRACED[sheet]?.[frame] ? Object.fromEntries(Object.entries(outlines).map(([part, outline]) => [part, outline.map(onHead)])) as typeof outlines : outlines;
		for (let y = 0; y < CELL; y++) pixels.set(source.data.subarray(((top + y) * WIDTH + left) * 4, ((top + y) * WIDTH + left + CELL) * 4), y * CELL * 4);
		const drawn = Uint8Array.from({ length: AREA }, (_, i) => (pixels[i * 4 + 3]! >= 8 ? 1 : 0));
		// Cutting the sheets out left pinholes in a few faces. They are part of him all the same.
		for (const gap of regions(drawn.map(value => (value ? 0 : 1)), CELL)) if (gap.length < 14) for (const i of gap) drawn[i] = 1;
		// SAM stops a pixel or two short of his outline. Along the outline the mask may grow; into a prop it may not.
		const rim = grow(drawn.map(value => (value ? 0 : 1)), 3).map((value, i) => value & drawn[i]!);
		const held = traced?.props ? Uint8Array.from({ length: AREA }, (_, i) => (within(place(i), traced.props) ? 1 : 0)) : edged(cut(props, frame), pixels, drawn);
		if (traced?.also) for (let i = 0; i < AREA; i++) if (within(place(i), traced.also)) held[i] = 1;
		// A light bulb goes on over his head in flight. Its edge is as pale as his housing, and belongs to the bulb.
		if (inFlight) {
			const pale = rim.map((value, i) => (value && pixels[i * 4 + 2]! > 60 && pixels[i * 4]! > pixels[i * 4 + 1]! ? 1 : 0));
			for (const [i, lit] of grow(cut(guess, frame).map(part => (part === PART.other ? 1 : 0)), 4, pale).entries()) if (lit) held[i] = 1;
			for (const speck of regions(drawn.map((value, i) => (value && !held[i] ? 1 : 0)), CELL)) if (speck.length < 4) for (const i of speck) held[i] = 1;
		}
		if (sheet === "body-history") {
			const above = cut(screens, frame).map((value, i) => (value || i >= 64 * CELL ? 0 : 1)), leaves = above.map((value, i) => (value && leafy(pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!) ? 1 : 0));
			for (const [i, leaf] of grow(leaves, 2, above).entries()) if (leaf) held[i] = 1;
		}
		const seen = cut(robots, frame).map((value, i) => value & drawn[i]!);
		const robot = (seen.some(Boolean) ? grow(grow(seen, 1, drawn), 3, rim) : drawn).map((value, i) => (held[i] ? 0 : value));
		const touches = (mask: Uint8Array) => (i: number) => Boolean(mask[i - 1] || mask[i + 1] || mask[i - CELL] || mask[i + CELL]);
		// Along his outline that leaves out a few pixels, which show as pale specks once the rest is painted. Where he holds
		// nothing a larger one is his too, unless it is green: sound comes to his ear in green rings.
		const ring = (speck: number[]) => speck.filter(i => pixels[i * 4 + 1]! > pixels[i * 4]! * 1.15).length > speck.length / 2;
		for (const speck of regions(drawn.map((value, i) => (value && !robot[i] && !held[i] ? 1 : 0)), CELL)) {
			if ((speck.length < 25 || !props && speck.length < 90 && !ring(speck)) && speck.some(touches(robot))) for (const i of speck) robot[i] = 1;
		}

		// What he holds up in front of his screen may cut it into pieces.
		const panes = regions(cut(screens, frame).map((value, i) => value & robot[i]!), CELL), found = panes.flatMap(pane => (pane === panes[0] || pane.length > 12 && size(minus(centre(pane), centre(panes[0]!))) < 45 ? pane : []));
		const green = regions(cut(guess, frame).map((value, i) => (value === PART.glass && robot[i] ? 1 : 0)), CELL)[0];
		let glass: Uint8Array = new Uint8Array(AREA);
		if (byHand?.glass !== null) {
			if (found.length > 350) glass = grow(fillHoles(maskOf(found, AREA)), 1, robot);
			else if (green && green.length > 350) glass = fillHoles(grow(maskOf(green, AREA), 2, robot));
		}
		// The mask takes in the black bezel. The part that lights up is the glass itself.
		const lit = glass.map((value, i) => (value && pixels[i * 4 + 1]! > 105 && pixels[i * 4 + 1]! > pixels[i * 4]! * 1.12 ? 1 : 0));
		const lights = regions(lit, CELL), glassPixels = regions(fillHoles(maskOf(lights[0] ?? [], AREA)), CELL)[0] ?? [];
		const middle = glassPixels.length > 250 ? centre(glassPixels) : null;
		// On a few sheets the mask took in his whole head, ears and all. There only the largest light is the screen.
		const cream = (i: number) => pixels[i * 4]! > 110 && pixels[i * 4]! > pixels[i * 4 + 1]! * 1.03 && pixels[i * 4 + 1]! > Math.max(pixels[i * 4]! * 0.55, pixels[i * 4 + 2]! * 1.03);
		const pale = (i: number) => Math.min(pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!) > 170;
		const housing = glass.filter((value, i) => value && cream(i)).length;
		const placed = body ? byHand?.glass?.map(onHead) : byHand?.glass, near = placed ? lights.filter(light => within(centre(light), placed)) : lights;
		const screen = housing > glass.filter(Boolean).length * 0.12 ? near.slice(0, 1) : near.filter(light => light.length > 12);
		// Around the light goes the bezel. Within it go his eyes and his mouth, which in a wide yawn is open to the edge.
		const shown = screen.flat(), dim = glass.map((value, i) => (value && !cream(i) && !pale(i) ? 1 : 0)), around = shown.length ? hull(shown) : [];
		glass = fillHoles(grow(fillHoles(maskOf(shown, AREA)), 7, dim).map((value, i) => (value || dim[i] && within(place(i), around) ? 1 : 0)));

		// "Boots" sometimes takes in his hips, which are smaller and nearer the head. Black joints part them from the boots.
		const uppers = regions(cut(boots, frame).map((value, i) => value & robot[i]! & (Math.max(pixels[i * 4]!, pixels[i * 4 + 1]!) > 84 ? 1 : 0)), CELL).filter(region => region.length > 40);
		const reach = (region: number[]) => (middle ? size(minus(centre(region), middle)) : 1);
		const farthest = Math.max(...uppers.map(reach));
		const boot = maskOf(uppers.filter(region => region.length > uppers[0]!.length * 0.5 || reach(region) > farthest * 0.86).flat(), AREA);
		// The mask can miss the shine on a toe or the strip along a seam.
		for (const patch of regions(robot.map((value, i) => value & (glass[i] || boot[i] || Math.max(pixels[i * 4]!, pixels[i * 4 + 1]!) <= 84 ? 0 : 1)), CELL)) if (patch.length < 60 && patch.some(touches(boot))) for (const i of patch) boot[i] = 1;
		if (traced) for (let i = 0; i < AREA; i++) { if (within(place(i), traced.boots)) boot[i] = robot[i]!; else if (within(place(i), traced.body)) boot[i] = 0; }

		// He is cream, green and black. Gold, wood and red pencils are things he holds, and so is what little of them is paler.
		const warmth = (i: number) => (robot[i] && !glass[i] && pixels[i * 4]! > 100 && pixels[i * 4]! >= pixels[i * 4 + 1]! ? 1 - Math.min(pixels[i * 4 + 1]!, pixels[i * 4 + 2]!) / pixels[i * 4]! : 0);
		const warm = Uint8Array.from({ length: AREA }, (_, i) => warmth(i) * 100), hot = regions(warm.map(value => (value > 62 ? 1 : 0)), CELL).filter(region => region.length > 11);
		const foreign = grow(maskOf(hot.flat(), AREA), 3, warm.map(value => (value > 42 ? 1 : 0)));

		const wand = findAntenna(cut(antennas, frame), middle ? glassPixels : [], TUMBLING.has(sheet.replace("head-", "body-")));
		// It is black, but for the shine on the ball. Whatever is pale at its foot is his head.
		const black = grow(maskOf(wand, AREA), 1, robot).map((value, i) => (value && Math.max(pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!) < 110 ? 1 : 0));
		wands.push([...fillHoles(black).entries()].flatMap(([i, on]) => (on ? [i] : [])));

		const whole = body && enlarged(body[frame]!), measured: Frame = { glass: null, hatch: null, lean: 0, tip: null, eyes: [], mouth: null };
		if (middle && !whole) {
			const far = wand.map(place).sort((a, b) => size(minus(b, middle)) - size(minus(a, middle)))[0];
			if (far) measured.tip = average(wand.map(place).filter(point => size(minus(point, far)) < 9));
			// The antenna leans out about 40 degrees to the left of up. Without it, his feet are down.
			const up = inFlight ? (sheet === "flight-hit" && SOMERSAULT[frame] || [0, -1]) as XY : far ? unit(turn(minus(far, middle), 40)) : sheet.startsWith("body-") ? unit(minus(middle, centre(regions(robot, CELL)[0]!))) : [0, -1] as XY;
			measured.glass = byHand?.glass ?? cornersOf(glassPixels, up);
		}
		// The masks stop a little short where he holds something up in front of the glass, and leave its light on that thing's edge.
		// They may also leave his tongue, the one red thing on the glass, or a sliver of ink with the bezel or with what he holds.
		const corners = whole ? whole.glass : measured.glass;
		if (corners) {
			const middleOfGlass = onGlass(corners, 0.5, 0.5), inside = (i: number) => { const off = minus(place(i), middleOfGlass); return within(add(middleOfGlass, off, 1 - 3 / Math.max(3, size(off))), corners); };
			const claim = (patch: Iterable<number>) => { for (const i of patch) { robot[i] = glass[i] = 1; foreign[i] = 0; } };
			const color = (i: number) => [pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!] as const;
			const green = drawn.map((value, i) => { const [r, g, b] = color(i); return value && g > 60 && g > Math.max(r, b) * 1.12 && !leafy(r, g, b) && inside(i) ? 1 : 0; });
			// The muzzle he flies with is as green as the glass, and there he holds nothing else.
			if (!inFlight) claim([...grow(glass, 3, green).entries()].flatMap(([i, on]) => (on && !glass[i] ? [i] : [])));
			const red = (i: number) => { const [r, g] = color(i); return drawn[i]! && r > 90 && r > g * 2.2; }, ink = (i: number) => robot[i]! && !foreign[i] && !cream(i) && !pale(i);
			for (const [which, most] of [[red, Infinity], [ink, 40]] as const) for (const patch of regions(glass.map((value, i) => (!value && which(i) ? 1 : 0)), CELL)) {
				if (patch.length < most && patch.some(touches(glass)) && patch.every(inside)) claim(patch);
			}
		}
		if (traced?.body) for (let i = 0; i < AREA; i++) if (within(place(i), traced.body)) glass[i] = 0;
		const value = (i: number) => (!robot[i] || foreign[i] ? PART.other : glass[i] ? PART.glass : boot[i] ? PART.boots : PART.body);
		for (let i = 0; i < AREA; i++) map[(top + Math.floor(i / CELL)) * WIDTH + left + i % CELL] = value(i);

		if (whole) {
			frames.push(whole);
			flats.push(whole.glass ? flatten(pixels, glass, whole.glass).colors : new Uint8ClampedArray(FLAT.width * FLAT.height * 3));
			continue;
		}
		if (measured.glass) {
			const [tl, tr, br, bl] = measured.glass, centreOfGlass = onGlass(measured.glass, 0.5, 0.5);
			const rise = add(minus(tl, bl), minus(tr, br), 1).map(value => value / 2) as XY, tall = size(rise), up = unit(rise), across: XY = [-up[1], up[0]];
			const upright = Math.atan2(up[0], -up[1]) * 180 / Math.PI;
			// The hatch is the flat dark lid on top of the head: above the bezel, off the antenna and clear of the hands.
			const lid = new Uint8Array(AREA), thick = grow(maskOf(wand, AREA), 2), him = maskOf(regions(robot, CELL)[0] ?? [], AREA);
			for (let i = 0; i < AREA; i++) {
				if (!him[i] || glass[i] || thick[i]) continue;
				const at = minus(place(i), centreOfGlass), u = dot(at, across) / tall, v = dot(at, up) / tall;
				if (Math.abs(u) > 1.15 || v < 0.64 || v > 1.7) continue;
				const [r, g, b] = [pixels[i * 4]!, pixels[i * 4 + 1]!, pixels[i * 4 + 2]!], max = Math.max(r, g, b);
				if (max < 100 && max - Math.min(r, g, b) < 34) lid[i] = 1;
			}
			const best = regions(lid, CELL).filter(region => region.length > 18).map(region => {
				const at = minus(centre(region), centreOfGlass);
				return { region, worth: region.length - Math.abs(dot(at, across) / tall) * 60 - Math.max(0, dot(at, up) / tall - 0.9) * 40 };
			}).sort((a, b) => b.worth - a.worth)[0];
			measured.lean = upright;
			if (best) {
				const points = best.region.map(place), at = average(points);
				measured.hatch = at;
				// Seen from the side the glass leans more than the head does, and the lid's long axis tells the truth.
				let xx = 0, xy = 0, yy = 0;
				for (const point of points) { const [dx, dy] = minus(point, at); xx += dx * dx; xy += dx * dy; yy += dy * dy; }
				const spread = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy), long = (xx + yy + spread) / 2, short = (xx + yy - spread) / 2;
				const axis = Math.atan2(2 * xy, xx - yy) / 2 * 180 / Math.PI, off = ((axis - upright + 90) % 180 + 180) % 180 - 90;
				if (long > short * 4 && Math.abs(off) < 24) measured.lean = upright + off;
			}
			const flat = flatten(pixels, glass, measured.glass);
			if (!"-.".includes(expressions[frame]!)) Object.assign(measured, readFace(flat.face));
			flats.push(flat.colors);
		} else flats.push(new Uint8ClampedArray(FLAT.width * FLAT.height * 3));
		frames.push({ ...measured, ...byHand });
	}
	// A hand or a book over the hatch leaves a gap. The nearest frame knows where it sits on the head.
	for (const [index, frame] of frames.entries()) {
		if (frame.hatch || !frame.glass || BY_HAND[sheet]?.[index]?.hatch === null) continue;
		const from = frames.map((other, at) => ({ other, far: Math.abs(at - index) })).filter(({ other }) => other.hatch && other.glass).sort((a, b) => a.far - b.far)[0]?.other;
		const up = (glass: Corners) => add(minus(glass[0], glass[3]), minus(glass[1], glass[2])).map(value => value / 2) as XY;
		const mine = up(frame.glass), at = onGlass(frame.glass, 0.5, 0.5), side: XY = [-mine[1], mine[0]];
		let where: XY = [-0.1, 0.8];
		if (from) { const theirs = up(from.glass!), offset = minus(from.hatch!, onGlass(from.glass!, 0.5, 0.5)); where = [dot(offset, [-theirs[1], theirs[0]]) / dot(theirs, theirs), dot(offset, theirs) / dot(theirs, theirs)]; }
		frame.hatch = add(add(at, side, where[0]), mine, where[1]);
	}
	// What is not to be painted stands in front of whatever he wears, and so does his antenna unless a hat would hide it.
	for (const [index, frame] of frames.entries()) if (!underHat(frame, wands[index]!)) {
		for (const i of wands[index]!) map[(Math.floor(index / 4) * CELL + Math.floor(i / CELL)) * WIDTH + index % 4 * CELL + i % CELL] = PART.other;
	}
	rig[sheet] = frames;
	// One pixel of the map speaks for four of the art. Those that are drawn decide, or his outline would be left unpainted.
	// The glass wins a tie: its paint leaves the bezel and whatever stands before it alone, and theirs would not do as much for its light.
	const small = Buffer.alloc(WIDTH / 2 * HEIGHT / 2);
	for (let y = 0; y < HEIGHT / 2; y++) for (let x = 0; x < WIDTH / 2; x++) {
		const votes = [0, 0, 0, 0];
		for (const i of [0, 1, WIDTH, WIDTH + 1]) { const at = y * 2 * WIDTH + x * 2 + i; votes[map[at]!]! += source.data[at * 4 + 3]!; }
		const most = Math.max(...votes);
		small[y * WIDTH / 2 + x] = (most > 0 && votes[PART.glass] === most ? PART.glass : votes.indexOf(most)) * 85;
	}
	// A flight row was read as two lines of four frames. In its own sheet all eight stand in one.
	if (inFlight) for (let y = 0; y < HEIGHT / 2; y++) small.copy(flightMap, (FLIGHT_ROWS.indexOf(sheet) * CELL / 2 + y % (CELL / 2)) * WIDTH + (y < CELL / 2 ? 0 : WIDTH / 2), y * WIDTH / 2, (y + 1) * WIDTH / 2);
	else await sharp(small, { raw: { width: WIDTH / 2, height: HEIGHT / 2, channels: 1 } }).webp({ lossless: true, effort: 6 }).toFile(join(MAPS, `${sheet}.webp`));
	if (checks) await drawCheck(sheet, source, map, frames, flats, checks);
	const count = (test: (frame: Frame, index: number) => unknown) => frames.filter(test).length;
	const faces = [...expressions].filter(code => !"-.".includes(code)).length;
	console.log(`${sheet}: glass ${count(f => f.glass)}, hatch ${count(f => f.hatch)}, tip ${count(f => f.tip)}, eyes ${count(f => f.eyes.length === 2)}/${faces}, mouth ${count(f => f.mouth)}/${faces}, lean ${frames.map(f => Math.round(f.lean)).join(" ")}`);
}

/** Draws what was measured over a sheet: glass in magenta, face in white, hatch and lean in yellow, antenna in cyan, props in red and boots in blue. */
async function drawCheck(sheet: string, source: Pixels, map: Uint8Array, frames: Frame[], flats: Uint8ClampedArray[], out: string) {
	const marks = frames.map((frame, index) => {
		const dx = index % 4 * CELL, dy = Math.floor(index / 4) * CELL, move = ([x, y]: XY) => `${round(x + dx)},${round(y + dy)}`;
		const spot = (point: XY | null, color: string) => (point ? `<circle cx="${point[0] + dx}" cy="${point[1] + dy}" r="3.5" fill="${color}"/>` : "");
		const glass = frame.glass, box = glass ? [...frame.eyes, ...(frame.mouth ? [frame.mouth] : [])].map(({ x, y, width, height }) =>
			`<polygon points="${[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => move(onGlass(glass, x + u! * width / 2, y + v! * height / 2))).join(" ")}" fill="none" stroke="#fff"/>`).join("") : "";
		const post = frame.hatch ? `<path d="M${move(frame.hatch)}L${move(add(frame.hatch, turn([0, -1], frame.lean), 26))}" stroke="#ff0" stroke-width="2"/>` : "";
		return `${glass ? `<polygon points="${glass.map(move).join(" ")}" fill="none" stroke="#f0f" stroke-width="1.5"/>${spot(glass[0], "#f0f")}` : ""}${box}${post}${spot(frame.hatch, "#ff0")}${spot(frame.tip, "#0ff")}`;
	}).join("");
	const tint = Buffer.alloc(WIDTH * HEIGHT * 4), tints = [[230, 40, 40, 120], [0, 0, 0, 0], [40, 110, 255, 120], [255, 220, 0, 40]];
	for (let i = 0; i < map.length; i++) if (source.data[i * 4 + 3]! >= 8) tint.set(tints[map[i]!]!, i * 4);
	await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: "#8c9db5" } })
		.composite([{ input: await (await openSheet(sheet)).png().toBuffer() }, { input: tint, raw: { width: WIDTH, height: HEIGHT, channels: 4 } }, { input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">${marks}</svg>`) }])
		.png().toFile(join(out, `${sheet}.png`));
	await sharp({ create: { width: FLAT.width * 8, height: FLAT.height, channels: 3, background: "#000" } })
		.composite(flats.map((flat, index) => ({ input: Buffer.from(flat.buffer), raw: { width: FLAT.width, height: FLAT.height, channels: 3 as const }, left: index * FLAT.width, top: 0 }))).png().toFile(join(out, `face-${sheet}.png`));
}

// Packed as plain numbers, since every surface that shows a painted bot loads this: tenths of a pixel for places in the
// frame, whole degrees for the lean and hundredths of the glass for the face.
const tenths = (point: XY | null) => (point ? point.map(value => Math.round(value * 10)) : 0);
const hundredths = (mark: Mark | null | undefined) => (mark ? [mark.x, mark.y, mark.width, mark.height].map(value => Math.round(value * 100)) : 0);
const expressionsOf = (sheet: string) => EXPRESSIONS[sheet.replace("head-", "body-")] ?? HAPPY;
const pack = (frames: Frame[]) => frames.map(({ glass, hatch, lean, tip, eyes, mouth }) =>
	[glass ? glass.flat().map(value => Math.round(value * 10)) : 0, tenths(hatch), Math.round(lean), tenths(tip), hundredths(eyes[0]), hundredths(eyes[1]), hundredths(mouth)]);
const flown = sheets.includes(FLIGHT_ROWS[0]!);
if (flown) await sharp(flightMap, { raw: { width: WIDTH, height: CELL / 2 * FLIGHT_ROWS.length, channels: 1 } }).webp({ lossless: true, effort: 6 }).toFile(join(MAPS, "flight.webp"));
// Without his flight sheet at hand, what was last measured on it stands. The file is read as late as this so that runs with
// different sheets can go side by side.
const last = JSON.parse(readFileSync(RIG, "utf8")), packed: Record<string, unknown> = only ? last : { flight: last.flight };
for (const sheet of sheets) if (!sheet.startsWith("flight-")) packed[sheet] = [expressionsOf(sheet), ...pack(rig[sheet]!)];
if (flown) packed.flight = [FLIGHT_ROWS.map(expressionsOf).join(""), ...FLIGHT_ROWS.flatMap(row => pack(rig[row]!))];
writeFileSync(RIG, `{\n${Object.keys(packed).sort().map(sheet => `\t${JSON.stringify(sheet)}: ${JSON.stringify(packed[sheet])}`).join(",\n")}\n}\n`);
