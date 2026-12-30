import type {
  BenchmarkResult,
  Domain,
  EngagementPolicy,
  EvolutionCandidate,
  LearnerProfile,
  MapElitesGrid,
  MapElitesRun,
  SimulationWeights,
  TeacherPolicy,
  TopicDefinition,
} from "../../shared/pedagogy/types.js";

export type {
  BenchmarkResult,
  BenchmarkTopicTrace,
  BenchmarkTrace,
  CandidateDecision,
  Domain,
  EngagementPolicy,
  EvolutionCandidate,
  LearnerProfile,
  LessonPhase,
  LessonPlan,
  MapElitesCell,
  MapElitesGrid,
  MapElitesRun,
  PolicyDelta,
  SimulationWeights,
  TeacherPolicy,
  TeachingSimulation,
  TopicBenchmark,
  TopicDefinition,
} from "../../shared/pedagogy/types.js";

export interface QuizResultRecord {
  /** Set for a quiz that can be handed in again after a lost connection; it still counts once. */
  id?: string;
  topic: string;
  timestamp: string;
  /** Points earned; partial credit allowed, so may be fractional. */
  correct: number;
  total: number;
  /** correct / total, clamped to [0, 1]. */
  score: number;
}

export interface RealLearnerOutcome {
  learnerId: string;
  topic: string;
  feedbackSignal: "thumbs-up" | "thumbs-down" | "confused";
  quizScore: number | null;
  sessionDurationMs: number | null;
  masteryEstimate: number;
  outcomeScore: number;
}

export interface VerifiedClaim {
  claim: string;
  status: "confirmed" | "unconfirmed" | "corrected";
  source?: string;
  correction?: string;
}

export interface VerificationResult {
  topic: string;
  contentHash: string;
  claims: VerifiedClaim[];
  overallConfidence: number;
  checkedAt: string;
}

export interface LearnerState {
  id: string;
  coveredTopics: Array<{
    slug: string;
    domain: Domain;
    lastSeen: string;
    masteryEstimate: number;
    sessionCount: number;
  }>;
  identifiedMisconceptions: Array<{
    topic: string;
    misconception: string;
    /** The learner has since given a right account of it. It says nothing about later. */
    addressed: boolean;
    /** What the learner wrote that shows it, when it was noted, and the words that put it right. */
    evidence?: string;
    notedAt?: string;
    addressedEvidence?: string;
    addressedAt?: string;
  }>;
  feedback: Array<{
    topic: string;
    timestamp: string;
    signal: "thumbs-up" | "thumbs-down" | "confused";
    comment?: string;
  }>;
  quizResults?: QuizResultRecord[];
  sessions: Array<{
    /** The chat this visit was in. Rows from earlier versions have none. */
    sessionId?: string;
    startedAt: string;
    /** Missing while the visit runs, and when it stopped without saying so. */
    endedAt?: string;
    topicsCovered: string[];
  }>;
  engagementPolicy?: EngagementPolicy;
  profile: LearnerProfile;
}
