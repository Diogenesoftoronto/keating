import { onsetOf } from "../../../keating/sound/onset";

/** The flight's recordings. Open one take of each prop first, then its variations. A machine
 * gets its own three only when it enters, with its windup to fetch them before it strikes. */
const props = ["launch", "nib", "tap", "thrust", "scatter", "ink", "gate", "eureka"] as const;
export const machines = ["wall", "compass", "cell", "metronome", "carbon", "projector", "clip", "pinwheel", "magnet"] as const;
type Machine = typeof machines[number];
type Prop = typeof props[number] | Machine;

/** One recording, and where in it the sound begins, in seconds. */
interface Take { buffer: AudioBuffer; onset: number }

function takes(name: Prop) {
  return name === "launch" ? ["launch.mp3"] : [1, 2, 3].map(i => `${name}-${i}.mp3`);
}

export const recordings = [...props, ...machines].flatMap(takes);

export function openFoley(context: AudioContext) {
  const controller = new AbortController();
  const { signal } = controller;
  const prepared = new Set<Machine>();
  const buffers = new Map<Prop, Take[]>();
  const last = new Map<Prop, number>();
  const queue = props.flatMap(name => takes(name).map((file, i) => ({ name, file, i }))).sort((a, b) => a.i - b.i);

  async function load(name: Prop, file: string) {
    try {
      const response = await fetch(`/sounds/recess/${file}`, { signal });
      if (!response.ok || signal.aborted) return;
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (!signal.aborted) buffers.set(name, [...(buffers.get(name) ?? []), { buffer, onset: onsetOf(buffer) }]);
    } catch {
      // Offline, a failed decode, or a flight that already ended. Never replay a late effect.
    }
  }
  async function worker() {
    while (!signal.aborted && queue.length) {
      const next = queue.shift()!;
      await load(next.name, next.file);
    }
  }
  for (let i = 0; i < 4; i++) void worker();

  return {
    prepare(name: Machine) {
      if (!machines.includes(name) || prepared.has(name) || signal.aborted) return;
      prepared.add(name);
      for (const file of takes(name)) void load(name, file);
    },
    next(name: Prop, gapMs: number) {
      const ready = buffers.get(name);
      const now = context.currentTime;
      if (!ready?.length || now - (last.get(name) ?? -Infinity) < gapMs / 1000) return;
      last.set(name, now);
      const take = ready.shift()!;
      ready.push(take);
      return take;
    },
    dispose() {
      controller.abort();
      buffers.clear();
    },
  };
}
