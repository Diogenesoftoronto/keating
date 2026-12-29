import { describe, expect, test } from "bun:test";

import { pendingClient, type HostClient } from "../src/tui/host/pending-client.js";

function tutor() {
  const calls: string[] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const real = {
    async getState() { calls.push("getState"); return { sessionName: "Limits" }; },
    async prompt(message: string) { calls.push(`prompt ${message}`); },
    onEvent(listener: (event: unknown) => void) {
      listeners.push(listener);
      return () => { listeners.splice(listeners.indexOf(listener), 1); };
    },
    getStderr: () => "warning",
    async stop() { calls.push("stop"); },
  } as unknown as HostClient;
  let start!: (client: HostClient) => void;
  let fail!: (error: Error) => void;
  const launching = new Promise<HostClient>((resolve, reject) => { start = resolve; fail = reject; });
  let calledOff = 0;
  const pending = pendingClient(launching, () => { calledOff += 1; fail(new Error("called off")); });
  return { ...pending, calls, emit: (event: unknown) => { for (const listener of [...listeners]) listener(event); }, start: () => start(real), fail, calledOff: () => calledOff };
}

const settled = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

describe("a tutor that is still starting", () => {
  test("answers what was asked of it early, after what the host has to do first", async () => {
    const { client, open, calls, start } = tutor();
    const asked = client.getState();
    const sent = client.prompt("Why does ice float?");
    await settled();
    expect(calls).toEqual([]);
    const opened = open(async () => {
      calls.push("first");
      // What the host itself needs now is not kept waiting behind the rest.
      await client.getState();
    });
    start();
    await opened;
    await Promise.all([asked, sent]);
    expect(calls).toEqual(["first", "getState", "getState", "prompt Why does ice float?"]);
    expect(await asked).toEqual({ sessionName: "Limits" } as never);
    expect(client.getStderr()).toBe("warning");
  });

  test("listeners hear it from its first word, unless they have left by then", async () => {
    const { client, open, emit, start } = tutor();
    const heard: unknown[] = [];
    client.onEvent((event) => { heard.push(event); });
    const leave = client.onEvent(() => { heard.push("left"); });
    leave();
    start();
    await open(async () => { emit("ready"); });
    expect(heard).toEqual(["ready"]);
  });

  test("a start that fails is told to everyone who was waiting", async () => {
    const { client, open, fail } = tutor();
    let ran = false;
    const waiting = Promise.allSettled([client.getState(), open(async () => { ran = true; })]);
    fail(new Error("No tutor here."));
    expect((await waiting).map((outcome) => outcome.status === "rejected" && outcome.reason.message)).toEqual(["No tutor here.", "No tutor here."]);
    expect(ran).toBe(false);
    await expect(client.prompt("later")).rejects.toThrow("No tutor here.");
    // Stopping what never ran is not an error.
    await client.stop();
    expect(client.getStderr()).toBe("");
  });

  test("a tutor that comes up but cannot be used is no use to anyone waiting either", async () => {
    const { client, open, start, calls } = tutor();
    const waiting = Promise.allSettled([client.getState(), open(async () => { throw new Error("No session."); })]);
    start();
    expect((await waiting).map((outcome) => outcome.status === "rejected" && outcome.reason.message)).toEqual(["No session.", "No session."]);
    expect(calls).toEqual([]);
  });

  test("stopping early calls the start off; stopping later stops the tutor", async () => {
    const early = tutor();
    await early.client.stop();
    expect(early.calledOff()).toBe(1);
    const late = tutor();
    late.start();
    await late.open(async () => {});
    await late.client.stop();
    expect(late.calledOff()).toBe(0);
    expect(late.calls).toEqual(["stop"]);
  });

  test("the stand-in is not mistaken for a promise", async () => {
    const { client } = tutor();
    expect(await Promise.resolve(client)).toBe(client);
  });
});
