/**
 * Construction of one browser teacher conversation.
 *
 * The Flue conversation's stream is wrapped, outermost first, by desktop
 * needle recall, the web memory bank, teaching adjustment and the teaching
 * draft gate. Every wrapper is told the conversation is current only while it
 * is still `agentRef.current` for the same session, so work started for a
 * replaced conversation never publishes into the next one.
 */
import flueRuntimeUrl from "virtual:keating-flue-runtime";
import type { AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { FlueConversation } from "../../keating/flue/conversation";
import { toModelMessagesWithTime } from "../../keating/flue/model-messages";
import { withTeachingDraftGate, type ReplyPacingSettings, type TeachingFollowUpTurn } from "../../keating/judgement/draft-gate";
import { createSlowFollowUpWorker, researchWithSearch, type SlowFollowUpHost } from "../../keating/judgement/slow-follow-up";
import { searchClaim } from "../../keating/judgement/claim-citation-runtime";
import { canObserveNativeSearch, resolveProviderWebSearchRoute, shouldExposeClientWebSearch } from "../../keating/provider-web-search";
import type { TeachingDraftSnapshot } from "@keating/learner-contracts";
import { clearTeachingDraftStatus, projectTeachingDraftSnapshot, publishTeachingDraftContent, publishTeachingDraftStatus, publishTeachingSearchFailure } from "../../keating/judgement/draft-status";
import { hostedSearchFailure, type HostedSearchFailure } from "../../notorganic-provider/gateway-failure";
import { rememberTurnReceipt } from "../../keating/judgement/turn-receipts";
import { rememberNextQuestionSuggestion } from "../../keating/judgement/next-question-suggestions";
import { teachingDraftEvidence } from "../../keating/judgement/draft-evidence";
import { loadActiveWork } from "../../keating/judgement/active-work-host";
import { createWebActivityLearning } from "../../keating/judgement/activity-learning";
import { createTeachingAdjustmentController, withTeachingAdjustment, type TeachingAdjustmentController } from "../../keating/judgement/teaching-adjustment";
import { createDesktopNeedleRecall, withDesktopNeedleRecall } from "../../keating/needle-retrieval";
import { createWebMemoryAdmission, withWebMemoryBank } from "../../keating/judgement/memory-admission";
import { createLearningIntelligence, withLearningIntelligence } from "../../keating/learning-intelligence/runtime";
import { notOrganicPublicClient } from "../../notorganic-provider";
import { createKeatingTools, type KeatingToolsOptions } from "../../keating/browser-tools";
import { loadAgentRuntimeConfig } from "../../keating/agent-runtime";
import { keatingLifecycle } from "../../keating/lifecycle";
import { loadLearnerContext } from "../../keating/learner-context";
import { appendKeatingPortableCatalog, authorKeatingBrowserAgent, type DelegationRequest } from "../../keating/portable-agent";
import { loadCompleteLearnerStartupContext, runSessionStartHooks } from "../../keating/session-start-hooks";
import type { WebSpeechSettings } from "../../keating/speech";
import { registerKeatingWebMcp } from "../../keating/webmcp";
import { loadKeatingUiSettings } from "../../keating/ui-settings";
import { getProviderApiKey, getSelectableModels } from "../../lib/provider-models";
import { recordSessionHook } from "../../lib/session-debug";
import { hybridStreamFn, notOrganicSearchSession } from "../keating-stream";
import { keatingStorage, sessions } from "../keating-storage";
import { availableToolsFor, type ToolOptionsFactory } from "./agent-tools";
import type { AgentHostRefs, SessionStartRecord } from "./host-refs";
import { runPortableBrowserDelegate } from "./portable-delegate";
import { sessionHasSettledReply } from "./session-records";
import { buildAgentSystemPrompt } from "./system-prompt";
import { checkReplyClaims } from "../../keating/judgement/claim-citations";
import { claimCheckDependencies } from "../../keating/judgement/claim-citation-runtime";
import { saveClaimCheck } from "../../keating/judgement/claim-citation-store";
import { learningMessageId } from "../../keating/learning-intelligence/source-navigation";
import { noteTurnDraft, noteTurnExtraction, noteTurnMemoryDecisions, noteTurnReceipt, setTurnJudgementSink } from "../../keating/judgement/turn-ledger";

export type PortableHosts = Parameters<typeof authorKeatingBrowserAgent>[0]["hosts"];

export function portableHostsFor(model: Model<Api>, thinkingLevel: ThinkingLevel): PortableHosts {
  return {
    delegate: (request: DelegationRequest, signal?: AbortSignal) =>
      runPortableBrowserDelegate(
        request,
        model,
        thinkingLevel,
        signal,
      ),
    resolveMcpConnection: async () => [],
  };
}

export interface TeachingConversation {
  agent: FlueConversation;
  adjustment: TeachingAdjustmentController;
  memory: ReturnType<typeof createWebMemoryAdmission>;
  recall: ReturnType<typeof createDesktopNeedleRecall>;
  intelligence: ReturnType<typeof createLearningIntelligence>;
}

export function createTeachingConversation({
  refs,
  sessionId,
  nextState,
  tools,
}: {
  refs: AgentHostRefs;
  sessionId: string;
  nextState: Partial<AgentState>;
  tools: readonly unknown[];
}): TeachingConversation {
  const isLive = () => refs.agentRef.current === agent && refs.sessionIdRef.current === sessionId;
  const latestLearnerMessage = () =>
    [...agent.context.messages].reverse().find(message => message.role === "user" || message.role === "user-with-attachments");
  const adjustment = createTeachingAdjustmentController({
    sessionId,
    source: () => ({ messages: agent.context.messages,
      current: isLive(),
      streaming: agent.context.isStreaming,
      model: `${agent.context.model.provider}/${agent.context.model.id}` }),
  });
  setTurnJudgementSink(record => keatingStorage.putTurnJudgement(record));
  const memory = createWebMemoryAdmission({
    sessions,
    current: isLive,
    onDecisions: (decisions, scope, committed) => noteTurnMemoryDecisions(sessionId, decisions, scope, committed),
    requestIdentity: () => JSON.stringify({ model: [agent.context.model.provider, agent.context.model.id],
      profile: agent.context.systemPrompt,
      learner: latestLearnerMessage() }),
  });
  const recall = createDesktopNeedleRecall({
    store: sessions,
    onRetrieved: (result, current) => {
      // The desktop judge and tutor share a native inference lease. Start
      // optional admission only after the reply releases that lease.
      void agent.whenIdle().then(() => { if (current()) memory.review(result, current); }).catch(() => {});
    },
    current: isLive,
    // Only compared in this volatile closure; no token enters the recall
    // corpus, model payload, persisted index, logs or provider prompt.
    identity: () => { try { const current = notOrganicPublicClient()?.getSession(); return current ? current.id ?? current.accessToken : "local"; } catch { return "unavailable"; } },
    requestIdentity: () => JSON.stringify({
      model: [agent.context.model.provider, agent.context.model.id],
      learner: latestLearnerMessage(),
    }),
  });
  const intelligence = createLearningIntelligence({
    sessionId, sessions, current: isLive, ready: () => !agent.context.isStreaming, messages: () => agent.context.messages,
    history: async () => {
      const [checks, reviews, decks] = await Promise.all([keatingStorage.getQuestionChecks(), keatingStorage.getCardReviews(), keatingStorage.getDecks()]);
      return { checks, reviews, decks };
    },
    reviewMemory: (candidates, model, current) => memory.reviewExtracted(candidates, model, current),
    onExtraction: ({ messageTimestamp, ...extraction }) => noteTurnExtraction(sessionId, messageTimestamp, extraction),
  });
  clearTeachingDraftStatus(sessionId);
  const recordReceipt = (messageTimestamp: number, snapshot: TeachingDraftSnapshot, activeWork?: import("@keating/learner-contracts").ActiveWork) => {
    try { noteTurnReceipt(sessionId, messageTimestamp, snapshot); } catch { /* Diagnostics only. */ }
    rememberTurnReceipt(sessionId, messageTimestamp, projectTeachingDraftSnapshot(snapshot));
    void keatingStorage.recordTeachingDraftReceipt({
      id: `${sessionId}:${messageTimestamp}`,
      sessionId,
      messageTimestamp,
      createdAt: Date.now(),
      snapshot: projectTeachingDraftSnapshot(snapshot),
      ...(activeWork ? { activeWork } : {}),
    }).catch(() => { /* Review receipts are diagnostic; publication does not depend on them. */ });
  };
  // Optional per-role models from settings ("provider/id"); resolved once per value, else the learner's model.
  const roleModels = new Map<string, Model<Api> | null>();
  const roleModel = (key: string): Model<Api> | undefined => {
    if (!key) return undefined;
    if (!roleModels.has(key)) {
      roleModels.set(key, null);
      void getSelectableModels().then(models => {
        roleModels.set(key, models.find(candidate => `${candidate.provider}/${candidate.id}` === key) ?? null);
      }).catch(() => {});
    }
    return roleModels.get(key) ?? undefined;
  };
  const pacing = (): ReplyPacingSettings => {
    const settings = loadKeatingUiSettings();
    const fastModel = roleModel(settings.fastModel);
    const slowModel = roleModel(settings.slowModel);
    return { mode: settings.replyPacing, slowReasoning: settings.slowReasoning,
      ...(fastModel ? { fastModel } : {}), ...(slowModel ? { slowModel } : {}) };
  };
  // The background check's direction for the next follow-up turn; never a saved message.
  let pendingFollowUp: TeachingFollowUpTurn | undefined;
  let followUpRunning = false;
  const fastSnapshots = new Map<number, TeachingDraftSnapshot>();
  const followUpHost: SlowFollowUpHost = {
    isLive,
    isBusy: () => agent.context.isStreaming,
    whenIdle: () => agent.whenIdle(),
    learnerMessagesAfter: timestamp => agent.context.messages.filter(message =>
      (message.role === "user" || message.role === "user-with-attachments") && message.timestamp > timestamp).length,
    research: async (prompt, signal, replyTimestamp) => {
      const settings = loadKeatingUiSettings();
      const hosted = notOrganicSearchSession();
      if (settings.webSearch === "off" || hosted?.ready === false) return null;
      const model = roleModel(settings.slowModel) ?? agent.context.model as Model<Api>;
      const apiKey = await getProviderApiKey(model.provider);
      // Hosted search rides inside the model call; otherwise (Not Organic, custom providers) Keating runs the search.
      const clientSearch = shouldExposeClientWebSearch(model);
      const hostedSearch = !clientSearch && canObserveNativeSearch(model.api)
        && resolveProviderWebSearchRoute(model, Boolean(apiKey)).kind === "native";
      if (!clientSearch && !hostedSearch) return null;
      let hostedSearchExecuted = false;
      let rejected: HostedSearchFailure | undefined;
      const result = await researchWithSearch(prompt, {
        hostedSearchExecuted: () => hostedSearchExecuted,
        // Never prompts for sign-in or permission: this runs in the background.
        ...(clientSearch ? { search: async (query, searchSignal) => {
          try {
            return await searchClaim(query, searchSignal);
          } catch (error) {
            if (hosted && !searchSignal.aborted) {
              const { NotOrganicAuthorizationError } = await import("../../notorganic-provider/authorization-contract");
              if (error instanceof NotOrganicAuthorizationError) rejected ??= hostedSearchFailure(error);
            }
            return null;
          }
        } } : {}),
        generate: async (messages, tools, roundSignal) => (await hybridStreamFn(model,
          { systemPrompt: "You check a tutor's reply for accuracy and missing facts.", messages: [...messages], tools: [...tools] },
          { signal: roundSignal, apiKey, sessionId, reasoning: settings.slowReasoning, hostedWebSearch: hostedSearch,
            ...(hostedSearch ? { onHostedSearchEvidence: () => { hostedSearchExecuted = true; } } : {}) })).result(),
      }, signal);
      const latest = agent.context.messages.at(-1);
      if (rejected && !result?.searched && !signal.aborted && isLive() && latest?.role === "assistant" && latest.timestamp === replyTimestamp) {
        publishTeachingSearchFailure(sessionId, rejected);
      }
      return result;
    },
    post: request => {
      const last = agent.context.messages.at(-1);
      if (!isLive() || agent.context.isStreaming || last?.role !== "assistant" || ["error", "aborted"].includes(last.stopReason)) return false;
      pendingFollowUp = { kind: request.kind, note: request.note, turn: request.turn };
      followUpRunning = true;
      void agent.continueAfterReply().catch(() => { /* A failed follow-up leaves the fast reply as published. */ })
        .finally(() => { pendingFollowUp = undefined; followUpRunning = false; });
      return true;
    },
    record: (messageTimestamp, { checks, judgementMs, followUp }) => {
      const snapshot = fastSnapshots.get(messageTimestamp);
      if (!snapshot) return;
      fastSnapshots.delete(messageTimestamp);
      const status = checks.some(check => check.status === "fail") ? "fail" as const
        : checks.some(check => check.status === "unknown") ? "unknown" as const : "pass" as const;
      // Recorded like a reviewed draft's checks, so Settings and diagnostics show them.
      recordReceipt(messageTimestamp, { ...snapshot, selectedAttempt: 1, attempt: 1, followUp,
        attempts: [{ attempt: 1, reasoning: snapshot.reasoning, standard: snapshot.standard, variant: "default",
          generationMs: snapshot.elapsedMs, judgementMs, status, checks }] });
    },
  };
  const followUps = createSlowFollowUpWorker(followUpHost);
  const activityLearning = createWebActivityLearning({
    sessionId,
    source: keatingStorage,
    current: isLive,
  });
  const draftGate = withTeachingDraftGate(hybridStreamFn, {
    sessionId,
    // Without the learner's own control, Jev may choose any level up to high.
    maxReasoning: () => loadKeatingUiSettings().manualReasoning ? undefined : "high",
    basePrompt: () => refs.systemPromptBaseRef.current,
    isCurrent: isLive,
    // Compare only inside this round. A receipt belongs to the learner message
    // and sign-in that produced it, even if the chat remains open across a switch.
    requestIdentity: () => JSON.stringify([latestLearnerMessage()?.timestamp, notOrganicPublicClient()?.turnOwner() ?? null]),
    activityLearning: activityLearning.select,
    activityLearningState: activityLearning.turnSettings,
    onPublished: activityLearning.published,
    evidence: async latestSubmission => {
      const [profile, activeWork, presentations] = await Promise.all([
        loadCompleteLearnerStartupContext(keatingStorage),
        loadActiveWork(keatingStorage, sessionId),
        // The resource review counts what this session has shown; a failed read only skips it.
        keatingStorage.getOpenUiPresentations(sessionId).catch(() => null),
      ]);
      // Passages Clairic grounded are checkable sources, so a reply citing
      // them as [text](#ref-…) is verified against the original wording.
      const references = intelligence.references().map(reference => ({
        id: reference.id, url: `#${reference.id}`, text: `${reference.kind} passage from this conversation: ${reference.anchor.quote}`,
      }));
      return { ...teachingDraftEvidence(profile, sessionId, latestSubmission), activeWork, ...(references.length ? { sources: references } : {}),
        ...(presentations ? { resourcePresentations: presentations.map(record => ({ component: record.component, presentedAt: record.createdAt })) } : {}) };
    },
    onProgress: snapshot => { publishTeachingDraftStatus(sessionId, snapshot, followUpRunning); try { noteTurnDraft(sessionId, snapshot); } catch { /* Diagnostics only. */ } },
    captureDraftContent: () => loadKeatingUiSettings().showDeveloperDetails,
    onDraftContent: candidate => publishTeachingDraftContent(sessionId, candidate),
    pacing,
    takeFollowUp: () => { const next = pendingFollowUp; pendingFollowUp = undefined; return next; },
    onReleasedReply: release => {
      if (release.suggestNextQuestion) rememberNextQuestionSuggestion(sessionId, release.messageTimestamp);
      // A fast reply's checks start now; only a follow-up message waits for the chat to be idle.
      if (release.fast) {
        fastSnapshots.set(release.messageTimestamp, release.fast.snapshot);
        void followUps.start({ messageTimestamp: release.messageTimestamp, releasedAt: Date.now(), text: release.text,
          turn: release.fast.turn, judge: release.fast.judge });
      }
      // An already-unverified reply shows its caveat; the check only adds work there.
      if (release.unverified) return;
      void agent.whenIdle().then(async () => {
        if (!isLive()) return;
        const index = agent.context.messages.findIndex(message => message.role === "assistant" && message.timestamp === release.messageTimestamp);
        if (index < 0) return;
        const messageId = learningMessageId(agent.context.messages[index], index);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60_000);
        try {
          const result = await checkReplyClaims(release.text, release.sources, claimCheckDependencies(), controller.signal);
          if (isLive() && (result.status !== "unchecked" || result.sources.length > 0)) saveClaimCheck(sessionId, messageId, result);
        } finally { clearTimeout(timer); }
      }).catch(() => { /* A failed follow-up check leaves the reply as published. */ });
    },
    onReceipt: receipt => recordReceipt(receipt.messageTimestamp, receipt.snapshot, receipt.activeWork),
  });
  const agent: FlueConversation = new FlueConversation({
    initialState: nextState,
    convertToLlm: (messages) => toModelMessagesWithTime(messages),
    streamFn: withDesktopNeedleRecall(withWebMemoryBank(withLearningIntelligence(withTeachingAdjustment(draftGate, adjustment), intelligence), memory), recall),
    sessionId,
  }, flueRuntimeUrl);
  agent.getApiKey = (provider: string) => getProviderApiKey(provider);
  agent.context.tools = [...tools] as typeof agent.context.tools;
  return { agent, adjustment, memory, recall, intelligence };
}

