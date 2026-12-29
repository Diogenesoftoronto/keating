/** Motion as data. The document plays a list of these; nothing else in it moves. */
import { round } from "./text.js";

export type MotionValues = Readonly<Record<string, number>>;

/** One change of one or more elements. Both ends are written down, so any moment can be shown without playing up to it. */
export interface Motion {
  ids: string[];
  from: MotionValues;
  to: MotionValues;
  /** Seconds from the start of the video. */
  at: number;
  duration: number;
  ease: string;
}

export const EASE = { enter: "power3.out", glide: "power3.inOut", fade: "power1.out", steady: "none" } as const;

/** Properties that change how something looks without moving it. They keep their timing when motion is reduced. */
const STILL = new Set(["autoAlpha", "opacity"]);

/** Records motion in the order it happens and remembers where every element was left. */
export class MotionTrack {
  readonly motions: Motion[] = [];
  private readonly state = new Map<string, MotionValues>();
  private offset = 0;

  constructor(private readonly reduced: boolean) {}

  /** Times given from now on count from this moment. */
  startAt(seconds: number): void {
    this.offset = seconds;
  }

  /** States what the markup already shows before anything moves. */
  rest(ids: readonly string[], values: MotionValues): void {
    for (const id of ids) this.state.set(id, { ...this.state.get(id), ...values });
  }

  move(ids: readonly string[], to: MotionValues, at: number, duration: number, ease: string = EASE.enter): void {
    if (this.reduced) {
      const pick = (still: boolean) => Object.fromEntries(Object.entries(to).filter(([key]) => STILL.has(key) === still));
      this.record(ids, pick(false), at, 0, EASE.steady);
      this.record(ids, pick(true), at, Math.min(duration, 0.2), EASE.fade);
    } else this.record(ids, to, at, duration, ease);
  }

  /** Elements that leave the same place for the same place share one entry. */
  private record(ids: readonly string[], to: MotionValues, at: number, duration: number, ease: string): void {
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
