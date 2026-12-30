import { createRequire } from "node:module";

/** An effect may change state, which React takes up only in the next turn, and what it renders then may have effects too. */
const ROUNDS = 4;

/**
 * A wait for tests that mount components through this reconciler: time for timers and promises first,
 * and then until React has nothing left to render or to run, however busy the machine is.
 */
export function untilReactIsIdle(reconcilerPath: string): () => Promise<void> {
  const scheduler = createRequire(reconcilerPath)("scheduler") as {
    unstable_IdlePriority: number;
    unstable_scheduleCallback: (priority: number, callback: () => void) => unknown;
  };
  const pause = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time));
  const idle = () => new Promise<void>((resolve) => { scheduler.unstable_scheduleCallback(scheduler.unstable_IdlePriority, resolve); });
  return async () => {
    await pause(20);
    for (let round = 0; round < ROUNDS; round += 1) { await idle(); await pause(0); }
  };
}
