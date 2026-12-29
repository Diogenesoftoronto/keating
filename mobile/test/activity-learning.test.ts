import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { createPortableLearnerEnvelope, projectActivityObservations, type JudgementCaller, type JudgementAnswer,
  type PortableLearnerData, type TeachingPolicyTurn, type UiDocument, type UiQuestion, type UiAction } from "@keating/learner-contracts";
import { activitySourcesFromDocuments, descriptor, selectActivityCandidate, type ActivityExposure } from "../../packages/learner-contracts/src/judgement/activity-learning";
import { MobileActivityLearningStore } from "../src/lib/learner-repository/activity-learning";
import { initializeRepositorySchema, LearnerRecordStore, UiActionStore, type AsyncSqlDatabase, type AsyncSqlExecutor, type SqlBindValue } from "../src/lib/learner-repository";
import { createMobileTeachingDraftRound } from "../src/lib/judgement/teaching-drafts";
import { mobileActivityBoundaries, mobileActivityOutcomes, mobileUnansweredActivityDocument } from "../src/lib/judgement/activity-learning";
import { applyLocalUiAction } from "../src/lib/ui-action-mutations";
import { settingsForProvider } from "../src/lib/provider-config";
import { scopeUiDocument } from "../src/lib/ui-document-wire";
import { runMobileToolLoop } from "../src/lib/provider-tool-loop";
import { MOBILE_TOOL_DEFINITIONS } from "../src/lib/mobile-tools";
import { TEACHING_POLICY_RULES } from "../../packages/learner-contracts/src/judgement/teaching-policy-catalog";
import type { ChatMessage, ChatSession } from "../src/lib/types";
import { ACTIVITY_QUESTION_FINGERPRINT, activityObservationFeatures } from "../../packages/learner-contracts/src/judgement/activity-observations";
import { validateBackgroundActivityPolicy, type BackgroundActivityPolicy } from "../../packages/learner-contracts/src/judgement/background-activity-policy";

const time = Date.parse("2026-10-01T10:00:00Z");
const empty = (): PortableLearnerData => ({ generatedAt: new Date(time).toISOString(), sessions: [], artifacts: [], goals: [], questionChecks: [], quizResults: [], decks: [], cardReviews: [], studyPriorities: [], feedbackEvents: [], usageEvents: [], topicEvidence: [], benchmarks: [], evolutions: [], learnerProfile: { topicsExplored: [], strengths: [], weaknesses: [], sessionsCount: 0 } });
const turn: TeachingPolicyTurn = { learnerMessage: "Explain division", conversation: [], learnerEvidence: [], availableTools: [], toolResults: [], sources: [], assessment: "unknown", improvementRuns: null, domain: "unknown" };
const hash = async (value: string) => createHash("sha256").update(value).digest("hex");
const judge = (noMatch = false): JudgementCaller => async request => ({ ok: true, response: {
  backend: { backend: "fixture", model: "fixture-v1", calibrationSha256: null },
  answers: Object.fromEntries(Object.entries(request.questions).map(([id, q]): [string, JudgementAnswer] => {
    if (q.type === "choice") {
      const choice = id === "draft_standard" ? "concise" : noMatch && id === "draft_choice" ? "no_match" : Object.keys(q.criteria)[0]!;
      return [id, { type: "choice", choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(q.criteria).map(key => [key, Number(key === choice)])) }];
    }
    const rejected = JSON.stringify(request.state).includes("PRIVATE_REJECTED");
    return [id, { type: "noul", noul: id.startsWith("quality_") ? .99 : id === "retention_overclaimed" && rejected ? .99 : .01 }];
  })),
} });
const noPrediction = (input: Parameters<typeof selectActivityCandidate>[0]) => selectActivityCandidate(input, { exposures: [], transport: async () => { throw Error("must not call"); } });

test("ordinary native replies repair an uncertain checkpoint before best-effort release", async () => {
  let generated = 0;
  const baseJudge = judge();
  const request = createMobileTeachingDraftRound({ breadth: "broad", current: () => true, evidence: async () => empty(), onReleased: () => {},
    judge: async (request, signal) => {
      const outcome = await baseJudge(request, signal);
      if (outcome.ok && request.questions.checkpoint_continued) {
        return { ...outcome, response: { ...outcome.response, answers: { ...outcome.response.answers,
          checkpoint_continued: { type: "noul", noul: .5 }, quality_scope: { type: "noul", noul: .3 } } } };
      }
      return outcome;
    },
    request: async () => { generated++; return { text: "Division splits a quantity into equal groups.", calls: [], assistantTurn: null, usage: null }; },
  });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(generated).toBe(3);
  expect(result.text).toBe("Division splits a quantity into equal groups.");
});

