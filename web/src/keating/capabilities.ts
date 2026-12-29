import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { KeatingAgentRuntimeConfig } from "./agent-runtime";

export type KeatingCapabilityId =
  | "media"
  | "workspace"
  | "improvement"
  | "voice";
export type CapabilityAvailability = "available" | "unavailable";

export interface CapabilityBundle {
  id: KeatingCapabilityId;
  title: string;
  description: string;
  availability: CapabilityAvailability;
  reason?: string;
  tools: string[];
}

export interface CapabilityEnvironment {
  runtime?: KeatingAgentRuntimeConfig;
  speechEnabled?: boolean;
  clientWebSearch?: boolean;
  coursesAvailable?: boolean;
}

/**
 * These tools form the always-on teaching surface. Optional schemas are no
 * longer activated in a second turn: every environment-supported bundle is
 * added alongside this baseline before the model starts responding.
 */
export const BASELINE_TEACHING_TOOLS = new Set([
  "consult_tutor",
  // Quiz/deck creation is inline OpenUI. Keep legacy handlers for existing
  // artifacts, but do not advertise competing creation paths to the chat model.
  "course_list",
  "course_inspect",
  "course_create",
  "course_update",
  "room_list",
  "room_invite",
  "feedback",
  "grade_quiz",
  "grade_question_checks",
  "remember_learner_profile",
  "set_learner_goal",
  "update_goal_step",
  "revise_study_plan",
  "knowledge_sources",
  "knowledge_read_resource",
  "knowledge_call_tool",
  // Created only for a conversation about a repository.
  "current_view",
  "search_code",
  "read_code",
  "trace_code",
  "show_code",
  "start_practice",
  "learner_progress",
  "read_change",
  "why_code",
  "read_story",
  "make_film",
]);

const TOOL_NAMES: Record<KeatingCapabilityId, string[]> = {
  media: ["animate", "code_explainer", "interactive_page", "generate_image"],
  workspace: ["workspace_inspect", "workspace_change", "workspace_exec"],
  improvement: ["evaluate_teaching", "request_teaching_improvement"],
  voice: ["keating_voice"],
};

const LIVE_WORKSPACE_PROMPT_START = "<!-- keating:live-workspace:start -->";
const LIVE_WORKSPACE_PROMPT_END = "<!-- keating:live-workspace:end -->";

export function availableWorkspaceTools(
  environment: CapabilityEnvironment,
): string[] {
  const runtime = environment.runtime;
  if (!runtime) return [];
  const tools = new Set<string>();
  const nodePod = runtime.mode === "browser-nodepod";
  const remote = runtime.capabilities.remoteSandbox;
  const canInspect = nodePod || remote || !!runtime.projectFilesEndpoint;
  const canExecute = nodePod || remote || !!runtime.localExecEndpoint;
  const canChange =
    nodePod ||
    remote ||
    (!!runtime.projectFilesEndpoint && !!runtime.localExecEndpoint);
  if (canInspect) tools.add("workspace_inspect");
  if (canExecute) tools.add("workspace_exec");
  if (canChange) tools.add("workspace_change");
  return [...tools];
}

/**
 * Runtime-derived workspace guidance is appended outside the evolvable persona
 * prompt. That keeps restored sessions and older evolved prompts from hiding
 * source access that is actually available in the current runtime.
 */
export function buildWorkspaceCapabilityPrompt(
  environment: CapabilityEnvironment = {},
): string {
  const runtime = environment.runtime;
  const tools = availableWorkspaceTools(environment);
  if (!runtime || !tools.includes("workspace_inspect")) return "";

  const nodePod = runtime.mode === "browser-nodepod";
  const attachedRoot = runtime.projectRoot?.trim();
  const location = nodePod
    ? [
        "Keating's own bundled source snapshot is mounted at `/workspace`.",
        "Important paths include `/workspace/src/core`, `/workspace/pi/prompts`, and `/workspace/web/src/keating`.",
      ].join(" ")
    : attachedRoot
      ? `The attached project root is \`${attachedRoot}\`.`
      : "The connected workspace exposes the attached project's files.";

  const abilities = [
    "- `workspace_inspect` can batch directory listings, source reads, and diffs.",
    tools.includes("workspace_exec")
      ? "- `workspace_exec` can run commands and focused validation in the connected workspace."
      : "",
    tools.includes("workspace_change")
      ? nodePod
        ? "- `workspace_change` can edit the sandbox snapshot with validation and rollback; those edits do not silently patch the running application."
        : "- `workspace_change` can apply precise, reviewable edits through the connected adapter."
      : "",
  ].filter(Boolean);

  return [
    LIVE_WORKSPACE_PROMPT_START,
    "## Live Workspace Access",
    "",
    "You have direct source-inspection access in this session. When the learner asks why Keating behaves a certain way, reports a bug, questions a tool, or asks you to improve yourself, inspect the relevant implementation before guessing.",
    "",
    location,
    "",
    ...abilities,
    "",
    "Use `workspace_inspect` proactively and batch related reads in one call. Do not claim that you cannot inspect your own code, and do not ask the learner to paste files that this tool can read.",
    LIVE_WORKSPACE_PROMPT_END,
  ].join("\n");
}

