import { readFile } from "node:fs/promises";
import { LearnerProfile, LearnerState, QuizResultRecord, TopicDefinition } from "./types.js";
import { clamp } from "./util.js";
import { learnerProfileNameFromPath } from "./learner-profile-selection.js";
import { createFile, saveJsonState, withLock } from "./state-file.js";
import { resolveTopic } from "./topics.js";

const DEFAULT_LEARNER_STATE: Omit<LearnerState, "id"> = {
  coveredTopics: [],
  identifiedMisconceptions: [],
  feedback: [],
  quizResults: [],
  sessions: [],
  profile: {
    id: "default",
    priorKnowledge: 0.5,
    abstractionComfort: 0.5,
    analogyNeed: 0.5,
    dialoguePreference: 0.5,
    diagramAffinity: 0.5,
    persistence: 0.5,
    transferDesire: 0.5,
    anxiety: 0.3
  }
};

function defaultLearnerState(name?: string): LearnerState {
  const state = JSON.parse(JSON.stringify({ id: "learner-1", ...DEFAULT_LEARNER_STATE })) as LearnerState;
  if (name !== undefined) state.id = state.profile.id = name;
  return state;
}

/** Fill in what an older or hand-written file leaves out. People write named profiles themselves, so those are checked in full. */
function parseLearnerState(parsed: unknown, name: string | undefined): LearnerState {
  const label = name ?? "learner.json";
  const defaults = defaultLearnerState(name);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`Invalid learner profile ${label}: expected an object.`);
  const value = parsed as Record<string, unknown>;
  if (value.profile !== undefined && (!value.profile || typeof value.profile !== "object" || Array.isArray(value.profile))) {
    throw new Error(`Invalid learner profile ${label}: profile must be an object.`);
  }
  for (const key of ["coveredTopics", "identifiedMisconceptions", "feedback", "quizResults", "sessions"] as const) {
    if (value[key] !== undefined && !Array.isArray(value[key])) throw new Error(`Invalid learner profile ${label}: ${key} must be an array.`);
  }
  const profile = value.profile as Record<string, unknown> | undefined;
  if (name !== undefined) {
    if (profile?.background !== undefined && typeof profile.background !== "string") throw new Error(`Invalid learner profile ${name}: background must be text.`);
    for (const key of Object.keys(defaults.profile).filter((key) => key !== "id")) {
      if (profile?.[key] !== undefined && (typeof profile[key] !== "number" || !Number.isFinite(profile[key]) || Number(profile[key]) < 0 || Number(profile[key]) > 1)) {
        throw new Error(`Invalid learner profile ${name}: ${key} must be a number from 0 to 1.`);
      }
    }
    if ((value.id !== undefined && (typeof value.id !== "string" || !value.id.trim())) ||
      (profile?.id !== undefined && (typeof profile.id !== "string" || !profile.id.trim()))) throw new Error(`Invalid learner profile ${name}: ids must be nonempty text.`);
  }
  const state = { ...defaults, ...value, profile: { ...defaults.profile, ...profile } } as LearnerState;
  state.coveredTopics = state.coveredTopics.filter(Boolean);
  coverSavedQuizzes(state);
  return state;
}

/** Quizzes saved before a quiz counted as coverage still cover their topics. */
function coverSavedQuizzes(state: LearnerState): void {
  const known = new Set(state.coveredTopics.map((topic) => topic.slug));
  const missing = (state.quizResults ?? [])
    .filter((quiz) => typeof quiz?.topic === "string" && Number.isFinite(quiz.score) && Number.isFinite(Date.parse(quiz.timestamp)))
    .filter((quiz) => !known.has(resolveTopic(quiz.topic).slug))
    .sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
  for (const quiz of missing) coverQuizzedTopic(state, quiz);
}

/**
 * A named profile that cannot be read is an error to repair. The unnamed one
 * starts afresh instead, and `saveLearnerState` keeps the unreadable file.
 */
