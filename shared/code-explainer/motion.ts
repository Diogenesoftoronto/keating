/** Motion as data. The document plays a list of these; nothing else in it moves. */
import { round } from "./text.js";

export type MotionValues = Readonly<Record<string, number>>;

/**
 * A camera going in or out: how many times larger things are at the end, and how
 * its speed changes on the way. It multiplies their size by the same amount each
 * moment, because that is what the eye reads as steady.
 */
export type Zoom = readonly [times: number, pace: string];

/** One change of one or more elements. Both ends are written down, so any moment can be shown without playing up to it. */
export interface Motion {
  ids: string[];
  from: MotionValues;
  to: MotionValues;
  /** Seconds from the start of the video. */
  at: number;
  duration: number;
  ease: string | Zoom;
}

export const EASE = { enter: "power3.out", glide: "power3.inOut", fade: "power1.out", steady: "none" } as const;

/** Records motion in the order it happens and remembers where every element was left. */
export class MotionTrack {
  readonly motions: Motion[] = [];
  private readonly state = new Map<string, MotionValues>();
  private offset = 0;

  /** Times given from now on count from this moment. */
  startAt(seconds: number): void {
    this.offset = seconds;
  }

  /** States what the markup already shows before anything moves. */
  rest(ids: readonly string[], values: MotionValues): void {
    for (const id of ids) this.state.set(id, { ...this.state.get(id), ...values });
  }

  /** Elements that leave the same place for the same place share one entry. */
  move(ids: readonly string[], to: MotionValues, at: number, duration: number, ease: string | Zoom = EASE.enter): void {
    const groups = new Map<string, Motion>();
    for (const id of ids) {
      const known = this.state.get(id) ?? {};
      const changed = Object.entries(to).map(([key, value]) => [key, round(value, 3)] as const).filter(([key, value]) => known[key] !== value);
      if (!changed.length) continue;
      const from = Object.fromEntries(changed.map(([key]) => {
        if (known[key] === undefined) throw new Error(`${id} has no resting value for ${key}.`);
        return [key, known[key]];
      }));
      const target = Object.fromEntries(changed);
      this.state.set(id, { ...known, ...target });
      const group = JSON.stringify([from, target]);
      const motion = groups.get(group);
      if (motion) motion.ids.push(id);
      // A change without duration still needs a moment, or the player has nothing to undo when it seeks back.
      else groups.set(group, { ids: [id], from, to: target, at: round(this.offset + at, 3), duration: round(Math.max(duration, 0.001), 3), ease });
    }
    this.motions.push(...groups.values());
  }
}
