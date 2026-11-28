import { expect, it } from "bun:test";
import { getLandingTutor, LandingTutorError, type LandingTutorRequest } from "../lib/landing-tutor";

const noConnection = async () => undefined;
const signal = () => new AbortController().signal;
const example: LandingTutorRequest = { mode: "hunch", input: "I think my dough rises faster on the top shelf." };

it("does not start a session, inference or a download during capability detection", async () => {
  for (const state of ["unavailable", "downloadable", "downloading", "available"]) {
    const device = { availability: async () => state, create: async () => { throw new Error("unexpected creation"); } };
    const tutor = await getLandingTutor(device, noConnection);
    expect(tutor.kind).toBe(state === "available" ? "device" : "unavailable");
  }
});

it("rechecks device availability at submission and releases each local session", async () => {
  let available = "available";
  const calls: string[] = [];
  const device = {
    availability: async () => available,
    create: async () => ({
      prompt: async (input: string) => { calls.push(input); return "Which shelf would you try with the same dough?"; },
      destroy: () => { calls.push("destroy"); },
    }),
  };
  const tutor = await getLandingTutor(device, noConnection);
  if (tutor.kind !== "device") throw new Error("Expected a ready device");
  expect(await tutor.reply(example, signal())).toContain("same dough");
  expect(JSON.parse(calls[0]).material).toBe(example.input);
  expect(calls[1]).toBe("destroy");
  available = "downloadable";
  await expect(tutor.reply(example, signal())).rejects.toMatchObject({ kind: "unavailable" });
  expect(calls.length).toBe(2);
});

it("passes each mode and follow-up to the user's connected model on explicit submit", async () => {
  const calls: { instructions: string; material: string }[] = [];
  const tutor = await getLandingTutor(undefined, async () => ({
    kind: "connected", label: "Configured model",
    generate: async (instructions, material) => {
      calls.push({ instructions, material });
      return "What would you try next?";
    },
  }));
  if (tutor.kind !== "connected") throw new Error("Expected the configured connection");
  expect(calls).toHaveLength(0);
  const turns = [{ question: "What changes between the two shelves?", answer: "The top one feels warmer." }];
  for (const mode of ["topic", "sentence", "hunch"] as const) {
    await tutor.reply({ mode, input: example.input, turns }, signal());
    const call = calls.at(-1)!;
    expect(JSON.parse(call.material)).toEqual({ material: example.input, conversation: turns });
    expect(call.instructions).toContain(mode);
    expect(call.instructions).toContain("most recent answer");
    expect(call.instructions).not.toContain(example.input);
  }
  await expect(tutor.reply({ ...example, turns: [...turns, ...turns, ...turns] }, signal())).rejects.toMatchObject({ kind: "invalid-input" });
  expect(calls).toHaveLength(3);
});

it("delivers generic recoverable failures without echoing provider errors or learner text", async () => {
  for (const [error, kind] of [["HTTP 401 unauthorized", "unavailable"], ["HTTP 503 provider unavailable", "provider"]]) {
    const tutor = await getLandingTutor(undefined, async () => ({
      kind: "connected", label: "Fixture", generate: async () => { throw new Error(error + " PRIVATE REQUEST TEXT"); },
    }));
    if (tutor.kind === "unavailable") throw new Error("Expected a connection");
    const failure = await tutor.reply(example, signal()).catch((reason: unknown) => reason);
    expect(failure).toBeInstanceOf(LandingTutorError);
    expect(failure).toMatchObject({ kind });
    expect(String(failure)).not.toContain("PRIVATE REQUEST TEXT");
  }
});

it("propagates cancellation and releases an in-flight native model session", async () => {
  const controller = new AbortController();
  let released = false;
  let count = 0;
  const device = {
    availability: async () => "available",
    create: async () => ({
      prompt: async (_: string, options: { signal: AbortSignal }) => {
        count++;
        controller.abort();
        options.signal.throwIfAborted();
        return "unexpected";
      },
      destroy: () => { released = true; },
    }),
  };
  const tutor = await getLandingTutor(device, noConnection);
  if (tutor.kind !== "device") throw new Error("Expected a ready device");
  await expect(tutor.reply(example, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(released).toBe(true);
  await expect(tutor.reply(example, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(count).toBe(1);
});

it("cancels immediately even when the provider's stream finishes later", async () => {
  let finish!: (value: string) => void;
  const tutor = await getLandingTutor(undefined, async () => ({
    kind: "connected", label: "Delayed fixture", generate: () => new Promise(resolve => { finish = resolve; }),
  }));
  if (tutor.kind === "unavailable") throw new Error("Expected a configured model");
  const controller = new AbortController();
  const result = tutor.reply(example, controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  finish("A late response");
});