function withoutWorkspaceCapabilityPrompt(systemPrompt: string): string {
  const start = systemPrompt.indexOf(LIVE_WORKSPACE_PROMPT_START);
  if (start < 0) return systemPrompt;
  const end = systemPrompt.indexOf(LIVE_WORKSPACE_PROMPT_END, start);
  if (end < 0) return systemPrompt.slice(0, start).trimEnd();
  return `${systemPrompt.slice(0, start)}${systemPrompt.slice(end + LIVE_WORKSPACE_PROMPT_END.length)}`
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

export function appendWorkspaceCapabilityPrompt(
  systemPrompt: string,
  environment: CapabilityEnvironment = {},
): string {
  const basePrompt = withoutWorkspaceCapabilityPrompt(systemPrompt);
  const workspacePrompt = buildWorkspaceCapabilityPrompt(environment);
  return workspacePrompt
    ? `${basePrompt.trimEnd()}\n\n${workspacePrompt}`
    : basePrompt;
}

export function buildCapabilityCatalog(
  environment: CapabilityEnvironment = {},
): CapabilityBundle[] {
  const workspaceTools = availableWorkspaceTools(environment);
  return [
    {
      id: "media",
      title: "Media",
      description:
        "Generate images, render authored Hyperframes animations, and make films that walk through code.",
      availability: "available",
      tools: [...TOOL_NAMES.media],
    },
    {
      id: "workspace",
      title: "Workspace",
      description:
        "Inspect, edit, validate, and execute within an attached project or sandbox.",
      availability: workspaceTools.length ? "available" : "unavailable",
      reason: workspaceTools.length
        ? undefined
        : "No workspace runtime is connected.",
      tools: workspaceTools,
    },
    {
      id: "improvement",
      title: "Teaching improvement",
      description: "Evaluate teaching evidence and evolve policy or prompts.",
      availability: "available",
      tools: [...TOOL_NAMES.improvement],
    },
    {
      id: "voice",
      title: "Voice",
      description: "Produce speech through the configured voice runtime.",
      availability: environment.speechEnabled ? "available" : "unavailable",
      reason: environment.speechEnabled
        ? undefined
        : "Voice is disabled in this session.",
      tools: environment.speechEnabled ? [...TOOL_NAMES.voice] : [],
    },
  ];
}

/**
 * Expose the complete callable tool surface in one pass while omitting schemas
 * whose backing runtime is not actually connected.
 */
export function filterAvailableKeatingTools(
  tools: AgentTool[],
  environment: CapabilityEnvironment = {},
): AgentTool[] {
  const registered = new Set(tools.map((tool) => tool.name));
  const visible = new Set(BASELINE_TEACHING_TOOLS);
  // Study rooms authenticate through the same course product session
  // (requireCourseProductSession), so they share the course availability probe.
  if (environment.coursesAvailable === false) {
    for (const name of ["course_list", "course_inspect", "course_create", "course_update", "room_list", "room_invite"]) visible.delete(name);
  }
  if (environment.clientWebSearch && registered.has("client-web-search")) {
    visible.add("client-web-search");
  }

  for (const bundle of buildCapabilityCatalog(environment)) {
    if (bundle.availability !== "available") continue;
    for (const name of bundle.tools) {
      if (registered.has(name)) visible.add(name);
    }
  }

  return tools.filter((tool) => visible.has(tool.name));
}
