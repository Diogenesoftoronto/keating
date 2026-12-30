/**
 * The tools that the tutor is offered in the web app when it runs on a
 * learner's own computer: `desktop/contract/tools.json`. The Rust app offers
 * those of them that it has, with the same words.
 */
import { createKeatingTools } from "../../../web/src/keating/browser-tools.js";
import { filterAvailableKeatingTools } from "../../../web/src/keating/capabilities.js";
import { classifyTool } from "../../../web/src/keating/security/policy.js";
import { loadDesktopNativeRuntime } from "../../../web/src/lib/desktop-native.js";
import { contractDirectory } from "./contract.js";

export const toolsPath = `${contractDirectory}tools.json`;

export interface ToolText {
  name: string;
  description: string;
  parameters: unknown;
  /** What it could do at worst. */
  risk: string;
}

export async function offeredTools(): Promise<ToolText[]> {
  const runtime = await loadDesktopNativeRuntime({ getNativeRuntime: async () => ({ projectRoot: "/workspace" }), executeNative: async () => null });
  // Nothing is called, so there is nothing to store.
  const tools = await createKeatingTools({} as never, { agentRuntime: runtime, webSearch: { search: async () => "" } });
  return filterAvailableKeatingTools(tools, { runtime, clientWebSearch: true, coursesAvailable: false })
    .map(({ name, description, parameters }) => ({ name, description, parameters, risk: classifyTool(name).risk }));
}

export function writeTools(tools: ToolText[]): string {
  const about = "The tools of the tutor as a model reads about them. Written by desktop/scripts/record-tools.ts.";
  return `{\n  "about": ${JSON.stringify(about)},\n  "tools": [\n${tools.map((tool) => `    ${JSON.stringify(tool)}`).join(",\n")}\n  ]\n}\n`;
}
