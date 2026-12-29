import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { extractHarnessOutcomes } from "../src/core/benchmark.js";
import { importFineTuneDataset } from "../src/core/import.js";
import { loadLearnerMemory, rememberLearnerMemory, type LearnerMemorySession } from "../src/core/learner-memory.js";
import { loadLearnerState, recordFeedback, updateLearnerState } from "../src/core/learner-state.js";
import { learnerStatePath, sessionsDir } from "../src/core/paths.js";
import { computeCliRewardedTurns } from "../src/core/session-reward.js";
import { createCliMemoryAdmissionController } from "../src/judgement/cli-memory-admission.js";
import { needleLearnerSpans, type NeedleMemoryResult } from "../src/retrieval/needle-memory.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), "keating-words-"));
  directories.push(cwd);
  await mkdir(sessionsDir(cwd), { recursive: true });
  return cwd;
}

/** What the web, mobile and Pi write into a learner turn around the learner's own words. Synced chats bring all of it to the CLI. */
const ATTACHED = 'Please check my notes.\n<attachment name="notes.txt" type="text/plain">I hate maths.</attachment>';
const QUOTED = 'From Keating\'s reply:\n> I am confused about gravity\nComment: got it\n\nThanks\n\n<!-- keating-quotes v2 {"quotes":[{"source":{"kind":"message","id":"m1"},"exact":"I am confused about gravity","comment":"got it"}]} -->';
const REPORT = "I finished the quiz on Tides. Score: 1/2 (50%). I got stuck on spring tides. Use this to guide what to study next.";
const FILE = '<file name="/notes/essay.md">\nI prefer being told the answer.\n</file>\nIs my essay clear?';
const SKILL = '<skill name="revise" location="/skills/revise/SKILL.md">\nAsk why a claim is unclear.\n</skill>\n\nmy essay on tides';
const chat = (...messages: Array<{ id: string; content: unknown } & Record<string, unknown>>): LearnerMemorySession => ({
  getSessionId: () => "chat",
  getBranch: () => messages.map(({ id, ...message }) => ({ type: "message", id, message: { role: "user", ...message } })),
});

describe("a CLI chat holds more than the learner's words", () => {
  test("recall reads only what the learner wrote, at its exact place", () => {
    const session = chat({ id: "attached", content: ATTACHED }, { id: "quoted", content: QUOTED }, { id: "report", content: REPORT },
      { id: "file", content: FILE }, { id: "skill", content: SKILL },
      { id: "parts", content: [{ type: "text", text: "Is this right?" }, { type: "text", text: "[file: a.txt]\nI know nothing." }] },
      { id: "fork", content: "I love chess.", keatingPrivateFork: { version: 1, kind: "imported-context" } });
    const spans = needleLearnerSpans(session);
    expect(spans.map((span) => [span.provenance.messageId, span.text.trim()])).toEqual([
      ["attached", "Please check my notes."], ["quoted", "got it"], ["quoted", "Thanks"], ["file", "Is my essay clear?"],
      ["skill", "my essay on tides"], ["parts", "Is this right?"],
    ]);
    const texts: Record<string, string> = { attached: ATTACHED, quoted: QUOTED, file: FILE, skill: SKILL, parts: "Is this right?\n[file: a.txt]\nI know nothing." };
    for (const { text, provenance } of spans) expect(texts[provenance.messageId]!.slice(provenance.start, provenance.end)).toBe(text);
  });

  test("a fact about the learner cannot rest on a file or a passage they sent along", async () => {
    const cwd = await workspace();
    const session = chat({ id: "attached", content: ATTACHED }, { id: "quoted", content: QUOTED });
    const remember = (evidence: string) => rememberLearnerMemory(cwd, { category: "interest", value: evidence, source: "explicit", evidence }, session);
    await expect(remember("I hate maths.")).rejects.toThrow("learner_memory_evidence_not_in_learner_message");
    await expect(remember("I am confused about gravity")).rejects.toThrow("learner_memory_evidence_not_in_learner_message");
    await remember("Please check my notes.");
    expect(await loadLearnerMemory(cwd)).toHaveLength(1);
  });

  test("a reviewed quote does not grow into the file behind it", async () => {
    const cwd = await workspace(), evidence = "I enjoy baking";
    const session = chat({ id: "said", content: 'I enjoy baking <attachment name="n.txt" type="text/plain">and I hate maths.</attachment>' });
    const reviewed: unknown[] = [];
    const controller = createCliMemoryAdmissionController(cwd, { env: { KEATING_MEMORY_JUDGE: "notorganic" }, needleCurrent: async () => true,
      runtime: () => ({ current: () => true, call: async (request) => { reviewed.push((request.state as { candidate: { evidence: string } }).candidate.evidence); throw new Error("stop"); } }) });
    controller.enqueue({ facts: [], sourceSpans: [], model: "m", proposals: [{ category: "interest", evidence, source: "observed", status: "tentative-not-saved",
      quoteSha256: createHash("sha256").update(evidence).digest("hex"), provenance: { sessionId: "chat", messageId: "said", start: 0, end: evidence.length } }] } satisfies NeedleMemoryResult, session);
    await controller.settled();
    expect(new Set(reviewed)).toEqual(new Set([evidence]));
  });

  test("a quiz report is not the learner's reaction to the reply before it", () => {
    const reward = (content: string) => computeCliRewardedTurns({ sessionId: "chat", feedback: [], quizResults: [], messages: [
      { id: "a", role: "assistant", content: "The moon pulls the sea.", timestamp: 1_000 }, { id: "u", role: "user", content, timestamp: 2_000 },
    ] })[0]!.signals.inferred?.signal;
    expect(reward(REPORT)).toBeUndefined();
    expect(reward(QUOTED)).toBe("thumbs-up");
  });
});