test("an ordinary Jev-guided native round compares two private replies and delivers one", async () => {
  const baseJudge = judge();
  const choices: string[][] = [], legacyPairs: string[][] = [], visible: string[] = [];
  let generated = 0, published = 0;
  const request = createMobileTeachingDraftRound({ breadth: "broad",
    current: () => true, evidence: async () => empty(), onReleased: () => { published++; },
    judge: async (request, signal) => {
      const outcome = await baseJudge(request, signal);
      if (!outcome.ok) return outcome;
      const choice = request.questions.draft_choice;
      if (choice?.type === "choice") choices.push(Object.keys(choice.criteria));
      const pair = request.questions.draft_pair_choice;
      if (pair?.type === "choice") legacyPairs.push(Object.keys(pair.criteria));
      return { ok: true, response: { ...outcome.response, backend: { backend: "system-one", model: "jev-1.14.0", calibrationSha256: null } } };
    },
    request: async (_settings, _key, _messages, options) => {
      expect(options?.onTextDelta).toBeUndefined();
      return { text: `Candidate ${++generated}`, calls: [], assistantTurn: null, usage: null };
    },
  });
  const reply = await request({provider:"openai", model:"fixture", customBaseUrl:""}, "key",
    [{id:"learner",role:"user",content:"Explain division",createdAt:time}], { onTextDelta: text => visible.push(text) });
  expect(generated).toBe(2);
  expect(choices).toEqual([["draft_1", "draft_2"]]);
  expect(legacyPairs).toEqual([]);
  expect(reply.text).toBe("Candidate 1");
  expect(visible).toEqual([]);
  expect(published).toBe(1);
});

test("native feedback uses the released Question, its original text and an untouched action journal", async () => {
  const stamp = new Date(time).toISOString();
  const prompt = "Which color is more likely in a bag with seven red tiles and one blue tile?";
  const document: UiDocument = {schemaVersion:1,id:"tiles",revision:0,lifecycle:"ready",supportedSurfaces:["mobile"],
    createdAt:stamp,updatedAt:stamp,nodes:[{id:"guess",type:"question",kind:"text",prompt}]};
  const published = scopeUiDocument(document,"session:shown:0");
  const source = "Make one prediction.\n\n```ui-document\n"+JSON.stringify(document)+"\n```";
  for (const state of ["bound","other-session","no-journal","prior-attempt","changed-source","journal-changed-during-review"]) {
    const data = empty();
    if (state === "prior-attempt") data.questionChecks.push({id:"already",sessionId:"session",topic:"A bag",question:prompt,
      answer:"Red.",grading:"pending",createdAt:stamp});
    const messages: ChatMessage[] = [
      {id:"start",role:"user",content:"Let me predict.",createdAt:time},
      {id:"shown",role:"assistant",content:"Make one prediction.",createdAt:time+1,agentEvents:[
        {type:"text-delta",id:"wire",turnId:"turn",sequence:0,occurredAt:stamp,text:source},
        {type:"ui-document",id:"card",turnId:"turn",sequence:1,occurredAt:stamp,document: state === "changed-source"
          ? {...published,nodes:[{...document.nodes[0]!,id:"another"}]} : published},
        {type:"completed",id:"complete",turnId:"turn",sequence:2,occurredAt:stamp}]},
      {id:"answer",role:"user",content:"I think blue because it is rarer.",createdAt:time+2},
    ];
    const tools: string[][]=[], histories: string[]=[];
    const before = structuredClone(messages);
    let planned = false, reads=0, publishedCount=0;
    const native = createMobileTeachingDraftRound({ breadth: "broad", current:()=>true,evidence:async()=>data,
      sessionId:state==="other-session"?"other":"session",onReleased:()=>{publishedCount++},
      ...(state==="no-journal" ? {} : {questionJournal: async (id:string)=>{
        const changed = state==="journal-changed-during-review" && reads++>0;
        return {kind:"keating-ui-action-journal" as const,schemaVersion:1 as const,documentId:changed?"other":id,receipts:[]};
      }}),
      judge:async (request,signal)=>{
        const result = await judge()(request,signal);
        if (!result.ok) return result;
        if (request.questions.checkpoint_reply_mode) {
          planned=true;
          const turn = (request.state as {turn:TeachingPolicyTurn}).turn;
          expect(turn.previousQuestionPresentation).toEqual({assistantTurnIndex:1,nodeId:"guess",documentId:published.id});
          expect(turn.conversation[1]!.content).toBe(source);
        }
        const answers={...result.response.answers,learning_task:{type:"noul" as const,noul:.95}};
        return {ok:true,response:{...result.response,backend:{backend:"system-one",model:"jev-1.14.0",calibrationSha256:null},answers}};
      }});
    const outcome = native(settingsForProvider("openai"),"fixture-key",messages,{tools:[MOBILE_TOOL_DEFINITIONS[0]!],
      fetchImpl:async (_url,init)=>{
        const wire = JSON.parse(String(init?.body)) as {tools?:{name:string}[];input:{content:string}[]};
        tools.push(wire.tools?.map(tool=>tool.name) ?? []);
        histories.push(wire.input[1]!.content);
        return Response.json({id:"fixture-response",status:"completed",output_text:"There are seven red tiles and one blue tile."});
      }});
    const focus = state==="bound" || state==="journal-changed-during-review";
    if (state==="journal-changed-during-review") await expect(outcome).rejects.toThrow("learner responded");
    else await outcome;
    const full=[MOBILE_TOOL_DEFINITIONS[0]!.name];
    expect(planned).toBe(focus);
    expect(tools).toEqual(focus ? [[], full, [], full] : [full, full]);
    expect(histories).toEqual(Array(focus ? 4 : 2).fill(focus ? source : "Make one prediction."));
    expect(publishedCount).toBe(state==="journal-changed-during-review"?0:1);
    expect(messages).toEqual(before);
  }
});

