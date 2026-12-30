import { createRequire } from "node:module";

/**
 * A wait for tests that mount components through this reconciler: time for timers and promises first,
 * and then until React has nothing left to render or to run, however busy the machine is.
 */
export function untilReactIsIdle(reconcilerPath: string): () => Promise<void> {
  const scheduler = createRequire(reconcilerPath)("scheduler") as {
    unstable_IdlePriority: number;
    unstable_scheduleCallback: (priority: number, callback: () => void) => unknown;
  };
  return () => new Promise<void>((resolve) => setTimeout(() => scheduler.unstable_scheduleCallback(scheduler.unstable_IdlePriority, resolve), 20));
}