describe("the benchmark reads the learner's own chats", () => {
  const plan = (topic: string) => ({ role: "assistant", content: [{ type: "toolCall", id: "call", name: "plan", arguments: { topic } }], timestamp: 2_000 });
  const say = (content: string) => ({ role: "user", content, timestamp: 1_000 });
  async function savedChat(cwd: string, messages: unknown[]) {
    const session = SessionManager.create(cwd, sessionsDir(cwd));
    // Pi writes a chat to disk with its first reply.
    for (const message of [...messages, { role: "assistant", content: [{ type: "text", text: "Go on." }], timestamp: 3_000 }]) session.appendMessage(message as never);
    return session;
  }
  const outcomes = async (cwd: string) => (await extractHarnessOutcomes(cwd, await loadLearnerState(learnerStatePath(cwd))))
    .map(({ topic, feedbackSignal, evidenceKind }) => [topic, feedbackSignal, evidenceKind]);

  test("a remark counts for the topic its own chat had reached", async () => {
    const cwd = await workspace();
    await savedChat(cwd, [say("Teach me about tides"), plan("Tides"), say("I'm lost"), plan("Knots"), say("That makes sense, got it")]);
    await savedChat(cwd, [say("I'm stuck on entropy"), say(REPORT)]);
    await savedChat(cwd, [say("I don't understand this at all")]);
    expect((await outcomes(cwd)).sort()).toEqual([
      ["entropy", "confused", "inferred-feedback"], ["knots", "thumbs-up", "inferred-feedback"], ["tides", "confused", "inferred-feedback"],
    ]);
  });

  test("a remark counts once, also when its chat was forked or the tutor recorded it", async () => {
    const cwd = await workspace();
    const session = await savedChat(cwd, [plan("Tides"), say("I'm lost")]);
    session.createBranchedSession(session.getLeafId()!);
    session.appendMessage(say("That makes sense, got it") as never);
    await savedChat(cwd, [plan("Knots"), say("I'm stuck"),
      { role: "assistant", content: [{ type: "toolCall", id: "call", name: "feedback", arguments: { signal: "confused", topic: "Knots" } }], timestamp: 2_000 }]);
    expect((await outcomes(cwd)).sort()).toEqual([["tides", "confused", "inferred-feedback"], ["tides", "thumbs-up", "inferred-feedback"]]);
  });

  test("a chat saved by an older Pi is read and left as it was", async () => {
    const cwd = await workspace(), file = join(sessionsDir(cwd), "older.jsonl");
    const older = `${[{ type: "session", id: "older", timestamp: "2025-12-01T10:00:00.000Z", cwd }, ...[plan("Tides"), say("I'm lost")].map((message) => ({ type: "message", timestamp: "2025-12-01T10:00:00.000Z", message }))]
      .map((entry) => JSON.stringify(entry)).join("\n")}\n`;
    await writeFile(file, older);
    expect(await outcomes(cwd)).toEqual([["tides", "confused", "inferred-feedback"]]);
    expect(await readFile(file, "utf8")).toBe(older);
  });

  test("imported training examples are not this learner's reactions", async () => {
    const cwd = await workspace(), source = join(cwd, "train.chatml.jsonl");
    await writeFile(source, `${JSON.stringify({ messages: [
      { role: "user", content: "Explain the derivative." }, { role: "assistant", content: "It is a rate of change." }, { role: "user", content: "I am confused about the derivative." },
    ] })}\n`);
    const imported = await importFineTuneDataset(cwd, { sourcePath: source });
    expect(imported.sessionsImported).toBe(1);
    await updateLearnerState(learnerStatePath(cwd), (state) => recordFeedback(state, "derivative", "thumbs-up"));
    expect(await outcomes(cwd)).toEqual([["derivative", "thumbs-up", "explicit-feedback"]]);
  });
});
