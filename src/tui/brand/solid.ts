/**
 * The brand mark as a solid: the two forms extruded, turned about the vertical
 * axis and drawn in perspective by a small software rasteriser. At zero yaw the
 * front face lands on exactly the samples the flat logo inks, so a turn can
 * settle into the flat mark without a seam. No GPU and no renderer: the result
 * is a grid of light values like any other.
 */
import { LIGHT } from "../motion/frame.js";
import { createGrid, scanContours, type SampleGrid } from "./raster.js";
import { logoArtwork, type Contour, type LogoVariant, type Point } from "./shape.js";

export interface SolidView {
  /** Rotation about the vertical axis in radians; positive turns the right edge away. */
  readonly yaw: number;
  /** Extrusion depth as a fraction of the mark's height. */
  readonly depth?: number;
  /** Camera distance as a multiple of the mark's width; larger is flatter. */
  readonly distance?: number;
}

type Vec3 = readonly [number, number, number];

/** Towards the lamp: over the viewer's left shoulder. */
const LAMP: Vec3 = normalize([-0.55, -0.6, 0.6]);
/** The yaw at which the face throws the lamp straight back at the viewer. */
const FLASH_YAW = -0.42;
const FLASH_WIDTH = 0.2;
const WALL_AMBIENT = 0.14;
const WALL_DIFFUSE = 0.42;

function normalize([x, y, z]: Vec3): Vec3 {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [(a[1] * b[2]) - (a[2] * b[1]), (a[2] * b[0]) - (a[0] * b[2]), (a[0] * b[1]) - (a[1] * b[0])];
}

function dot(a: Vec3, b: Vec3): number {
  return (a[0] * b[0]) + (a[1] * b[1]) + (a[2] * b[2]);
}

/** Light on the front or back face: its resting ink, dimmer as it turns away, flashing past the lamp. */
export function faceLight(yaw: number): number {
  const facing = Math.abs(Math.cos(yaw));
  const offFlash = Math.atan2(Math.sin(yaw - FLASH_YAW), Math.cos(yaw - FLASH_YAW));
  const flash = Math.exp(-((offFlash / FLASH_WIDTH) ** 2));
  return Math.min(LIGHT.hot, (LIGHT.rest * (0.62 + (0.38 * facing))) + (0.18 * flash));
}

/**
 * Draw the mark of `variant` as a solid on a `width` x `height` sample grid.
 * Each sample holds the light of whichever face the eye meets first, or 0.
 */
export function renderSolid(variant: LogoVariant, width: number, height: number, view: SolidView): SampleGrid {
  const grid = createGrid(width, height);
  const { bounds, forms, markForms } = logoArtwork(variant);
  if (grid.width === 0 || grid.height === 0 || markForms === 0) return grid;
  const depth = (view.depth ?? 0.16) * bounds.height;
  const camera = (view.distance ?? 2.4) * bounds.width;
  const centreX = bounds.x + (bounds.width / 2);
  const centreY = bounds.y + (bounds.height / 2);
  const cos = Math.cos(view.yaw);
  const sin = Math.sin(view.yaw);
  const scaleX = grid.width / bounds.width;
  const scaleY = grid.height / bounds.height;
  const middleX = grid.width / 2;
  const middleY = grid.height / 2;
  const eye: Vec3 = [0, 0, camera];

  /** Design point at extrusion offset `z` (0 front, -depth back) into view space. */
  const place = ([x, y]: Point, z: number): Vec3 => {
    const localX = x - centreX;
    const localZ = z + (depth / 2);
    return [(localX * cos) + (localZ * sin), y - centreY, (localZ * cos) - (localX * sin) - (depth / 2)];
  };
  const project = ([x, y, z]: Vec3): Point => {
    const scale = camera / (camera - z);
    return [middleX + (x * scale * scaleX), middleY + (y * scale * scaleY)];
  };

  const nearest = new Float32Array(grid.data.length).fill(Infinity);
  /** Paint one planar face, keeping for each sample whichever face the eye meets first. */
  const paint = (normal: Vec3, onPlane: Vec3, contours: readonly Contour[], light: number) => {
    const fromEye = dot(normal, onPlane) - dot(normal, eye);
    scanContours(contours, grid.width, grid.height, (y, coverage) => {
      const rayY = (y + 0.5 - middleY) / scaleY;
      for (let x = 0; x < grid.width; x += 1) {
        if (coverage[x]! < 0.5) continue;
        const along = dot(normal, [(x + 0.5 - middleX) / scaleX, rayY, -camera]);
        if (Math.abs(along) < 1e-9) continue;
        const distance = fromEye / along;
        const index = (y * grid.width) + x;
        if (distance >= nearest[index]!) continue;
        nearest[index] = distance;
        grid.data[index] = light;
      }
    });
  };

  // Seen square-on, the walls hide behind the front face: skip them.
  const turned = Math.abs(sin) > 1e-6;
  const facesUs = cos >= 0;
  const faceZ = facesUs ? 0 : -depth;
  const light = turned ? faceLight(view.yaw) : LIGHT.rest;
  for (const shape of forms.slice(0, markForms)) {
    for (const contour of turned ? shape.contours : []) {
      for (let index = 0; index < contour.length; index += 1) {
        const from = contour[index]!;
        const to = contour[(index + 1) % contour.length]!;
        const quad = [place(from, 0), place(to, 0), place(to, -depth), place(from, -depth)] as const;
        let normal = normalize(cross(subtract(quad[1], quad[0]), subtract(quad[3], quad[0])));
        // Light the side that faces the viewer; the far side is never seen.
        if (dot(normal, subtract(eye, quad[0])) < 0) normal = [-normal[0], -normal[1], -normal[2]];
        paint(normal, quad[0], [quad.map(project)], WALL_AMBIENT + (WALL_DIFFUSE * Math.max(0, dot(normal, LAMP))));
      }
    }
    const face = shape.contours.map((contour) => contour.map((point) => project(place(point, faceZ))));
    paint([sin, 0, cos], place(shape.contours[0]![0]!, faceZ), face, light);
  }
  if (turned) closePinholes(grid);
  return grid;
}

/** Two faces can each cover less than half of the sample on their shared edge. Take the light of its neighbours. */
function closePinholes({ width, height, data }: SampleGrid): void {
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = (y * width) + x;
      if (data[index]! > 0) continue;
      const around = [data[index - 1]!, data[index + 1]!, data[index - width]!, data[index + width]!];
      const lit = around.filter((light) => light > 0);
      if (lit.length >= 3) data[index] = Math.min(...lit);
    }
  }
}
