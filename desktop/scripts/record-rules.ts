/**
 * Writes the results into the rule files of `desktop/contract/rules`.
 *
 *   bun desktop/scripts/record-rules.ts srs          fills the cases that have no result yet
 *   bun desktop/scripts/record-rules.ts --all srs    runs every case again, after the TypeScript changed on purpose
 *
 * Read the difference before you commit it: what is recorded becomes the promise.
 */
import { writeFileSync } from "node:fs";
import { readRules, ruleNames, rulePath, runRule } from "../test/support/rules.ts";

const words = process.argv.slice(2);
const again = words.includes("--all");
const names = words.filter((word) => word !== "--all");
for (const name of names.length ? names : ruleNames()) {
  const file = readRules(name);
  let recorded = 0;
  for (const item of file.cases) {
    if (!again && ("result" in item || "error" in item)) continue;
    delete item.result;
    delete item.error;
    Object.assign(item, await runRule(file, item));
    recorded += 1;
  }
  const { cases, ...head } = file;
  const lines = Object.entries(head).map(([field, value]) => `  ${JSON.stringify(field)}: ${JSON.stringify(value)},\n`);
  writeFileSync(rulePath(name), `{\n${lines.join("")}  "cases": [\n${cases.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]\n}\n`);
  console.log(`${name}: ${recorded} of ${cases.length} cases recorded`);
}
