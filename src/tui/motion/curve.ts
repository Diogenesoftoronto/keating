/** Timing arithmetic shared by every animation. Pure and allocation-free. */

export function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

export function lerp(from: number, to: number, amount: number): number {
  return from + ((to - from) * amount);
}

/** Position of `elapsed` inside the stage that starts at `start` and lasts `duration`, 0 to 1. */
export function stage(elapsed: number, start: number, duration: number): number {
  return duration <= 0 ? (elapsed >= start ? 1 : 0) : clamp01((elapsed - start) / duration);
}

export function easeOut(amount: number): number {
  return 1 - ((1 - clamp01(amount)) ** 3);
}

export function easeInOut(amount: number): number {
  const t = clamp01(amount);
  return t * t * (3 - (2 * t));
}

/** Phosphor decay: 1 at the strike, halving every `halfLife`, 0 before it. */
export function decay(sinceStrike: number, halfLife: number): number {
  return sinceStrike < 0 ? 0 : 2 ** (-sinceStrike / halfLife);
}

/** Repeatable noise in [0, 1) for a cell. Frames must not call `Math.random`. */
export function speckle(x: number, y: number, seed = 0): number {
  let hash = Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1) ^ Math.imul(seed + 1, 0x9e3779b1);
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x1_0000_0000;
}
