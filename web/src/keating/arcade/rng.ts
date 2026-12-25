/* Seeded randomness for the arcade's rules. The same seed always deals the same game, so a session can
 * be replayed in a test and a bug report can name the run it happened in. */

export type Rng = () => number;

/** mulberry32: a 32-bit generator that is small, fast and even enough for dealing cards and shuffling steps. */
export function createRng(seed: number): Rng {
  let state = (Math.floor(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** An independent stream for one round of a session: rounds dealt later never change the ones before. */
export function roundRng(seed: number, round: number): Rng {
  return createRng(Math.imul((Math.floor(seed) >>> 0) ^ 0x85ebca6b, 0xc2b2ae35) + Math.imul(round + 1, 0x27d4eb2f));
}

export function randomInt(rng: Rng, below: number): number {
  return Math.floor(rng() * Math.max(1, Math.floor(below)));
}

/** Fisher–Yates on a copy. */
export function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index--) {
    const other = randomInt(rng, index + 1);
    [out[index], out[other]] = [out[other], out[index]];
  }
  return out;
}

/** A shuffle that never returns the order it was given, when another order exists. */
export function scrambled<T>(items: readonly T[], rng: Rng): T[] {
  if (new Set(items).size < 2) return [...items];
  for (let attempt = 0; attempt < 8; attempt++) {
    const out = shuffled(items, rng);
    if (out.some((item, index) => item !== items[index])) return out;
  }
  return [...items.slice(1), items[0]];
}

/** A seed for a new session. Play is the one place a game reads the clock; the rules never do. */
export function freshSeed(): number {
  return (Math.floor(Math.random() * 0xffffffff) ^ Date.now()) >>> 0;
}