/**
 * Returns the step every send awaits before reaching the model: wait for the
 * previous session's bookkeeping, run session-start hooks once for a session
 * that has not yet been answered, and fold their context into the prompt.
 */
export function createSessionStartContextLoader({
  refs,
  agent,
  sessionId,
  record,
  learnerBookkeeping,
  courseContext,
}: {
  refs: AgentHostRefs;
  agent: FlueConversation;
  sessionId: string;
  record: SessionStartRecord;
  learnerBookkeeping: () => Promise<void>;
  courseContext: KeatingToolsOptions["course"];
}): () => Promise<void> {
  const sessionAlreadyAnswered = sessionHasSettledReply(agent.context.messages);
  return async () => {
    // Navigation stays immediate; a new teaching turn still sees feedback
    // and session-end records from the conversation we left.
    await learnerBookkeeping().catch(() => {});
    if (!record.context && sessionAlreadyAnswered) return;
    record.promise ??= (async () => {
      const hookStartedAt = performance.now();
      recordSessionHook("session-start-hooks", "started", { sessionId });
      try {
        await keatingLifecycle.emit({
          type: "session_start",
          sessionId,
        });
        const context = await runSessionStartHooks(keatingStorage);
        recordSessionHook(
          "session-start-hooks",
          "completed",
          { sessionId, contextCharacters: context.length },
          Math.round(performance.now() - hookStartedAt),
        );
        return context;
      } catch (error) {
        recordSessionHook(
          "session-start-hooks",
          "failed",
          { sessionId, error: error instanceof Error ? error.message : String(error) },
          Math.round(performance.now() - hookStartedAt),
        );
        throw error;
      }
    })();
    record.context = await record.promise;
    agent.context.systemPrompt = appendKeatingPortableCatalog(buildAgentSystemPrompt(
      refs.speechEnabledRef.current,
      refs.systemPromptBaseRef.current,
      loadLearnerContext(),
      record.context,
      refs.agentRuntimeRef.current,
      courseContext,
      undefined,
      refs.document,
    ));
  };
}

