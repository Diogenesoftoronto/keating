import { describe, expect, test } from "bun:test";

import { registerKeatingTools } from "../src/pi/hyper-teacher/tools/index.js";
import { KEATING_VOICE_TOOL_NAME } from "../src/core/speech.js";
import {
  CLASSIC_PI_TOOL_POLICY,
  OPEN_TUI_TOOL_POLICY,
  TEACHING_TOOLS,
  runtimeToolList,
} from "../src/runtime/tool-policy.js";

describe("surface-specific Pi tool policy", () => {
  test("keeps OpenTUI read-only until it has a confirmed mutation protocol", () => {
    expect(OPEN_TUI_TOOL_POLICY.tools).toEqual(["read", "grep", "find", "ls"]);
    expect(OPEN_TUI_TOOL_POLICY).toMatchObject({
      read: true,
      execute: false,
      sourceMutation: false,
      recovery: "shell-handoff",
    });
    expect(OPEN_TUI_TOOL_POLICY.tools).not.toContain("bash");
    expect(OPEN_TUI_TOOL_POLICY.tools).not.toContain("edit");
    expect(OPEN_TUI_TOOL_POLICY.tools).not.toContain("write");
  });

  test("retains full code tools on the exact-session classic Pi handoff", () => {
    expect(CLASSIC_PI_TOOL_POLICY).toMatchObject({ read: true, execute: true, sourceMutation: true });
    expect(CLASSIC_PI_TOOL_POLICY.tools).toEqual(["read", "bash", "edit", "write", "grep", "find", "ls"]);
  });

  test("names Keating's own tools to Pi, which holds back every tool that is not on the list", () => {
    const registered: string[] = [];
    registerKeatingTools({ registerTool: (tool: { name: string }) => registered.push(tool.name) });
    const selfImprovement = ["bench", "auto_improve", "evolve", "improve", "prompt_evolve", "prompt_eval"];
    for (const policy of [OPEN_TUI_TOOL_POLICY, CLASSIC_PI_TOOL_POLICY]) {
      const listed = runtimeToolList(policy).split(",");
      expect(listed).toEqual([...policy.tools, ...TEACHING_TOOLS]);
      expect(registered.filter((name) => !listed.includes(name))).toEqual(selfImprovement);
    }
    expect(TEACHING_TOOLS.filter((name) => !registered.includes(name) && name !== "consult_tutor")).toEqual([KEATING_VOICE_TOOL_NAME]);
  });
});