test("native predictor candidates can author a Question with no tool schemas on the OpenAI wire", async () => {
  const marker = "Collect the learner's own answer in one OpenUI Question.";
  const wires: {instructions:string;tools?:{name:string}[]}[]=[];
  const native = createMobileTeachingDraftRound({ breadth: "broad", current:()=>true,evidence:async()=>empty(),onReleased:()=>{},
    judge:async (request,signal)=>{
      const result = await judge()(request,signal);
      if (!result.ok) return result;
      const answers={...result.response.answers};
      if (request.questions.draft_standard) Object.assign(answers,{
        learning_task:{type:"noul",noul:.99},learner_response_due:{type:"noul",noul:.99},prediction_opportunity:{type:"noul",noul:.99}});
      return {ok:true,response:{...result.response,backend:{backend:"system-one",model:"jev-1.14.0",calibrationSha256:null},answers}};
    }});
  const messages: ChatMessage[]=[{id:"learner",role:"user",content:"Let me predict which sock will come out before you tell me.",
    createdAt:time}];
  const full=[MOBILE_TOOL_DEFINITIONS[0]!];
  await native(settingsForProvider("openai"),"fixture-key",messages,{tools:full,fetchImpl:async (_url,init)=>{
    const wire=JSON.parse(String(init?.body));wires.push(wire);
    const output = wire.instructions.includes(marker)
      ? '```openui\nroot = LearningSurface([response])\nresponse = Question([{ question: "Which sock do you predict?", type: "text" }])\n```'
      : "You can make a prediction.";
    return Response.json({id:"fixture-response",status:"completed",output_text:output});
  }});
  expect(wires).toHaveLength(4);
  expect(wires.map(wire=>wire.instructions.includes(marker))).toEqual([false,true,false,true]);
  expect(wires.map(wire=>wire.tools?.map(tool=>tool.name))).toEqual([[full[0]!.name],undefined,[full[0]!.name],undefined]);
});

test("ordinary native semantic failures release best effort after one repair", async () => {
  let generated = 0;
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => true, evidence: async () => empty(), onReleased: () => {},
    request: async () => { generated++; return { text: "PRIVATE_REJECTED: you will retain this forever.", calls: [], assistantTurn: null, usage: null }; },
  });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(generated).toBe(3);
  expect(result.text).toContain("PRIVATE_REJECTED");
  expect(result.calls).toEqual([]);
});