export async function loadLearnerState(filePath: string): Promise<LearnerState> {
  const name = learnerProfileNameFromPath(filePath);
  let parsed: unknown;
  try { parsed = JSON.parse(await readFile(filePath, "utf8")); }
  catch (error) {
    if (name === undefined || (error as NodeJS.ErrnoException).code === "ENOENT") return defaultLearnerState(name);
    throw new Error(`Cannot load learner profile ${name}: expected a valid JSON learner-state object.`, { cause: error });
  }
  try { return parseLearnerState(parsed, name); }
  catch (error) {
    if (name === undefined) return defaultLearnerState();
    throw error;
  }
}

export async function saveLearnerState(filePath: string, state: LearnerState): Promise<void> {
  const name = learnerProfileNameFromPath(filePath);
  await saveJsonState(filePath, state, (saved) => parseLearnerState(saved, name));
}

/** Change the saved state one writer at a time, so tools and terminals that finish together all keep their change. */
export async function updateLearnerState(filePath: string, change: (state: LearnerState) => void): Promise<LearnerState> {
  return withLock(`${filePath}.lock`, "The learner profile is being saved elsewhere. Try again in a moment.", async () => {
    const state = await loadLearnerState(filePath);
    change(state);
    await saveLearnerState(filePath, state);
    return state;
  }, 5_000);
}

