/**
 * The one clock behind everything that moves. Surfaces hand it tracks; it keeps
 * a single timer set for whichever track is due next and no timer at all when
 * nothing is playing, so a resting screen costs nothing.
 */

/** Where time comes from. Tests pass one they turn by hand. */
export interface MotionClock {
  now(): number;
  setTimeout(run: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
}

const SYSTEM_CLOCK: MotionClock = {
  now: () => performance.now(),
  setTimeout: (run, delay) => setTimeout(run, delay),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** No track is drawn more often than this: about 30 frames a second. */
export const FRAME_MS = 33;

export interface MotionTrack {
  /** Draw the picture `elapsed` milliseconds in. Always called with 0 first and, if it has one, `duration` last. */
  draw(elapsed: number): void;
  /** Length in milliseconds. A track without one plays until it is stopped. */
  duration?: number;
  /** Milliseconds between frames, when fewer than the cap will do. */
  every?: number;
  /** Called once if the track reaches its end; not when it is stopped. */
  done?(): void;
  /** Keep playing when motion is off, because what changes is information (an elapsed time, say). */
  informs?: boolean;
}

export interface MotionHandle {
  readonly active: boolean;
  /** Leave the picture as it is. */
  stop(): void;
  /** Jump to the last frame, then behave as if the track had ended by itself. */
  finish(): void;
}

interface PlayingTrack {
  readonly track: MotionTrack;
  readonly startedAt: number;
  dueAt: number;
}

const FINISHED: MotionHandle = { active: false, stop() {}, finish() {} };

export class MotionScheduler {
  /** False when the learner asked for less motion or nobody is watching. */
  readonly moving: boolean;
  private readonly clock: MotionClock;
  private readonly playing = new Set<PlayingTrack>();
  private timer: unknown = null;
  private destroyed = false;

  constructor(options: { moving: boolean; clock?: MotionClock }) {
    this.moving = options.moving;
    this.clock = options.clock ?? SYSTEM_CLOCK;
  }

  /** How many tracks hold the timer open. Zero means the screen is at rest. */
  get activeTracks(): number {
    return this.playing.size;
  }

  /** Milliseconds on the clock the tracks run by, for lengths of time that outlast one track. */
  now(): number {
    return this.clock.now();
  }

  play(track: MotionTrack): MotionHandle {
    if (this.destroyed) return FINISHED;
    if (!this.moving && !track.informs) {
      track.draw(track.duration ?? 0);
      track.done?.();
      return FINISHED;
    }
    const now = this.clock.now();
    const entry: PlayingTrack = { track, startedAt: now, dueAt: now + this.interval(track) };
    this.playing.add(entry);
    track.draw(0);
    this.arm();
    const playing = this.playing;
    const end = (reached: boolean) => {
      if (!playing.delete(entry)) return;
      if (reached) {
        if (track.duration !== undefined) track.draw(track.duration);
        track.done?.();
      }
      this.arm();
    };
    return {
      get active() { return playing.has(entry); },
      stop: () => end(false),
      finish: () => end(true),
    };
  }

  /** Run `then` once after a pause. Pauses exist to separate motions, so there are none when motion is off. */
  after(delay: number, then: () => void): MotionHandle {
    if (!this.moving) return FINISHED;
    return this.play({ draw() {}, duration: delay, every: delay, done: then });
  }

  /** Stop everything, drop the timer and take nothing new: there is no screen left to draw on. */
  destroy(): void {
    this.destroyed = true;
    this.playing.clear();
    this.arm();
  }

  private interval(track: MotionTrack): number {
    return Math.max(FRAME_MS, track.every ?? FRAME_MS);
  }

  private arm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    if (this.playing.size === 0) return;
    const due = Math.min(...Array.from(this.playing, (entry) => entry.dueAt));
    this.timer = this.clock.setTimeout(() => this.tick(), Math.max(1, due - this.clock.now()));
  }

  private tick(): void {
    this.timer = null;
    const now = this.clock.now();
    for (const entry of [...this.playing]) {
      if (entry.dueAt > now + 1 || !this.playing.has(entry)) continue;
      const elapsed = now - entry.startedAt;
      const { duration } = entry.track;
      if (duration !== undefined && elapsed >= duration) {
        this.playing.delete(entry);
        entry.track.draw(duration);
        entry.track.done?.();
        continue;
      }
      entry.track.draw(elapsed);
      // Counted from now, so a slow terminal drops frames instead of queueing them.
      entry.dueAt = duration === undefined
        ? now + this.interval(entry.track)
        : Math.min(now + this.interval(entry.track), entry.startedAt + duration);
    }
    this.arm();
  }
}
