import { beforeEach, expect, test } from "bun:test";
import { createElement } from "react";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { TeachingRunDetail } from "../components/usage/TeachingRunDetail";
import { loadTeachingRuns } from "../keating/teaching-runs";
import { renderWithRouter } from "./course-render";
import { BrowserEvolutionStore } from "../keating/teaching-evolution-store";
import { KeatingStorage } from "../keating/storage";
import { KEATING_SYSTEM_PROMPT, getActiveKeatingPrompt } from "../keating/browser-tools/prompt";
import { TEACHING_CASES } from "../../../shared/evolution/cases";
import { composeTeachingPrompt } from "../../../shared/evolution/benchmark";
import { emptyEvolutionState, loadActiveTeachingRevision, runTeachingEvolution, teachingExperimentMarkdown } from "../../../shared/evolution/loop";
import { loadWiki, wikiAccess } from "../../../shared/evolution/wiki";

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); globalThis.IDBKeyRange ??= IDBKeyRange; });

test("browser persistence activates only the exact revision with complete evaluated evidence", async () => {
  const store = new BrowserEvolutionStore();
  // The fixture has one client. Browser production uses the Web Locks API across tabs.
  store.exclusive = async (operation) => operation();
  const report = await runTeachingEvolution({
    store, cases: TEACHING_CASES, basePrompt: KEATING_SYSTEM_PROMPT,
    runner: async ({ systemPrompt }) => {
      expect(systemPrompt).not.toContain("PRIVATE_WIKI_SENTINEL");
      return ({
      messages: [{ role: "assistant", content: systemPrompt.includes("fixture-procedure") ? "improved" : "baseline" }],
      toolCalls: [], model: "fixture", runtime: "test-only",
    }); },
    judge: async ({ testCase, execution }) => testCase.rubric.map((criterion, index) => ({
      criterionId: criterion.id, passed: execution.messages[0].content === "improved" || index < testCase.rubric.length - 1,
      rationale: "Deterministic storage integration fixture.",
    })),
    maintainer: async ({ training }) => ({ summary: "Keep diagnostic checks grounded in observed reasoning.", patches: [{
      id: "diagnostic-check", title: "Diagnostic check", summary: "Probe reasoning before advancing.",
      markdown: "PRIVATE_WIKI_SENTINEL: distinguish remembered words from explained reasoning.",
      evidenceIds: [training.results[0].id], expectedRevision: 0,
    }] }),
    proposer: async ({ training, wiki }) => {
      expect(await wiki!.read("wiki/patterns/diagnostic-check.md")).toContain("PRIVATE_WIKI_SENTINEL");
      return ({
      skill: { id: "check-understanding", title: "Check understanding", instructions: "fixture-procedure",
        hypothesis: "A fresh check reveals repetition.", evidenceIds: [training.results[0].id], patternIds: ["diagnostic-check"] },
      hypothesis: { id: "ignored", statement: "A fresh check reveals repetition.", evidenceIds: [], status: "proposed" },
    }); },
  });
  expect(report.status).toBe("accepted");
  const revision = (await loadActiveTeachingRevision(store))!;
  expect(revision.skills[0].patternIds).toEqual(["diagnostic-check"]);
  const reopened = new BrowserEvolutionStore();
  const wiki = await loadWiki(reopened, report.wikiRevisionId, KEATING_SYSTEM_PROMPT);
  expect(wiki.impacts[0].status).toBe("accepted");
  expect(wiki.impacts[0].after).toEqual(revision.skills[0]);
  expect(await wikiAccess(reopened, wiki).read("wiki/patterns/diagnostic-check.md")).toContain("PRIVATE_WIKI_SENTINEL");
  const active = await getActiveKeatingPrompt(new KeatingStorage(), "learn", store);
  expect(active).toBe(composeTeachingPrompt(revision));
  expect(active).not.toContain("PRIVATE_WIKI_SENTINEL");
  expect(await getActiveKeatingPrompt(new KeatingStorage(), "learn", store, "A different chosen persona")).toBe("A different chosen persona");
  // Any page can read later what came of the run, from its own record.
  const storage = new KeatingStorage();
  const proposal = await storage.savePromptEvolution("learn", { bestScore: 62, bestPrompt: "Teach.", report: "# Prompt" });
  const runs = await loadTeachingRuns(storage, reopened);
  expect(runs.map((run) => run.id).sort()).toEqual([proposal.id, report.id].sort());
  const run = runs.find((candidate) => candidate.id === report.id)!;
  expect(run).toMatchObject({ kind: "experiment", at: Date.parse(report.createdAt), title: "Check understanding", outcome: "Passed both checks. In use in new chats.",
    tried: { instructions: "fixture-procedure" }, checks: [{ passed: true, worse: 0 }, { passed: true, worse: 0 }] });
  expect(run.report).toBe(teachingExperimentMarkdown(report));
  // The rule was tried under other instructions than chats have now, such as after an update or with another teacher.
  const later = await loadTeachingRuns(storage, reopened, "Other instructions");
  expect(later.find((candidate) => candidate.id === report.id)!.outcome).toBe("Passed both checks. Not in use now.");
  expect(runs.find((candidate) => candidate.id === proposal.id)!.outcome).toContain("not changed");
  const page = await renderWithRouter(createElement(TeachingRunDetail, { run, onBack: () => {} }));
  expect(page).toContain("fixture-procedure");
  expect(page).toContain("Nothing here shows that people learn more.");
  await expect(store.put(`experiments/${report.id}`, { ...report, status: "rejected" })).rejects.toThrow("immutable");
});

test("a chat starts on the standard teaching when the active revision cannot be verified", async () => {
  const store = new BrowserEvolutionStore();
  await store.writeState({ ...emptyEvolutionState(), active: {
    revisionId: `sha256:${"a".repeat(64)}`, experimentId: crypto.randomUUID(), generation: 1, activatedAt: new Date().toISOString(),
  } });
  expect(await getActiveKeatingPrompt(new KeatingStorage(), "learn", store)).toBe(KEATING_SYSTEM_PROMPT);
  await expect(loadActiveTeachingRevision(store)).rejects.toThrow("active_revision_missing");
});

test("prompt proposals cannot activate themselves", async () => {
  const store = new BrowserEvolutionStore();
  const storage = new KeatingStorage();
  await storage.savePromptEvolution("learn", { bestScore: 100, bestPrompt: "Unvalidated candidate", report: "heuristic" });
  expect(await getActiveKeatingPrompt(storage, "learn", store)).toBe(KEATING_SYSTEM_PROMPT);
});

test("destroying an evaluation database cannot delete or reopen learner storage", async () => {
  const learner = new KeatingStorage();
  await learner.saveLessonPlan("Retain", "Learner data");
  await expect(learner.destroyIsolatedDatabase()).rejects.toThrow("isolated");
  const isolated = new KeatingStorage("keating-eval-lifecycle");
  await isolated.init();
  await isolated.destroyIsolatedDatabase();
  await expect(isolated.init()).rejects.toThrow("destroyed");
  expect((await learner.listArtifacts()).length).toBe(1);
});
