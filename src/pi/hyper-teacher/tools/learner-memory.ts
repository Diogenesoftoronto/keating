import { forgetLearnerMemory, groundLearnerMemoryEvidence, LEARNER_MEMORY_CATEGORIES, rememberLearnerMemory, type LearnerMemoryInput } from "../../../core/learner-memory.js";
import { addressMisconception, recordMisconception, updateLearnerState } from "../../../core/learner-state.js";
import { learnerStatePath } from "../../../core/paths.js";
import { resolveTopic } from "../../../core/topics.js";
import { getCwd, keatingToolMaker } from "./shared.js";

const REQUIRED: Record<string, string[]> = {
  remember_learner_profile: ["category", "value", "source", "evidence"],
  forget_learner_profile: ["belief_id"],
  note_misconception: ["topic", "misconception", "status", "evidence"],
};

export const learnerMemoryTools = [
  keatingToolMaker("remember_learner_profile", "remember_learner_profile",
    "Selectively preserve useful learner context from ordinary conversation; the learner need not say 'remember'. Record stated interests, motivations or communication preferences, or tentative observations supported by their actual words. A normal question may show current study context, never permanent ability or mastery. Do not save every turn, temporary requests, sensitive facts or inferred demographic/medical/psychological traits. Explicit means the learner stated the fact, not verified truth. Observations stay tentative. Use supersedes_id from saved context to correct a fact; do not add a contradictory duplicate.",
    { category: { type: "string", enum: [...LEARNER_MEMORY_CATEGORIES] }, value: { type: "string", minLength: 1, maxLength: 240 },
      source: { type: "string", enum: ["explicit", "observed"] },
      evidence: { type: "string", minLength: 1, maxLength: 500, description: "Exact supporting quote from a learner message in this session. Do not quote assistant text or invent evidence." },
      confidence: { type: "number", minimum: 0, maximum: 1, description: "Optional for observed facts; capped at 0.65, default 0.45." },
      supersedes_id: { type: "string", description: "Exact saved fact ID being corrected; replaced in active memory." } },
    async (params, ctx) => {
      const fact = await rememberLearnerMemory(ctx?.cwd ?? getCwd(), params as unknown as LearnerMemoryInput, ctx?.sessionManager);
      return { content: [{ type: "text", text: JSON.stringify({ status: "remembered", fact }) }], details: { fact } };
    }),
  keatingToolMaker("forget_learner_profile", "forget_learner_profile",
    "Remove one saved learner fact by its exact ID when the learner asks to forget it. Removes that fact and evidence from active profile memory; does not erase historical conversation transcripts or separately stated biography text.",
    { belief_id: { type: "string", description: "Exact active fact ID from learner context or learner_state." } },
    async (params, ctx) => {
      const result = await forgetLearnerMemory(ctx?.cwd ?? getCwd(), String(params.belief_id ?? ""));
      return { content: [{ type: "text", text: JSON.stringify({ status: "forgotten", ...result,
        scope: "Active profile fact and evidence removed; historical conversations and separate biography unchanged." }) }] };
    }),
  keatingToolMaker("note_misconception", "note_misconception",
    "Keep a misconception the learner has shown in their own words, so that a later session can come back to it, or mark a saved one as put right once they have explained it correctly themselves. Not for a slip, a blank, a guess, or something you only suspect. Answers graded with grade_quiz carry their own misconception field.",
    { topic: { type: "string", minLength: 1, maxLength: 120, description: "The topic it belongs to." },
      misconception: { type: "string", minLength: 1, maxLength: 320, description: "What the learner seems to believe, in one sentence. To mark one as put right, repeat the saved wording exactly." },
      status: { type: "string", enum: ["shown", "put-right"], description: "shown: their words show it. put-right: they have now given a right account without being handed it." },
      evidence: { type: "string", minLength: 1, maxLength: 500, description: "Exact quote from what the learner wrote in this session, in a message or an activity, that shows the status. For 'shown', the full text of a wrong option they chose will do. Never your own words." } },
    async (params, ctx) => {
      const topic = resolveTopic(String(params.topic ?? "")).slug;
      const misconception = String(params.misconception ?? "").trim(), evidence = String(params.evidence ?? "").trim();
      if (!topic || !misconception || !evidence) throw new Error("note_misconception_incomplete");
      // An option taken can show a wrong idea. It is no account of the right one, so putting right needs their own words.
      groundLearnerMemoryEvidence(ctx?.sessionManager, evidence, { choices: params.status === "shown" });
      let known = true;
      await updateLearnerState(learnerStatePath(ctx?.cwd ?? getCwd()), (state) => {
        if (params.status === "put-right") known = addressMisconception(state, topic, misconception, evidence);
        else recordMisconception(state, topic, misconception, evidence);
      });
      if (!known) throw new Error("note_misconception_unknown: repeat the topic and wording of a saved misconception exactly");
      return { content: [{ type: "text", text: `${params.status === "put-right" ? "Put right" : "Kept to come back to"} (${topic}): ${misconception} Their words: “${evidence}”` }] };
    }),
].map((tool) => ({ ...tool, parameters: { ...tool.parameters, required: REQUIRED[tool.name] } }));
