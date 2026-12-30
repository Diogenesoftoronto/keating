/**
 * What the tutor is told before a lesson. Its rules stand in Markdown files of
 * the web app, which the Rust app reads too. The texts that the web app keeps in
 * code are recorded in `desktop/contract/prompts`, and `desktop/contract/rules/prompt.json`
 * holds the Rust app to how all of them are put together.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseDeclaredProfile, declaredProfilePromptLines } from "../../../packages/learner-contracts/src/learner-profile-declared.js";
import { KEATING_OPERATIONAL_PROTOCOL, composeKeatingSystemPrompt } from "../../../web/src/keating/browser-tools/prompt.js";
import { DEFAULT_TEACHER_PERSONA, LEGACY_DEFAULT_TEACHER_PERSONA } from "../../../web/src/keating/persona.js";
import { keatingOpenUIPrompt } from "../../../web/src/keating/openui/library.js";
import { STARTER_PROMPTS } from "../../../web/src/keating/starter-prompts.js";
import { buildAgentSystemPrompt } from "../../../web/src/hooks/agent/system-prompt.js";
import { runSessionStartHooks } from "../../../web/src/keating/session-start-hooks.js";
import { loadDesktopNativeRuntime } from "../../../web/src/lib/desktop-native.js";
import { contractDirectory } from "./contract.js";

export const promptPath = (name: string): string => `${contractDirectory}prompts/${name}`;

/** Each recorded text with its file. */
export const promptTexts: Record<string, string> = {
  "persona.md": DEFAULT_TEACHER_PERSONA,
  "persona-until-2026.md": LEGACY_DEFAULT_TEACHER_PERSONA,
  "lesson-language.md": keatingOpenUIPrompt,
  "starters.json": `[\n${STARTER_PROMPTS.map((starter) => `  ${JSON.stringify(starter)}`).join(",\n")}\n]\n`,
};

/** The long texts, which a rule file only names. */
const longTexts: Record<string, string> = {
  "{persona}": DEFAULT_TEACHER_PERSONA,
  "{protocol}": KEATING_OPERATIONAL_PROTOCOL,
  "{lesson language}": keatingOpenUIPrompt,
  "{speech}": readFileSync(fileURLToPath(new URL("../../../web/src/keating/prompts/speech-system-prompt.md", import.meta.url)), "utf8").trim(),
};

interface Records {
  learnerState: unknown;
  goals: unknown[];
  quizResults: unknown[];
  questionChecks: unknown[];
  cardReviews: unknown[];
  decks: unknown[];
}

interface Parts {
  persona?: string;
  /** What learners wrote about themselves in one text. */
  about?: string;
  profile?: unknown;
  /** What was saved about earlier lessons. */
  records?: Records;
  speech?: boolean;
  /** The folder that the tutor can work in. */
  workspace?: string;
  /** Instructions of a paper or a repository that the conversation stands beside. */
  beside?: string;
}

/** The whole system prompt of a lesson in the desktop app. */
export async function systemPrompt(parts: Parts): Promise<string> {
  const { records } = parts;
  const storage = records && {
    recordSessionStart: async () => {},
    getLearnerState: async () => records.learnerState,
    getGoals: async () => records.goals,
    getQuizResults: async () => records.quizResults,
    getQuestionChecks: async () => records.questionChecks,
    getCardReviews: async () => records.cardReviews,
    getDecks: async () => records.decks,
  };
  const prompt = buildAgentSystemPrompt(
    parts.speech ?? false,
    composeKeatingSystemPrompt(parts.persona ?? DEFAULT_TEACHER_PERSONA),
    parts.about ?? "",
    storage ? await runSessionStartHooks(storage as never) : "",
    parts.workspace ? await loadDesktopNativeRuntime({ getNativeRuntime: async () => ({ projectRoot: parts.workspace! }), executeNative: async () => null }) : undefined,
    undefined,
    parseDeclaredProfile(parts.profile),
    parts.beside === undefined ? undefined : { id: "beside", prompt: () => parts.beside! },
  );
  // The desktop app has no tools for courses, so nothing is said about them.
  const withoutCourses = prompt.replace(/\n\n<!-- keating:course-collaboration:start -->[\s\S]*<!-- keating:course-collaboration:end -->/, "");
  return Object.entries(longTexts).reduce((text, [name, long]) => text.replace(long, () => name), withoutCourses);
}

/** What the tutor reads of a learner's own profile. */
export const profileLines = (saved: unknown): string[] => declaredProfilePromptLines(parseDeclaredProfile(saved));
