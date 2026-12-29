import { containsLikelySecret } from "./redaction";
import {
  hasIndependentUserAuthorization,
  isUntrustedProvenance,
} from "./provenance";
import type {
  ToolPermissionDecision,
  ToolPermissionRequest,
  ToolRiskClass,
  ToolSecurityDescriptor,
} from "./types";

const NEVER_VOICE = new Set<ToolRiskClass>(["code-execution", "destructive"]);

export const KEATING_TOOL_RISKS: Readonly<Record<string, ToolRiskClass>> = {
  agent_runtime: "sensitive-read",
  knowledge_sources: "sensitive-read",
  knowledge_read_resource: "sensitive-read",
  knowledge_call_tool: "external-side-effect",
  consult_tutor: "external-side-effect",
  bash: "code-execution",
  remote_execute: "code-execution",
  run_script: "code-execution",
  workspace_exec: "code-execution",
  workspace_change: "state-change",
  workspace_inspect: "sensitive-read",
  source_restore: "destructive",
  source_snapshot: "sensitive-read",
  source_diff: "sensitive-read",
  validate_source_edit: "code-execution",
  list_project_files: "sensitive-read",
  write_project_file: "state-change",
  edit_project_file: "state-change",
  source_edit: "state-change",
  remember_learner_profile: "state-change",
  set_learner_goal: "state-change",
  update_goal_step: "state-change",
  revise_study_plan: "state-change",
  generate_image: "external-side-effect",
  animate: "external-side-effect",
  // Model-authored page in an opaque-origin frame; may load pinned libraries from a CDN.
  interactive_page: "external-side-effect",
  evolve: "state-change",
  auto_improve: "state-change",
  improve: "state-change",
  prompt_evolve: "state-change",
  request_teaching_improvement: "state-change",
  feedback: "state-change",
  grade_quiz: "state-change",
  grade_question_checks: "state-change",
  course_list: "sensitive-read",
  course_inspect: "sensitive-read",
  course_create: "state-change",
  course_update: "state-change",
  room_list: "sensitive-read",
  room_invite: "state-change",
  quiz: "informational",
  learner_state: "sensitive-read",
  read_project_file: "sensitive-read",
  policy: "sensitive-read",
  outputs: "sensitive-read",
  trace: "sensitive-read",
  timeline: "sensitive-read",
  due: "sensitive-read",
  list_learner_goals: "sensitive-read",
  bench: "informational",
  deck: "informational",
  // Data only, drawn by Keating in an opaque-origin frame that loads nothing.
  code_explainer: "informational",
  prompt_eval: "informational",
  evaluate_teaching: "informational",
  "client-web-search": "informational",
  keating_voice: "informational",
  // Reading one public repository, and moving the learner's own view of it.
  current_view: "informational",
  search_code: "informational",
  read_code: "informational",
  trace_code: "informational",
  show_code: "informational",
  start_practice: "informational",
  learner_progress: "sensitive-read",
  read_change: "informational",
  why_code: "informational",
  read_story: "informational",
  // Keeps a film on the learner's own device, made of places in the code and words about them.
  make_film: "informational",
};

export function classifyTool(name: string): ToolSecurityDescriptor {
  const risk = KEATING_TOOL_RISKS[name];
  return risk
    ? { name, risk, known: true }
    : { name, risk: "code-execution", known: false, allowVoice: false };
}

export function evaluateToolPermission(
  request: ToolPermissionRequest,
): ToolPermissionDecision {
  const { tool, surface, provenance } = request;
  const reasons: string[] = [];
  const untrusted = isUntrustedProvenance(provenance);
  const independentlyAuthorized = hasIndependentUserAuthorization(provenance);
  const secretBearing =
    tool.sensitiveArguments === true || containsLikelySecret(request.arguments);

  if (tool.known === false) {
    return decision("deny", tool.risk, [
      "Unknown tools are not part of Keating's callable surface.",
    ]);
  }

  if (
    surface === "voice" &&
    (tool.allowVoice === false || NEVER_VOICE.has(tool.risk))
  ) {
    return decision("deny", tool.risk, [
      "This tool is not available from voice input.",
    ]);
  }

  if (surface === "voice" && secretBearing) {
    return decision("deny", tool.risk, [
      "Secret-bearing arguments are not available from voice input.",
    ]);
  }

  if (untrusted && !independentlyAuthorized) {
    if (tool.risk === "code-execution" || tool.risk === "destructive") {
      return decision("deny", tool.risk, [
        "Untrusted web content cannot trigger code execution or destructive actions.",
      ]);
    }
  }

  return decision("allow", tool.risk, reasons);
}

function decision(
  outcome: ToolPermissionDecision["outcome"],
  risk: ToolRiskClass,
  reasons: readonly string[],
): ToolPermissionDecision {
  return { outcome, risk, reasons };
}
