export interface RuntimeToolPolicy {
  /** Pi's own tools for the project's files. */
  tools: readonly string[];
  read: boolean;
  execute: boolean;
  sourceMutation: boolean;
  recovery?: "shell-handoff";
}

/**
 * What the tutor teaches and keeps its records with. Pi's `--tools` list holds back the tools of
 * extensions too, so the ones Keating brings have to be named beside Pi's own. The runs that try to
 * improve the tutor itself are left out: they cost many requests, and have commands the learner types.
 */
export const TEACHING_TOOLS: readonly string[] = [
  "plan", "map", "animate", "verify", "quiz", "grade_quiz", "timeline", "due", "learner_state", "trace", "policy", "outputs",
  "feedback", "set_learner_goal", "list_learner_goals", "update_goal_step",
  "remember_learner_profile", "forget_learner_profile", "note_misconception", "look_up_code", "consult_tutor", "keating_voice",
];

export const CLASSIC_PI_TOOL_POLICY: RuntimeToolPolicy = {
  tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  read: true,
  execute: true,
  sourceMutation: true,
};

/**
 * OpenTUI has no diff/confirmation/validation/rollback host protocol yet, so
 * mutation-capable tools must not be advertised to the model on this surface.
 */
export const OPEN_TUI_TOOL_POLICY: RuntimeToolPolicy = {
  tools: ["read", "grep", "find", "ls"],
  read: true,
  execute: false,
  sourceMutation: false,
  recovery: "shell-handoff",
};

export function runtimeToolList(policy: RuntimeToolPolicy): string {
  return [...policy.tools, ...TEACHING_TOOLS].join(",");
}
