/**
 * The Keating brand mark as geometry: the single source every terminal logo is
 * rasterised from. Nothing here knows about cells, glyphs or colour.
 *
 * The outlines were traced once from `web/public/brand/logo-lockup-hd.png` and
 * then squared up by hand (straight edges, true arcs), in a design space of
 * `LOCKUP_WIDTH` x `LOCKUP_HEIGHT` units with the origin at the top-left and y
 * running down. The lockup is the two green forms that leave a K in the paper
 * between them, plus the KEATING wordmark set in the gap where the arms meet.
 */

export type Point = readonly [x: number, y: number];

/** One closed contour. Contours of a shape combine by the even-odd rule. */
export type Contour = readonly Point[];

/** A filled form: an outer contour and any counters cut out of it. */
export interface Shape {
  readonly id: string;
  readonly contours: readonly Contour[];
}

export const LOCKUP_WIDTH = 1638;
export const LOCKUP_HEIGHT = 872;

/** A path vertex, optionally rounded with a circular arc of radius `r`. */
type Vertex = readonly [x: number, y: number, r?: number];

/** Longest chord, in design units, used when an arc is flattened; under two samples at the largest size drawn. */
const ARC_CHORD = 18;

/**
 * Flatten a path whose corners may be rounded. Each rounded vertex is replaced
 * by the arc tangent to both edges; the radius shrinks when an edge is too
 * short to hold it.
 */
export function roundedContour(vertices: readonly Vertex[]): Contour {
  const points: Point[] = [];
  const count = vertices.length;
  for (let index = 0; index < count; index += 1) {
    const [x, y, radius = 0] = vertices[index]!;
    const [px, py] = vertices[(index + count - 1) % count]!;
    const [nx, ny] = vertices[(index + 1) % count]!;
    const inLength = Math.hypot(x - px, y - py);
    const outLength = Math.hypot(nx - x, ny - y);
    if (radius <= 0 || inLength === 0 || outLength === 0) {
      points.push([x, y]);
      continue;
    }
    const inX = (x - px) / inLength;
    const inY = (y - py) / inLength;
    const outX = (nx - x) / outLength;
    const outY = (ny - y) / outLength;
    const turn = Math.acos(Math.max(-1, Math.min(1, (inX * outX) + (inY * outY))));
    if (turn < 1e-3) {
      points.push([x, y]);
      continue;
    }
    // Distance from the corner to each tangent point, capped by half an edge.
    const reach = Math.min(radius * Math.tan(turn / 2), inLength / 2, outLength / 2);
    const fitted = reach / Math.tan(turn / 2);
    const startX = x - (inX * reach);
    const startY = y - (inY * reach);
    const cross = (inX * outY) - (inY * outX);
    const side = cross >= 0 ? 1 : -1;
    const centreX = startX - (inY * fitted * side);
    const centreY = startY + (inX * fitted * side);
    const from = Math.atan2(startY - centreY, startX - centreX);
    const steps = Math.max(2, Math.ceil((fitted * turn) / ARC_CHORD));
    for (let step = 0; step <= steps; step += 1) {
      const angle = from + (side * turn * step) / steps;
      points.push([centreX + (Math.cos(angle) * fitted), centreY + (Math.sin(angle) * fitted)]);
    }
  }
  return points;
}

/** The frame around the stem and the upper arm with its speed slit. */
const UPPER_FORM: Shape = {
  id: "upper",
  contours: [roundedContour([
    [0, 0, 44], [636, 0, 38], [636, 227], [1198, 0], [1638, 0, 44], [1638, 322, 12],
    [1024, 322, 6], [1304, 163], [1135, 163], [466, 410], [316, 410, 24],
    [316, 57, 14], [54, 57, 14], [54, 822, 14], [316, 822, 14], [316, 489, 20],
    [565, 674, 18], [620, 872, 30], [0, 872, 44],
  ])],
};

/** The lower arm with its speed slit. */
const LOWER_FORM: Shape = {
  id: "lower",
  contours: [roundedContour([
    [422, 474, 6], [718, 474, 4], [1178, 721, 6], [1386, 721, 3], [1030, 517, 8],
    [1638, 517, 2], [1638, 872, 44], [1053, 872, 6], [422, 484, 6],
  ])],
};