/** Create a selected profile once; validate existing user-edited files without rewriting them. */
export async function ensureNamedLearnerState(filePath: string): Promise<void> {
  if (learnerProfileNameFromPath(filePath) === undefined) return;
  const state = await loadLearnerState(filePath);
  await createFile(filePath, `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

export function recordTopicCoverage(
  state: LearnerState,
  topic: TopicDefinition,
  masteryEstimate: number,
  seenAt: string = new Date().toISOString()
): LearnerState {
  const existing = state.coveredTopics.find(t => t.slug === topic.slug);
  if (existing) {
    existing.lastSeen = seenAt;
    existing.masteryEstimate = clamp(masteryEstimate);
    existing.sessionCount += 1;
  } else {
    state.coveredTopics.push({
      slug: topic.slug,
      domain: topic.domain,
      lastSeen: seenAt,
      masteryEstimate: clamp(masteryEstimate),
      sessionCount: 1
    });
  }
  return state;
}

/** A quiz is also a visit to its topic, and the only thing here that says how well the topic is known. */
function coverQuizzedTopic(state: LearnerState, quiz: QuizResultRecord): void {
  const topic = resolveTopic(quiz.topic);
  const before = state.coveredTopics.find((covered) => covered.slug === topic.slug)?.masteryEstimate;
  const mastery = typeof before === "number" && Number.isFinite(before) ? before * 0.6 + quiz.score * 0.4 : quiz.score;
  recordTopicCoverage(state, topic, mastery, quiz.timestamp);
}

/**
 * Topics the learner has reacted to and never been quizzed on, the latest
 * last. A reaction is about a reply, so it leaves mastery unknown; confusion
 * the learner has not taken back is still a reason to return to the topic.
 */
export function feedbackOnlyTopics(
  state: Pick<LearnerState, "coveredTopics" | "feedback">
): Array<Omit<LearnerState["coveredTopics"][number], "masteryEstimate"> & { masteryEstimate: null; confused: boolean }> {
  const covered = new Set(state.coveredTopics.map((topic) => topic.slug));
  const topics = new Map<string, ReturnType<typeof feedbackOnlyTopics>[number]>();
  for (const feedback of state.feedback) {
    const label = typeof feedback?.topic === "string" ? feedback.topic.trim() : "";
    if (!label || label === "general") continue;
    const { slug, domain } = resolveTopic(label);
    if (covered.has(slug)) continue;
    const sessionCount = (topics.get(slug)?.sessionCount ?? 0) + 1;
    topics.delete(slug);
    topics.set(slug, { slug, domain, lastSeen: feedback.timestamp, masteryEstimate: null, sessionCount, confused: feedback.signal === "confused" });
  }
  return [...topics.values()];
}

/** `evidence` is what the learner wrote that shows it. One seen again after it was put right is open again. */
export function recordMisconception(
  state: LearnerState,
  topic: string,
  misconception: string,
  evidence?: string
): LearnerState {
  const noted = evidence === undefined ? {} : { evidence, notedAt: new Date().toISOString() };
  const existing = state.identifiedMisconceptions.find(
    m => m.topic === topic && m.misconception === misconception
  );
  if (existing) {
    if (evidence === undefined) return state;
    Object.assign(existing, noted, { addressed: false });
    delete existing.addressedAt;
    delete existing.addressedEvidence;
    // The newest are what a later session is told of first.
    state.identifiedMisconceptions.splice(state.identifiedMisconceptions.indexOf(existing), 1);
    state.identifiedMisconceptions.push(existing);
  } else {
    state.identifiedMisconceptions.push({ topic, misconception, addressed: false, ...noted });
  }
  return state;
}

/** The learner has given a right account of it, in the words of `evidence`. False when nothing like it was noted. */
export function addressMisconception(state: LearnerState, topic: string, misconception: string, evidence: string): boolean {
  const existing = state.identifiedMisconceptions.find((saved) => saved.topic === topic && saved.misconception === misconception);
  if (!existing) return false;
  Object.assign(existing, { addressed: true, addressedAt: new Date().toISOString(), addressedEvidence: evidence });
  return true;
}

export function recordFeedback(
  state: LearnerState,
  topic: string,
  signal: "thumbs-up" | "thumbs-down" | "confused",
  comment?: string
): LearnerState {
  state.feedback.push({
    topic,
    timestamp: new Date().toISOString(),
    signal,
    comment
  });
  return state;
}

export function recordQuizResult(
  state: LearnerState,
  topicSlug: string,
  correct: number,
  total: number,
  id?: string
): LearnerState {
  if (total <= 0) return state;
  if (!state.quizResults) state.quizResults = [];
  if (id !== undefined && state.quizResults.some((saved) => saved?.id === id)) return state;
  const quiz: QuizResultRecord = {
    ...(id !== undefined ? { id } : {}),
    topic: topicSlug,
    timestamp: new Date().toISOString(),
    correct,
    total,
    score: clamp(correct / total)
  };
  state.quizResults.push(quiz);
  coverQuizzedTopic(state, quiz);
  return state;
}

export function recordSessionStart(state: LearnerState, sessionId?: string): LearnerState {
  if (!state.sessions) state.sessions = [];
  state.sessions.push({
    ...(sessionId ? { sessionId } : {}),
    startedAt: new Date().toISOString(),
    topicsCovered: []
  });
  return state;
}

/** Another terminal may have started a visit since, so a chat that has an id closes its own. */
export function recordSessionEnd(
  state: LearnerState,
  topicsCovered: string[],
  sessionId?: string
): LearnerState {
  if (!state.sessions) state.sessions = [];
  const current = sessionId === undefined
    ? state.sessions[state.sessions.length - 1]
    : state.sessions.filter((session) => session.sessionId === sessionId).at(-1);
  if (current && !current.endedAt) {
    current.endedAt = new Date().toISOString();
    current.topicsCovered = topicsCovered;
  }
  return state;
}

import { piCompleteJson } from "./pi-agent.js";

export async function buildProfileFromFeedback(cwd: string, state: LearnerState): Promise<LearnerProfile> {
  if (state.feedback.length === 0) return { ...state.profile };

  const prompt = `You are updating a learner's pedagogical profile based on their history.
Current Profile: ${JSON.stringify(state.profile, null, 2)}
Recent Feedback: ${JSON.stringify(state.feedback, null, 2)}
Covered Topics: ${JSON.stringify(state.coveredTopics, null, 2)}

Given this feedback, how should the learner's traits (priorKnowledge, abstractionComfort, analogyNeed, dialoguePreference, diagramAffinity, persistence, transferDesire, anxiety) be updated? Each trait is a scalar from 0.0 to 1.0. 
Respond ONLY with a JSON object exactly matching the LearnerProfile schema (include all fields, even 'id'). Use thoughtful inferences. For example, if they are confused frequently, they may need more analogies and less abstraction. If they give thumbs-up on highly formal topics, they have high abstraction comfort.`;

  try {
    const updated = await piCompleteJson<LearnerProfile>(cwd, prompt, { thinking: "low" });
    return {
      ...updated,
      id: state.profile.id // Preserve ID
    };
  } catch (error) {
    console.error("Failed to dynamically update profile, falling back to current:", error);
    return { ...state.profile };
  }
}
