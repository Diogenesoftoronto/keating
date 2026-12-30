/**
 * Writes the tools of the tutor into `desktop/contract/tools.json`:
 *
 *   bun desktop/scripts/record-tools.ts
 *
 * Run it after the words or the schema of a tool changed.
 */
import { writeFileSync } from "node:fs";
import { offeredTools, toolsPath, writeTools } from "../test/support/tools.ts";

const tools = await offeredTools();
writeFileSync(toolsPath, writeTools(tools));
console.log(tools.map((tool) => tool.name).join(", "));
