import type { MotionClock } from "../src/tui/motion/scheduler.js";

/** A clock turned by hand; `timers` counts how many are pending. */
export class HandClock implements MotionClock {
  private time = 0;
  private next = 1;
  private readonly pending = new Map<number, { at: number; run: () => void }>();

  get timers(): number { return this.pending.size; }
  now(): number { return this.time; }
  setTimeout(run: () => void, delay: number): number {
    this.pending.set(this.next, { at: this.time + delay, run });
    return this.next++;
  }
  clearTimeout(handle: unknown): void { this.pending.delete(handle as number); }

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.pending].filter(([, timer]) => timer.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.time = due[1].at;
      due[1].run();
    }
    this.time = end;
  }
}
