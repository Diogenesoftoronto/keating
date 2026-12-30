import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEvolutionStore } from "../src/core/teaching-evolution-store.js";
import { TEACHING_CASES } from "../shared/evolution/cases.js";
import { loadActiveTeachingRevision, readEvolutionState, runTeachingEvolution, teachingExperimentMarkdown } from "../shared/evolution/loop.js";
import { applyWikiMaintenance, emptyWiki, loadWiki, makeRoomInWiki, registerTrainingTrace, saveWiki, validateWiki, wikiAccess, type TeachingWiki, type WikiMaintainer } from "../shared/evolution/wiki.js";
import { createSkillProposer, createWikiMaintainer } from "../shared/evolution/model-adapters.js";
import { createTeachingRevision, runEpisodeBenchmark } from "../shared/evolution/benchmark.js";
import type { EpisodeJudge, EpisodeRunner, SkillProposer } from "../shared/evolution/contracts.js";

const runner: EpisodeRunner = async ({ systemPrompt }) => {
  expect(systemPrompt).not.toContain("PRIVATE_WIKI_SENTINEL");
  return { messages: [{ role: "assistant", content: "baseline" }], toolCalls: [], model: "fixture", runtime: "test" };
};
const judge: EpisodeJudge = async ({ testCase }) => testCase.rubric.map(c => ({ criterionId: c.id, passed: true, rationale: "fixture" }));
const maintainer: WikiMaintainer = async ({ wiki, training }) => {
  const index = JSON.parse(wiki.index);
  expect(index.traces.every((t: { key: string }) => t.key.endsWith("-train-incumbent"))).toBe(true);
  const old = index.patterns.find((p: { id: string }) => p.id === "check-reasoning");
  if (old) expect(await wiki.read(old.path)).toContain("PRIVATE_WIKI_SENTINEL");
  return { summary: "Refined a recurring teaching pattern.", patches: [{
    id: "check-reasoning", title: "Check reasoning", summary: "A diagnostic distinguishes recall from understanding.",
    markdown: "PRIVATE_WIKI_SENTINEL\n## Conditions\nWhen a learner claims understanding.\n## Counterexamples\nRespect a request for explanation.",
    evidenceIds: [training.results[0].id], expectedRevision: old?.revision ?? 0,
  }] };
};
const proposer: SkillProposer = async ({ wiki, training }) => {
  expect(wiki).toBeDefined();
  expect(await wiki!.read("wiki/patterns/check-reasoning.md")).toContain("PRIVATE_WIKI_SENTINEL");
  await expect(wiki!.read("../../SYSTEM.md")).rejects.toThrow("not_allowed");
  await expect(wiki!.read("raw/anything-holdout-incumbent")).rejects.toThrow("not_allowed");
  return { skill: { id: "check-reasoning", title: "Check reasoning", instructions: "Ask one diagnostic then wait.", hypothesis: "A check reveals uncertainty.",
    evidenceIds: [training.results[0].id], patternIds: ["check-reasoning"] },
    hypothesis: { id: "ignored", statement: "A check reveals uncertainty.", evidenceIds: [], status: "proposed" } };
};
async function project(fn: (store: FileEvolutionStore, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "keating-wiki-"));
  try { await fn(new FileEvolutionStore(dir), dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test("rejected skills retain patterns and impact history; a later run refines the same page", () => project(async store => {
  const input = { store, cases: TEACHING_CASES, basePrompt: "Tutor", runner, judge, maintainer, proposer };
  const first = await runTeachingEvolution(input);
  expect(first.status).toBe("rejected");
  const prior = await loadWiki(store, first.wikiRevisionId, "Tutor");
  expect(prior.patterns).toHaveLength(1);
  expect(prior.impacts[0].status).toBe("rejected");
  const second = await runTeachingEvolution({ ...input, force: true, proposer: async args => {
    const index = JSON.parse(args.wiki!.index);
    expect(JSON.parse(await args.wiki!.read(index.impacts[0].path)).status).toBe("rejected");
    return proposer(args);
  } });
  const wiki = await loadWiki(store, second.wikiRevisionId, "Tutor");
  expect(wiki.patterns).toHaveLength(1);
  expect(wiki.patterns[0].revision).toBe(2);
  expect(wiki.patterns[0].evidenceIds).toHaveLength(2);
  expect(wiki.logs).toHaveLength(2);
  expect(wiki.impacts).toHaveLength(2);
  expect((await readEvolutionState(store)).active).toBeNull();
  expect((await loadWiki(store, first.wikiRevisionId, "Tutor")).patterns[0].revision).toBe(1);
  expect((await loadWiki(store, second.wikiRevisionId, "Different persona")).patterns).toHaveLength(0);
}));

test("a failed proposer cannot erase committed wiki work or activate a procedure", () => project(async store => {
  const report = await runTeachingEvolution({ store, cases: TEACHING_CASES, basePrompt: "Tutor", runner, judge, maintainer,
    proposer: async () => { throw Error("provider failed"); } });
  expect(report.status).toBe("failed");
  const state = await readEvolutionState(store);
  expect(state.active).toBeNull();
  expect((await loadWiki(store, state.wikiRevisionId, "Tutor")).patterns).toHaveLength(1);
}));

test("an accepted experiment keeps its report and activation when its outcome cannot join the wiki", () => project(async store => {
  // The run saves its maintained pages, spends the holdout, and only then fails to add the outcome.
  const put = store.put.bind(store);
  let snapshots = 0;
  store.put = async (key, value) => {
    if (key.startsWith("wiki/") && ++snapshots === 2) throw new Error("ENOSPC");
    return put(key, value);
  };
  const report = await runTeachingEvolution({ store, cases: TEACHING_CASES, basePrompt: "Tutor", maintainer, proposer,
    runner: async (input) => ({ ...await runner(input),
      messages: [{ role: "assistant", content: input.systemPrompt.includes("Ask one diagnostic") ? "improved" : "baseline" }] }),
    judge: async ({ testCase, execution }) => testCase.rubric.map((criterion, index) => ({ criterionId: criterion.id,
      passed: execution.messages[0].content === "improved" || index !== testCase.rubric.length - 1, rationale: "fixture" })),
  });
  expect(snapshots).toBe(2);
  expect(report.status).toBe("accepted");
  expect(await store.read(`experiments/${report.id}`)).toEqual(report);
  expect((await loadActiveTeachingRevision(store))?.id).toBe(report.candidateRevisionId!);
  // The maintained pages stay current, and the report says what is missing from them.
  expect((await readEvolutionState(store)).wikiRevisionId).toBe(report.wikiRevisionId);
  expect((await loadWiki(store, report.wikiRevisionId, "Tutor")).impacts).toEqual([]);
  expect(teachingExperimentMarkdown(report)).toContain("the outcome of this experiment could not be added");
}));

test("a page refined by many experiments keeps all of its evidence", async () => {
  const revision = await createTeachingRevision("Tutor");
  let wiki = await emptyWiki("Tutor");
  for (let run = 1; run <= 30; run++) {
    const training = await runEpisodeBenchmark({ cases: TEACHING_CASES, split: "train", revision, runner, judge });
    wiki = await registerTrainingTrace(wiki, `raw/${run}-train-incumbent`, training);
    wiki = applyWikiMaintenance(wiki, { summary: "Refined.", patches: [{ id: "check-reasoning", title: "Check reasoning",
      summary: "A diagnostic distinguishes recall from understanding.", markdown: "## Conditions", evidenceIds: training.results.map(row => row.id),
      expectedRevision: run - 1 }] }, training, `run-${run}`, new Date().toISOString());
  }
  expect(wiki.patterns[0].evidenceIds).toHaveLength(30 * TEACHING_CASES.filter(item => item.split === "train").length);
});

test("a run stopped by a wiki limit says which limit", () => project(async store => {
  const page = async (training: Parameters<WikiMaintainer>[0]["training"], id: string, markdown = "Page") => ({ id, title: "Page", summary: "Page",
    markdown, evidenceIds: [training.results[0].id], expectedRevision: 0 });
  const attempt = async (patches: (training: Parameters<WikiMaintainer>[0]["training"]) => Promise<Awaited<ReturnType<typeof page>>[]>) =>
    (await runTeachingEvolution({ store, cases: TEACHING_CASES, basePrompt: "Tutor", runner, judge, proposer, force: true,
      maintainer: async ({ training }) => ({ summary: "Too much.", patches: await patches(training) }) })).reasons;
  expect(await attempt(training => Promise.all(Array.from({ length: 17 }, (_, index) => page(training, `page-${index}`))))).toEqual(["wiki_patch_budget"]);
  expect(await attempt(async training => [await page(training, "page", "x".repeat(12_001))])).toEqual(["invalid_wiki_text"]);
  expect(await attempt(async () => { throw new Error("provider said: private text"); })).toEqual(["experiment_execution_failed"]);
}));

test("maintenance rejects stale revisions, invented evidence and held-out trace registration", () => project(async store => {
  const revision = await createTeachingRevision("Tutor");
  const training = await runEpisodeBenchmark({ cases: TEACHING_CASES, split: "train", revision, runner, judge });
  const key = "raw/abc-train-incumbent";
  await store.put(key, training);
  const wiki = await registerTrainingTrace(await emptyWiki("Tutor"), key, training);
  const update = await maintainer({ wiki: wikiAccess(store, wiki), training, signal: new AbortController().signal });
  const next = applyWikiMaintenance(wiki, update, training, "abc", new Date().toISOString());
  expect(() => applyWikiMaintenance(next, update, training, "def", new Date().toISOString())).toThrow("conflict");
  const forged = structuredClone(update); forged.patches[0].evidenceIds = ["invented"];
  expect(() => applyWikiMaintenance(wiki, forged, training, "def", new Date().toISOString())).toThrow("fresh_evidence");
  const holdout = await runEpisodeBenchmark({ cases: TEACHING_CASES, split: "holdout", revision, runner, judge });
  await expect(registerTrainingTrace(wiki, "raw/abc-holdout-incumbent", holdout)).rejects.toThrow("training_only");
  // Even valid-looking raw evidence cannot be substituted after registration.
  training.results[0].execution!.messages[0].content = "tampered";
  await writeFile(join(store.directory, `${key}.json`), JSON.stringify(training));
  await expect(wikiAccess(store, wiki).read(key)).rejects.toThrow("mismatch");
}));

test("the model maintainer and proposer can inspect allowlisted evidence across bounded rounds", async () => {
  let reads = 0; let calls = 0;
  const wiki = { index: JSON.stringify({ patterns: [{ path: "wiki/patterns/check.md" }] }),
    read: async (path: string) => { expect(path).toBe("wiki/patterns/check.md"); reads++; return "evidence"; } };
  const training = await runEpisodeBenchmark({ cases: TEACHING_CASES, split: "train", revision: await createTeachingRevision("Tutor"), runner, judge });
  const complete = async ({ prompt }: { prompt: string }) => {
    calls++;
    if (calls % 2 === 1) return JSON.stringify({ read: ["wiki/patterns/check.md"] });
    expect(prompt).toContain('"content":"evidence"');
    return JSON.stringify({ summary: "No update justified", patches: [] });
  };
  await createWikiMaintainer(complete)({ wiki, training, signal: new AbortController().signal });
  await createSkillProposer(complete)({ wiki, training, incumbent: await createTeachingRevision("Tutor"), hypotheses: [], signal: new AbortController().signal });
  expect(reads).toBe(2); expect(calls).toBe(4);
  const repeating = createWikiMaintainer(async () => JSON.stringify({ read: ["wiki/patterns/check.md"] }));
  await expect(repeating({ wiki, training, signal: new AbortController().signal })).rejects.toThrow("budget");
});

/** A wiki as it stands after many experiments, without running them. */
async function wikiAfter(experiments: number, patternCount: number, size = 1): Promise<TeachingWiki> {
  const ids = (run: number) => Array.from({ length: 8 }, (_, index) => `episode-${run}-${index}-${"x".repeat(60)}`);
  const date = (day: number) => new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString();
  const digest = `sha256:${"a".repeat(64)}`;
  const skill = (run: number) => ({ id: `skill-${run}`, title: "Skill", instructions: "x".repeat(4_000 * size), hypothesis: "It helps.", evidenceIds: ids(run), patternIds: [] });
  return { ...await emptyWiki("Tutor"),
    patterns: Array.from({ length: patternCount }, (_, index) => ({ id: `page-${index}`, title: `Page ${index}`, summary: "s".repeat(500), markdown: "m".repeat(2_000), revision: 1,
      evidenceIds: Array.from({ length: experiments }, (_, run) => run + 1).filter((run) => run % patternCount === index % experiments || run > experiments - 2).flatMap(ids), updatedAt: date(index) })),
    logs: Array.from({ length: experiments }, (_, run) => ({ experimentId: String(run + 1), summary: `Run ${run + 1}`, patternIds: [`page-${run % patternCount}`] })),
    impacts: Array.from({ length: experiments }, (_, run) => ({ experimentId: String(run + 1), skillId: `skill-${run + 1}`, patternIds: [`page-${run % patternCount}`], before: null, after: skill(run + 1), status: "rejected" as const, validationMeanDelta: 0 })),
    traces: Array.from({ length: experiments }, (_, run) => ({ key: `raw/${run + 1}-train-incumbent`, digest, evidenceIds: ids(run + 1) })) };
}

test("a wiki of hundreds of experiments still fits a model's request, and its oldest experiment can be read", async () => {
  const source = await wikiAfter(400, 100, 0.1);
  const training = await runEpisodeBenchmark({ cases: TEACHING_CASES, split: "train", revision: await createTeachingRevision("Tutor"), runner, judge });
  expect(JSON.stringify(source.traces).length + JSON.stringify(source.patterns.map((p) => p.summary)).length).toBeGreaterThan(180_000);
  const wiki = wikiAccess({} as never, source);
  const index = JSON.parse(wiki.index);
  expect(index.traces.at(-1).key).toBe("raw/400-train-incumbent");
  expect(index.patterns).toHaveLength(100);
  // The pages refined last are described, the others are named.
  expect(index.patterns.filter((p: { summary?: string }) => p.summary).map((p: { id: string }) => p.id)).toEqual(Array.from({ length: 96 }, (_, page) => `page-${page + 4}`));
  const seen = new Set<string>(index.traces.map((t: { key: string }) => t.key));
  for (let page = 1; page <= index.earlierExperiments.pages; page++) for (const trace of JSON.parse(await wiki.read(`wiki/history/${page}.json`)).traces) seen.add(trace.key);
  expect(seen.size).toBe(400);
  await expect(wiki.read(`wiki/history/${index.earlierExperiments.pages + 1}.json`)).rejects.toThrow("not_allowed");

  const requests: string[] = [];
  const asks = [[index.earlierExperiments.oldestFirst, "wiki/history/2.json", "wiki/history/3.json"], ["wiki/impacts/1.json", "wiki/history/4.json"], ["wiki/history/5.json", "wiki/history/6.json", "wiki/patterns/page-1.md"]];
  const result = await createWikiMaintainer(async ({ prompt }) => {
    requests.push(prompt);
    return JSON.stringify(asks[requests.length - 1] ? { read: asks[requests.length - 1] } : { summary: "Nothing new.", patches: [] });
  })({ wiki, training, signal: new AbortController().signal });
  expect(result).toEqual({ summary: "Nothing new.", patches: [] });
  expect(Math.max(...requests.map((request) => request.length))).toBeLessThanOrEqual(180_000);
  const last = JSON.parse(requests.at(-1)!);
  expect(last.readings.map((row: { path: string }) => row.path)).toContain("wiki/patterns/page-1.md");
  expect(last.setAside).toContain("wiki/history/1.json");
});

test("a nearly full wiki lets its oldest knowledge go before a run, and says where it is", () => project(async store => {
  const small = await wikiAfter(5, 100);
  expect(makeRoomInWiki(small, "sha256:unused")).toBe(small);

  const crowded = await wikiAfter(5, 128);
  const roomier = makeRoomInWiki(crowded, `sha256:${"b".repeat(64)}`);
  expect(roomier.patterns.map((p) => p.id)).toEqual(Array.from({ length: 112 }, (_, page) => `page-${page + 16}`));
  expect(roomier.earlier).toEqual({ experiments: 0, patterns: 16, wikiRevisionId: `sha256:${"b".repeat(64)}` });

  const large = await wikiAfter(400, 20, 0.6);
  expect(JSON.stringify(large).length).toBeGreaterThan(1_600_000);
  const id = await saveWiki(store, large);
  const next = makeRoomInWiki(await loadWiki(store, id, "Tutor"), id);
  expect(JSON.stringify(next).length).toBeLessThan(1_100_000);
  expect(next.patterns).toHaveLength(20);
  expect(next.traces.at(-1)).toEqual(large.traces.at(-1)!);
  expect(next.traces.length + next.earlier!.experiments).toBe(400);
  expect((await loadWiki(store, next.earlier!.wikiRevisionId, "Tutor")).traces).toHaveLength(400);
  validateWiki(next);
}));
