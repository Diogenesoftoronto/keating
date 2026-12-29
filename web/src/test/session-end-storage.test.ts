import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { getVisibleCurriculumSessions } from "../components/usage-chart-data";
import { KeatingStorage } from "../keating/storage";

beforeEach(() => { Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: new IDBFactory() }); });

async function fixture() {
  const storage = new KeatingStorage();
  const learnerState = await storage.getLearnerState();
  learnerState.sessions = [
    { id: "old", startedAt: 100, topicsCovered: ["algebra"] },
    { id: "new", startedAt: 200, topicsCovered: [] },
  ];
  await storage.importPortableData({ learnerState });
  return storage;
}

describe("session-end persistence", () => {
  test("captures the session being left before a new current session is selected", async () => {
    const storage = await fixture();
    storage.setCurrentSessionId("old");
    const ending = storage.recordSessionEnd();
    storage.setCurrentSessionId("new");
    await ending;
    const state = await storage.getLearnerState();
    expect(state.sessions[0]?.endedAt).toBeGreaterThan(100);
    expect(state.sessions[0]?.topicsCovered).toEqual(["algebra"]);
    expect(state.sessions[1]?.endedAt).toBeUndefined();
  });

  test("closes a specified session without rebuilding unrelated learner evidence", async () => {
    const storage = await fixture();
    const rebuild = spyOn(storage, "getLearnerState").mockImplementation(async () => { throw new Error("Unrelated profile rebuild"); });
    try {
      await storage.recordSessionEnd("old");
      expect(rebuild).not.toHaveBeenCalled();
    } finally { rebuild.mockRestore(); }
    expect((await storage.getLearnerState()).sessions[0]?.endedAt).toBeDefined();
  });

  test("concurrent session ends preserve both records and do not close an unrelated active session", async () => {
    const storage = await fixture();
    await Promise.all([storage.recordSessionEnd("old"), storage.recordSessionEnd("new")]);
    const state = await storage.getLearnerState();
    expect(state.sessions.map((session) => Boolean(session.endedAt))).toEqual([true, true]);
    const priorEnd = state.sessions[0]?.endedAt;
    await storage.recordSessionEnd("old");
    expect((await storage.getLearnerState()).sessions[0]).toMatchObject({ endedAt: priorEnd, topicsCovered: ["algebra"] });
  });

  test("a visit lists what the learner worked on in that chat while it was open", async () => {
    const storage = new KeatingStorage();
    const check = (topic: string, sessionId?: string) => storage.recordQuestionCheck({ topic, question: "Why?", answer: "Because", score: 1, grading: "auto", sessionId });
    storage.setCurrentSessionId("chat");
    await check("before the visit");
    await Bun.sleep(2);
    await storage.recordSessionStart();
    await check("levers");
    await check("tides", "another chat");
    await storage.recordCardReview({ deckId: "deck", cardId: "card", topic: "ratios", slug: "ratios", rating: 2, appliedIntervalDays: 1, easeAfter: 2.5 });
    await storage.recordLearnerTurnFeedback([{ role: "user", content: "I am confused about this" }]);
    await storage.recordSessionEnd();
    await Bun.sleep(2);
    await check("after the visit");
    const { sessions } = await storage.getLearnerState();
    expect(sessions.map((session) => session.topicsCovered)).toEqual([["levers", "ratios"]]);
    expect(getVisibleCurriculumSessions(sessions)).toHaveLength(1);
  });

  test("a missing old session cannot close the latest learner session", async () => {
    const storage = await fixture();
    await storage.recordSessionEnd("missing");
    expect((await storage.getLearnerState()).sessions.every((session) => !session.endedAt)).toBe(true);
  });
});