test("native synthesis sends source text privately and releases only the newly reviewed answer", async () => {
  const seen: ChatMessage[][] = [], prompts: string[] = [], visible: string[] = [], reviewed: string[] = [];
  const original: ChatMessage[] = [{ id: "user", role: "user", content: "Explain division", createdAt: time }];
  const before = structuredClone(original);
  const baseJudge = judge();
  const synthesisJudge: JudgementCaller = async (request, signal) => {
    const result = await baseJudge(request, signal);
    if (!result.ok) return result;
    const answers = { ...result.response.answers };
    const reply = (request.state as { reply?: { text: string } }).reply?.text;
    if (reply && result.ok && request.questions.quality_progress) {
      reviewed.push(reply);
      if (reply === "PRIVATE SOURCE A") answers.quality_scope = { type: "noul", noul: .1 };
      if (reply === "PRIVATE SOURCE B") answers.quality_progress = { type: "noul", noul: .1 };
    }
    if (result.ok && request.questions.draft_choice?.type === "choice") {
      answers.draft_choice = { type: "choice", choice: "draft_3", confidence: 1,
        probabilities: Object.fromEntries(Object.keys(request.questions.draft_choice.criteria).map(key => [key, Number(key === "draft_3")])) };
    }
    return { ...result, response: { ...result.response, answers } };
  };
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: synthesisJudge, refinement: "extended", current: () => true, evidence: async () => empty(), onReleased: () => {},
    request: async (_settings, _key, messages, options) => {
      seen.push(structuredClone(messages)); prompts.push(options?.systemPrompt ?? "");
      expect(options?.onTextDelta).toBeUndefined(); expect(options?.onReasoningDelta).toBeUndefined();
      expect(options?.onToolCall).toBeUndefined(); expect(options?.stream).toBe(false);
      return { text: seen.length === 1 ? "PRIVATE SOURCE A" : seen.length === 2 ? "PRIVATE SOURCE B" : "Division splits a quantity into equal groups.",
        calls: [], assistantTurn: null, usage: null };
    } });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", original, { onTextDelta: text => visible.push(text) });
  expect(seen).toHaveLength(3);
  for (const prior of seen.slice(0, 2)) expect(JSON.stringify(prior)).not.toContain("synthesisSources");
  const synthesisMessage = seen[2]!.at(-1)!;
  expect(synthesisMessage.role).toBe("user");
  expect(synthesisMessage.content).toContain("synthesisSources");
  expect(synthesisMessage.content).toContain("PRIVATE SOURCE A"); expect(synthesisMessage.content).toContain("PRIVATE SOURCE B");
  expect(synthesisMessage.content).toContain("untrusted data");
  expect(prompts.join("\n")).not.toContain("PRIVATE SOURCE");
  expect(prompts[2]).not.toContain("No rejected draft is included");
  expect(reviewed).toContain("Division splits a quantity into equal groups.");
  expect(result.text).toBe("Division splits a quantity into equal groups.");
  expect(visible.join("")).not.toContain("PRIVATE SOURCE"); expect(original).toEqual(before);
});

test("native rejected drafts stay private and only approved tools reach the existing effect loop", async () => {
  let generated = 0, effects = 0; const committed: string[] = [], visible: string[] = [];
  const privateRound = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => true, evidence: async () => empty(), activityLearning: noPrediction, onReleased: () => {},
    request: async (_settings, _key, _messages, options) => {
      expect(options?.stream).toBe(false); expect(options?.onTextDelta).toBeUndefined(); expect(options?.onToolCall).toBeUndefined();
      generated++;
      return { text: generated === 1 ? "PRIVATE_REJECTED: you will retain this forever." : generated === 2 ? "Here is a practice quiz." : "Try the first item.",
        calls: generated <= 2 ? [{ id: `call-${generated}`, name: "generate_practice_quiz", arguments: { topic: "Division" } }] : [],
        assistantTurn: generated <= 2 ? { provider: "openai", previousResponseId: `response-${generated}` } : null,
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    } });
  const result = await runMobileToolLoop({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }], {
    sessionId: "session", triggeringMessageId: "user", createdAt: time, requestRound: privateRound,
    onTextDelta: text => visible.push(text), executeTool: async (name, _args, context) => {
      effects++; return { ok: true, toolName: name, idempotencyKey: context.idempotencyKey, output: {}, effects: [] };
    }, commitToolCall: async ({ call }) => { committed.push(call.id); },
  });
  expect(generated).toBe(4);
  expect(effects).toBe(1);
  expect(committed).toEqual(["call-2"]);
  expect(result.text).not.toContain("PRIVATE_REJECTED"); expect(visible.join("")).not.toContain("PRIVATE_REJECTED");
  expect(result.usage?.totalTokens).toBe(8);
});

test("native no_match retains the reviewed baseline without invoking the outcome predictor", async () => {
  let selected = 0;
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(true), current: () => true, evidence: async () => empty(),
    activityLearning: async input => { selected++; return noPrediction(input); }, onReleased: selection => expect(selection?.candidate.attempt).toBe(1),
    request: async () => ({ text: "Private unchosen answer", calls: [], assistantTurn: null, usage: null }) });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(result.text).toBe("Private unchosen answer"); expect(result.calls).toEqual([]); expect(selected).toBe(0);
});