/**
 * The letters stand further apart than on the brand sheet, spreading to the
 * left into the paper between the arms. A terminal gives them eight to twenty
 * samples of height, each wider than the sheet's spaces, and E and A or T and I
 * would run together. For the same reason the bar of the T is shorter and the
 * G opens wider: as high as its strokes are thick, or it would be an O.
 */
const WORDMARK_LETTERS: readonly Shape[] = [
  { id: "K", contours: [[[864, 359], [901, 359], [901, 402], [941, 359], [979, 359], [936, 412], [980, 478], [942, 478], [911, 438], [901, 447], [901, 478], [864, 478]]] },
  { id: "E", contours: [[[994, 359], [1088, 359], [1088, 390], [1030, 390], [1030, 404], [1080, 404], [1080, 432], [1030, 432], [1030, 447], [1089, 447], [1089, 478], [994, 478]]] },
  { id: "A", contours: [
    [[1157, 359], [1187, 359], [1239, 478], [1203, 478], [1193, 455], [1150, 455], [1141, 478], [1105, 478]],
    [[1172, 404], [1162, 427], [1181, 427]],
  ] },
  { id: "T", contours: [[[1229, 359], [1323, 359], [1323, 390], [1292, 390], [1292, 478], [1260, 478], [1260, 390], [1229, 390]]] },
  { id: "I", contours: [[[1339, 359], [1376, 359], [1376, 478], [1339, 478]]] },
  { id: "N", contours: [[[1392, 359], [1425, 359], [1468, 414], [1468, 359], [1505, 359], [1505, 478], [1472, 478], [1429, 423], [1429, 478], [1392, 478]]] },
  { id: "G", contours: [[
    [1581, 357], [1609, 360], [1627, 369], [1636, 380], [1636, 389], [1583, 389], [1569, 394], [1559, 407],
    [1558, 426], [1561, 434], [1569, 443], [1582, 448], [1590, 448], [1590, 424], [1636, 424], [1636, 463],
    [1619, 474], [1601, 479], [1572, 479], [1550, 471], [1532, 455], [1524, 441], [1521, 428], [1523, 400],
    [1533, 381], [1552, 365], [1564, 360],
  ]] },
];

/** Tops and feet of the letters. */
export const LETTER_LINES = { top: 359, foot: 478 } as const;

/** Design-space rectangle a logo variant occupies. */
export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * lockup:   both forms and the wordmark, as on the brand sheet.
 * mark:     the monogram alone.
 * wordmark: the letters alone.
 */
export type LogoVariant = "lockup" | "mark" | "wordmark";

export interface LogoArtwork {
  /** The forms of the K, then the letters. The rasteriser clips them to `bounds`. */
  readonly forms: readonly Shape[];
  /** How many of `forms` make the K; the rest spell KEATING. */
  readonly markForms: number;
  readonly bounds: Bounds;
}

const LOCKUP_BOUNDS: Bounds = { x: 0, y: 0, width: LOCKUP_WIDTH, height: LOCKUP_HEIGHT };

/** The monogram is the lockup's left square: the arms run off its right edge. */
const MARK_BOUNDS: Bounds = { x: 0, y: 0, width: LOCKUP_HEIGHT, height: LOCKUP_HEIGHT };

/** The letters alone, with a little paper around them. */
const WORDMARK_BOUNDS: Bounds = { x: 856, y: 349, width: 788, height: 138 };

const ARTWORK: Readonly<Record<LogoVariant, LogoArtwork>> = {
  lockup: { forms: [UPPER_FORM, LOWER_FORM, ...WORDMARK_LETTERS], markForms: 2, bounds: LOCKUP_BOUNDS },
  mark: { forms: [UPPER_FORM, LOWER_FORM], markForms: 2, bounds: MARK_BOUNDS },
  wordmark: { forms: WORDMARK_LETTERS, markForms: 0, bounds: WORDMARK_BOUNDS },
};

export function logoArtwork(variant: LogoVariant): LogoArtwork {
  return ARTWORK[variant];
}

/** Width over height of a variant, in design units. */
export function logoAspect(variant: LogoVariant): number {
  const { bounds } = ARTWORK[variant];
  return bounds.width / bounds.height;
}
