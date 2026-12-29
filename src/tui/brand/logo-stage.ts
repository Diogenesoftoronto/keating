/**
 * The big logo and what may play on it. The stage opens with the startup
 * sequence, then rests; now and then, while somebody is there to see it, a
 * glint crosses the mark or it takes a turn. Every sequence ends on the resting
 * frame, so any of them can be cut short.
 */
import type { TerminalColorMode } from "../design-contract.js";
import type { FrameRenderable } from "../motion/paint.js";
import type { MotionHandle, MotionScheduler } from "../motion/scheduler.js";
import type { Frame } from "../motion/frame.js";
import { logoFrame, type LogoPlan } from "./logo.js";
import { FILL_MS, GLINT_MS, TRACE_MS, TURN_MS, glintFrame, startupFrame, turnFrame, type LogoField } from "./logo-motion.js";

/** Stillness between one ambient motion and the next. */
const REST_MS = 9_000;
/** Every so many of them is a whole turn instead of a glint. */
const TURN_EVERY = 4;
/** With no key pressed for this many, nobody is watching and the mark stays still. */
const PATIENCE = 12;
/** Starting the tutor holds the process up for moments at a time; the opening waits instead of skipping ahead. */
const LONGEST_STEP_MS = 60;

export class LogoStage {
  private readonly view: FrameRenderable;
  private readonly motion: MotionScheduler;
  private field: LogoField;
  /** What is on screen as a function of the field, so a resize redraws the same moment. */
  private picture: (field: LogoField) => Frame;
  private track: MotionHandle | null = null;
  private pause: MotionHandle | null = null;
  /** Milliseconds into the opening at which the tutor was ready; null outside the opening. */
  private opening: { elapsed: number; readyAt: number | null; hurried: boolean } | null = null;
  private onOpened: (() => void) | null = null;
  private played = 0;
  private sinceStirred = 0;
  private watchedValue = true;

  constructor(view: FrameRenderable, motion: MotionScheduler, plan: LogoPlan, colorMode: TerminalColorMode) {
    this.view = view;
    this.motion = motion;
    this.field = { plan, width: plan.width, height: plan.height, colorMode };
    this.picture = atRest;
    this.draw(atRest);
  }

  /** Centre `plan` in a box of `width` x `height` cells, keeping whatever is playing. */
  fit(plan: LogoPlan, width: number, height: number): void {
    const { field } = this;
    if (field.width === width && field.height === height && samePlan(field.plan, plan)) return;
    this.field = { ...field, plan, width, height };
    this.draw(this.picture);
  }

  /** Begin the startup sequence. The outline keeps running until `ready`. */
  open(): void {
    this.stop();
    if (!this.motion.moving) return this.settle();
    const opening = { elapsed: 0, readyAt: null as number | null, hurried: false };
    this.opening = opening;
    let clock = 0;
    this.track = this.motion.play({
      draw: (now) => {
        const elapsed = opening.elapsed + Math.min(LONGEST_STEP_MS, now - clock);
        clock = now;
        opening.elapsed = elapsed;
        const filling = opening.readyAt === null ? null : Math.max(0, elapsed - Math.max(opening.readyAt, TRACE_MS));
        if (filling !== null && (opening.hurried || filling >= FILL_MS)) return this.settle();
        this.draw((field) => startupFrame(field, elapsed, filling));
      },
    });
  }

  /** The tutor is up: fill the mark in. */
  ready(): void {
    if (this.opening?.readyAt === null) this.opening.readyAt = this.opening.elapsed;
  }

  /** The learner has started working. Don't make a show of the rest of the opening. */
  hurry(): void {
    if (this.opening) this.opening.hurried = true;
  }

  /** Resolves once the opening has played out or been cut short; at once when none is playing. */
  async opened(): Promise<void> {
    if (this.opening) await new Promise<void>((resolve) => { this.onOpened = resolve; });
  }

  /** One turn, unless something is already playing. */
  turn(): void {
    if (!this.track && this.watchedValue) this.spin();
  }

  /** Somebody is at the keyboard. */
  stir(): void {
    this.sinceStirred = 0;
    if (!this.track && !this.pause) this.wait();
  }

  /** False while the logo is hidden, covered, or in a window nobody is looking at. */
  set watched(value: boolean) {
    if (this.watchedValue === value) return;
    this.watchedValue = value;
    if (value) this.stir();
    else if (!this.opening) this.settle();
  }

  destroy(): void {
    this.stop();
  }

  private spin(): void {
    // Letters by themselves have nothing to turn; light crosses them instead.
    if (this.field.plan.kind === "wordmark") this.perform(GLINT_MS, glintFrame);
    else this.perform(TURN_MS, turnFrame);
  }

  private perform(duration: number, frame: (field: LogoField, elapsed: number) => Frame): void {
    this.stop();
    this.track = this.motion.play({
      duration,
      draw: (elapsed) => this.draw((field) => frame(field, elapsed)),
      done: () => this.settle(),
    });
  }

  private settle(): void {
    this.stop();
    this.draw(atRest);
    this.wait();
  }

  private wait(): void {
    if (!this.watchedValue || this.sinceStirred >= PATIENCE) return;
    this.pause = this.motion.after(REST_MS, () => {
      this.pause = null;
      this.played += 1;
      this.sinceStirred += 1;
      if (this.played % TURN_EVERY === 0) this.spin();
      else this.perform(GLINT_MS, glintFrame);
    });
  }

  private stop(): void {
    this.opening = null;
    this.onOpened?.();
    this.onOpened = null;
    this.track?.stop();
    this.track = null;
    this.pause?.stop();
    this.pause = null;
  }

  private draw(picture: (field: LogoField) => Frame): void {
    this.picture = picture;
    this.view.frame = picture(this.field);
  }
}

function atRest({ plan, colorMode, width, height }: LogoField): Frame {
  return logoFrame(plan, colorMode, width, height);
}

function samePlan(left: LogoPlan, right: LogoPlan): boolean {
  return left.kind === right.kind && left.encoding === right.encoding
    && left.width === right.width && left.height === right.height && left.wordmark === right.wordmark;
}