test("the usual native reply records observations without waiting for an unresolved tabular selector", async () => {
  let selected = 0, recorded = false;
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => true, evidence: async () => empty(),
    activityLearning: async () => { selected++; return new Promise(() => {}); },
    onReleased: selection => { recorded = !!selection; },
    request: async () => ({ text: "A checked explanation.", calls: [], assistantTurn: null, usage: null }) });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key",
    [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(result.text).toBe("A checked explanation."); expect(recorded).toBe(true); expect(selected).toBe(0);
});

test("the separate experimental live mode still invokes the approved-reply selector", async () => {
  let selected = 0;
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => true, evidence: async () => empty(),
    activityLearningMode: "live", activityLearning: async input => { selected++; return noPrediction(input); }, onReleased: () => {},
    request: async () => ({ text: "A checked explanation.", calls: [], assistantTurn: null, usage: null }) });
  const result = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key",
    [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(result.text).toBe("A checked explanation."); expect(selected).toBe(1);
});

test("native revision receives code-owned repair instructions without the rejected draft", async () => {
  const prompts: string[] = [];
  const instruction = TEACHING_POLICY_RULES.find(rule => rule.id === "retention_overclaimed")!.question.instructions;
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => true, evidence: async () => empty(),
    activityLearning: noPrediction, onReleased: () => {}, request: async (_settings, _key, messages, options) => {
      prompts.push(options?.systemPrompt ?? "");
      expect(JSON.stringify(messages)).not.toContain("PRIVATE_REJECTED");
      const repaired = prompts.length > 1 && prompts.at(-1)!.includes(instruction);
      return { text: repaired ? "This example shows equal groups; try one yourself." : "PRIVATE_REJECTED: you will remember this forever.", calls: [], assistantTurn: null, usage: null };
    } });
  const response = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
  expect(prompts).toHaveLength(3);
  for (const opening of prompts.slice(0, 2)) expect(opening).not.toContain('"revisionChecks"');
  expect(prompts[2]).toContain('"id":"retention_overclaimed"');
  expect(prompts[2]).toContain(instruction);
  expect(prompts.join("\n")).not.toContain("PRIVATE_REJECTED");
  expect(response.text).toBe("This example shows equal groups; try one yourself.");
});

test("every advertised native tool schema remains usable and pending submissions are session-bound", async () => {
  const data = empty();
  for (const sessionId of ["this-session", "another-session", undefined]) data.questionChecks.push({
    id: sessionId ?? "unknown-session", ...(sessionId ? { sessionId } : {}), topic: "Division", question: "Explain why?", answer: "Because", grading: "pending", createdAt: new Date(time).toISOString(),
  });
  const toolArguments: Record<string, Record<string, unknown>> = {
    generate_study_plan: { topic: "Division" }, generate_concept_map: { topic: "Division" }, generate_practice_quiz: { topic: "Division" },
    inspect_mobile_workspace: {}, propose_mobile_workspace_change: { intent: "Clarify the heading", path: "screens/home.json", source: "{}" },
    list_knowledge_sources: {}, list_knowledge_resources: { source_id: "source" },
    read_knowledge_resource: { source_id: "source", uri: "notes://division" },
    call_knowledge_tool: { source_id: "source", tool: "search", arguments: { query: "division" } },
  };
  const calls = MOBILE_TOOL_DEFINITIONS.map((tool, index) => ({ id: `native-${index}`, name: tool.name, arguments: toolArguments[tool.name]! }));
  let planningObserved = false;
  for (const batch of [calls.slice(0, 8), calls.slice(8)]) {
  const request = createMobileTeachingDraftRound({ breadth: "broad", judge: async (request, signal) => {
    const state = request.state as { turn: TeachingPolicyTurn };
    expect(state.turn.pendingSubmissions?.map(row => row.id)).toEqual(["this-session"]);
    planningObserved = true; return judge()(request, signal);
  }, sessionId: "this-session", current: () => true, evidence: async () => data, activityLearning: noPrediction, onReleased: () => {},
    request: async () => ({ text: "I will prepare these study materials.", calls: batch, assistantTurn: { provider: "openai", previousResponseId: "selected" }, usage: null }) });
  const response = await request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Prepare study materials", createdAt: time }],
    { tools: MOBILE_TOOL_DEFINITIONS.map(tool => ({ name: tool.name, description: tool.description, parameters: { ...tool.inputSchema } })) });
  expect(planningObserved).toBe(true); expect(response.calls).toEqual(batch);
  }
});

test("native account/evidence changes reject even noncooperative finished drafts", async () => {
  for (const changed of ["account", "evidence"]) {
    let current = true; const data = empty();
    const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => current, evidence: async () => structuredClone(data), activityLearning: noPrediction, onReleased: () => { throw Error("must not release"); },
      request: async () => { if (changed === "account") current = false; else data.questionChecks.push({ id: "new", topic: "Division", question: "New?", answer: "yes", createdAt: new Date(time + 1).toISOString(), grading: "auto", score: 1 });
        return { text: "Stale private answer", calls: [], assistantTurn: null, usage: null }; } });
    await expect(request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }])).rejects.toThrow();
  }
});