/**
 * NodePod is the browser-only local sandbox. Once it boots, re-author the
 * conversation's tools for the sandbox runtime, unless the conversation has
 * been replaced in the meantime.
 */
export function refreshToolsForNodePod({
  refs,
  agent,
  sessionId,
  resolvedModel,
  portableHosts,
  speechSettings,
  courseContext,
  toolOptions,
  bootNodePod,
}: {
  refs: AgentHostRefs;
  agent: FlueConversation;
  sessionId: string;
  resolvedModel: Model<Api>;
  portableHosts: PortableHosts;
  speechSettings: WebSpeechSettings;
  courseContext: KeatingToolsOptions["course"];
  toolOptions: ToolOptionsFactory;
  bootNodePod: () => Promise<unknown>;
}): void {
  bootNodePod()
    .then((pod) => {
      if (!pod || !refs.agentRef.current) return;
      return loadAgentRuntimeConfig(true)
        .then(async (runtime) => ({
          runtime,
          tools: await createKeatingTools(
            keatingStorage,
            toolOptions(speechSettings, runtime),
          ),
        }))
        .then(async ({ runtime, tools: refreshedTools }) => {
          if (refs.agentRef.current !== agent) return;
          refs.agentRuntimeRef.current = runtime;
          const availableTools = await availableToolsFor(
            refreshedTools,
            runtime,
            speechSettings.enabled,
            agent.context.model as Model<Api>,
          );
          const refreshedPrompt = buildAgentSystemPrompt(
            speechSettings.enabled,
            refs.systemPromptBaseRef.current,
            loadLearnerContext(),
            refs.sessionStartContextRef.current.context,
            runtime,
            courseContext,
            undefined,
            refs.document,
          );
          const refreshed = await authorKeatingBrowserAgent({
            instanceId: `browser-teacher-${sessionId}-nodepod`,
            modelKey: `${resolvedModel.provider}/${resolvedModel.id}`,
            systemPrompt: refreshedPrompt,
            tools: availableTools,
            hosts: portableHosts,
          });
          if (refs.agentRef.current !== agent) return;
          agent.context.tools = [...refreshed.tools];
          agent.context.systemPrompt = refreshed.systemPrompt;
          if (!refs.document) registerKeatingWebMcp(keatingStorage, availableTools).catch(
            console.warn,
          );
        });
    })
    .catch(console.warn);
}