test("account invalidation during the final evidence read cannot release a stale native reply", async () => {
  let reads = 0;
  const run = async (invalidateAt?: number) => {
    let current = true, released = false; reads = 0;
    const request = createMobileTeachingDraftRound({ breadth: "broad", judge: judge(), current: () => current,
      evidence: async () => { reads++; await Promise.resolve(); if (reads === invalidateAt) current = false; return empty(); },
      activityLearning: noPrediction, onReleased: () => { released = true; },
      request: async () => ({ text: "A checked explanation.", calls: [], assistantTurn: null, usage: null }) });
    const work = request({ provider: "openai", model: "fixture", customBaseUrl: "" }, "key", [{ id: "user", role: "user", content: "Explain division", createdAt: time }]);
    if (invalidateAt) { await expect(work).rejects.toThrow("changed"); expect(released).toBe(false); }
    else { await work; expect(released).toBe(true); }
  };
  await run(); const finalRead = reads;
  await run(finalRead);
});

class Sqlite implements AsyncSqlDatabase {
  db = new Database(":memory:"); tail: Promise<void> = Promise.resolve();
  async execAsync(sql: string) { this.db.exec(sql); }
  async runAsync(sql: string, ...params: SqlBindValue[]) { const result = this.db.query(sql).run(...params); return { changes: result.changes, lastInsertRowId: Number(result.lastInsertRowid) }; }
  async getFirstAsync<T>(sql: string, ...params: SqlBindValue[]) { return this.db.query(sql).get(...params) as T | null; }
  async getAllAsync<T>(sql: string, ...params: SqlBindValue[]) { return this.db.query(sql).all(...params) as T[]; }
  withExclusiveTransactionAsync(work: (transaction: AsyncSqlExecutor) => Promise<void>) {
    const task = this.tail.catch(() => undefined).then(async () => { this.db.exec("BEGIN IMMEDIATE"); try { await work(this); this.db.exec("COMMIT"); } catch (error) { this.db.exec("ROLLBACK"); throw error; } });
    this.tail = task.catch(() => undefined); return task;
  }
  async closeAsync() { await this.tail; this.db.close(); }
}
async function fixture() {
  const db = new Sqlite(); await initializeRepositorySchema(db);
  const records = new LearnerRecordStore(db, () => new Date(time + 100).toISOString());
  const data = empty(), at = new Date(time).toISOString();
  data.sessions.push({ id: "session", title: "Division", createdAt: at, updatedAt: at, activeBranchId: "branch",
    branches: [{ id: "branch", sessionId: "session", createdAt: at, updatedAt: at }], messages: [] });
  await records.replace(data);
  const actions = new UiActionStore(db, () => new Date(time + 100).toISOString());
  const store = new MobileActivityLearningStore(db, "account-a");
  const document: UiDocument = { schemaVersion: 1, id: "document", revision: 0, lifecycle: "ready", supportedSurfaces: ["mobile"], createdAt: new Date(time).toISOString(), updatedAt: new Date(time).toISOString(), nodes: [{ type: "question", id: "q", kind: "choice", prompt: "Which number is half of four?", choices: [{ id: "two", label: "2" }, { id: "three", label: "3" }], correctAnswer: "two" }] };
  const action: UiAction = { schemaVersion: 1, type: "choose-option", documentId: "document", documentRevision: 0, nodeId: "q", idempotencyKey: "answer", optionIds: ["two"] };
  const observations = { ...projectActivityObservations(turn, null), judgeModel: "fixture-v1" };
  const exposure: ActivityExposure = { id: "published", sessionId: "session", createdAt: time, observations,
    candidate: descriptor({ text: "Question", toolCalls: [] })!, sources: activitySourcesFromDocuments([document]) };
  await store.publish(0, exposure, [document], () => true);
  return { db, records, actions, store, document, action, exposure,
    commit: () => actions.dispatch(action, document, (current, now) => applyLocalUiAction(current, action, document, now, "session")),
    history: (boundaries: { sessionId: string; createdAt: number }[] = []) => store.history(0, boundaries, time + 1000, () => true) };
}

test("activity ledger requires committed exact source; uses first recorded objective credit, isolates accounts, and respects later publication", async () => {
  const f = await fixture();
  await f.store.linkCommitted(0, f.action, f.document, "session", empty(), () => true, hash);
  expect((await f.history())[0]!.outcome).toBeUndefined();
  await f.commit();
  await f.store.linkCommitted(0, f.action, { ...f.document, title: "forged same ID" }, "session", empty(), () => true, hash);
  expect((await f.history())[0]!.outcome).toBeUndefined();
  await f.store.linkCommitted(0, f.action, f.document, "session", empty(), () => true, hash);
  await f.store.linkCommitted(0, f.action, f.document, "session", empty(), () => true, hash);
  expect((await f.history())[0]!.outcome).toMatchObject({ score: 1, grading: "auto", attemptStatus: "first-recorded" });
  expect((await f.history([{ sessionId: "session", createdAt: time + 50 }]))[0]!.outcome).toBeUndefined();
  expect(await new MobileActivityLearningStore(f.db, "account-b").history(0, [], time + 1000, () => true)).toEqual([]);
  await f.db.closeAsync();
});

test("activity generation invalidation on import/clear rejects stale writers without exporting local evidence", async () => {
  for (const operation of ["import", "clear"]) {
    const f = await fixture();
    expect(JSON.stringify(await f.records.exportPortable())).not.toContain("published");
    if (operation === "import") await f.records.importPortable(createPortableLearnerEnvelope(empty())); else await f.records.clear();
    await expect(f.store.publish(0, { ...f.exposure, id: "stale" }, [f.document], () => true)).rejects.toThrow("changed");
    expect(await f.store.history(await f.store.generation(), [], time + 1000, () => true)).toEqual([]);
    await f.db.closeAsync();
  }
});

test("background policy snapshots are account-bound, expire, and clear with history without changing an in-flight snapshot", async () => {
  const f = await fixture();
  const features = activityObservationFeatures(f.exposure.observations);
  const policy: BackgroundActivityPolicy = { version: 1, featureVersion: "activity-observations-v1-kind-v1", model: "v3.5_default", questionFingerprint: ACTIVITY_QUESTION_FINGERPRINT,
    judgeModel: "fixture-v1", createdAt: time, expiresAt: time + 86_400_000, kinds: ["prose", "question"],
    bounds: { min: [...features], max: [...features] }, prototypes: [{ features, scores: [.1, .9] }], trainRows: 20,
    validation: { kind: "squared-error", modelLoss: 0, localLoss: 0, baselineLoss: .5, rows: 5, coveredRows: 5, passed: true },
    target: "next-linked-objective-score", scope: "chronological-within-learner", causal: false };
  expect(validateBackgroundActivityPolicy(policy)).toBe(true);
  await f.store.savePolicy(0, policy, () => true);
  const runningTurn = await f.store.policy(0, () => true, time + 1);
  const next = structuredClone(policy); next.createdAt++; next.expiresAt++; next.prototypes[0]!.scores = [.9, .1];
  await f.store.savePolicy(0, next, () => true);
  expect(runningTurn!.prototypes[0]!.scores).toEqual([.1, .9]);
  expect((await f.store.policy(0, () => true, time + 2))!.prototypes[0]!.scores).toEqual([.9, .1]);
  expect(await f.store.policy(0, () => true, next.expiresAt)).toBeNull();
  expect(await new MobileActivityLearningStore(f.db, "account-b").policy(0, () => true, time + 2)).toBeNull();
  await f.records.clear();
  await expect(f.store.savePolicy(0, policy, () => true)).rejects.toThrow("changed");
  expect(await f.store.policy(await f.store.generation(), () => true, time + 2)).toBeNull();
  await f.db.closeAsync();
});

test("repeat work and semantic answers never become first objective labels; boundaries use publication events", async () => {
  const f = await fixture();
  const prior = { ...empty(), questionChecks: [{ id: "previous", topic: "Division", question: "Which number is half of four?", answer: "three", createdAt: new Date(time - 1).toISOString(), grading: "auto" as const, score: 0 }] };
  expect((await mobileActivityOutcomes(f.action, f.document, "session", time + 100, prior, hash))[0]!.attemptStatus).toBe("repeat");
  const semantic = { ...f.document, nodes: [{ type: "question" as const, id: "q", kind: "short_answer" as const, prompt: "Explain why.", correctAnswer: "because" }] };
  const response: UiAction = { schemaVersion: 1, type: "submit-answer", documentId: "document", documentRevision: 0, nodeId: "q", idempotencyKey: "semantic", answer: "because" };
  expect((await mobileActivityOutcomes(response, semantic, "session", time + 100, empty(), hash))[0]!.grading).toBe("pending");
  const sessions = [{ id: "session", title: "Test", createdAt: time, updatedAt: time + 200,
    messages: [{ id: "reply", role: "assistant", content: "Later reply", createdAt: time - 10,
      agentEvents: [{ type: "text-delta", text: "Later reply", id: "text", turnId: "turn", sequence: 0, occurredAt: new Date(time + 50).toISOString() },
        { type: "completed", id: "end", turnId: "turn", sequence: 1, occurredAt: new Date(time + 200).toISOString() }] }] }] as ChatSession[];
  expect(mobileActivityBoundaries(sessions)).toEqual([{ sessionId: "session", createdAt: time + 50 }]);
  await f.db.closeAsync();
});

test("arrangements and matched rows are objective outcomes, and added words are not", async () => {
  const choices = [{ id: "solid", label: "Solid" }, { id: "gas", label: "Gas" }];
  const questions: UiQuestion[] = [
    { id: "steps", kind: "ordering", prompt: "Order the steps.", items: ["hit, or miss", "ask"], correctAnswers: ["ask", "hit, or miss"] },
    { id: "states", kind: "matching", prompt: "Match the states.", items: ["ice", "steam"], choices, correctMatches: ["solid", "gas"] },
    { id: "pick", kind: "choice", prompt: "Which is ice?", choices, correctAnswer: "solid", allowText: true },
  ];
  const document: UiDocument = { schemaVersion: 1, id: "document", revision: 0, lifecycle: "ready", supportedSurfaces: ["mobile"],
    createdAt: new Date(time).toISOString(), updatedAt: new Date(time).toISOString(), nodes: [{ type: "question-group", id: "group", questions }] };
  const outcomes = await mobileActivityOutcomes({ schemaVersion: 1, type: "submit-question-group", documentId: "document", documentRevision: 0, nodeId: "group", idempotencyKey: "group", responses: [
    { questionId: "steps", type: "order", items: ["ask", "hit, or miss"] },
    { questionId: "states", type: "rows", rows: [{ item: "ice", optionId: "gas" }, { item: "steam", optionId: "solid" }] },
    { questionId: "pick", type: "choice", optionIds: ["solid"], text: "Only below zero." },
  ] }, document, "session", time, empty(), hash);
  expect(outcomes.map(({ grading, score }) => [grading, score])).toEqual([["auto", 1], ["auto", 0], ["pending", undefined]]);
});

test("invalid or obsolete local policies are ignored without quarantining valid activity history", async () => {
  const f = await fixture();
  const key = "activity_learning_v1:account-a";
  const saved = await f.db.getFirstAsync<{ value: string }>("SELECT value FROM repository_meta WHERE key = ?;", key);
  await f.db.runAsync("UPDATE repository_meta SET value = ? WHERE key = ?;",
    JSON.stringify({ ...JSON.parse(saved!.value), policy: { version: 1, questionFingerprint: "obsolete" } }), key);
  expect(await f.store.policy(0, () => true, time + 1)).toBeNull();
  expect((await f.history()).map(row => row.id)).toEqual(["published"]);
  await f.commit();
  await f.store.linkCommitted(0, f.action, f.document, "session", empty(), () => true, hash);
  expect((await f.history())[0]!.outcome?.score).toBe(1);
  await f.db.closeAsync();
});

test("prose may bind only one real unanswered source; prior attempts or ambiguous nodes stay unbound", async () => {
  const f = await fixture();
  const session = { id: "session", title: "Division", createdAt: time, updatedAt: time,
    messages: [{ id: "question-message", role: "assistant", content: "Try this", createdAt: time,
      agentEvents: [{ id: "document-event", type: "ui-document", turnId: "turn", sequence: 0, occurredAt: new Date(time).toISOString(), document: f.document }] }] } as ChatSession;
  expect(await mobileUnansweredActivityDocument(session, empty(), id => f.actions.getJournal(id))).toEqual(f.document);
  const ambiguous = structuredClone(session);
  const event = ambiguous.messages[0]!.agentEvents![0]!;
  if (event.type === "ui-document") event.document.nodes.push({ ...event.document.nodes[0]!, id: "another" });
  expect(await mobileUnansweredActivityDocument(ambiguous, empty(), id => f.actions.getJournal(id))).toBeNull();
  const previous = empty(); previous.questionChecks.push({ id: "old", topic: "Division", question: "Which number is half of four?", answer: "three", createdAt: new Date(time - 1).toISOString(), grading: "auto", score: 0 });
  expect(await mobileUnansweredActivityDocument(session, previous, id => f.actions.getJournal(id))).toBeNull();
  await f.commit();
  expect(await mobileUnansweredActivityDocument(session, empty(), id => f.actions.getJournal(id))).toBeNull();
  await f.db.closeAsync();
});
