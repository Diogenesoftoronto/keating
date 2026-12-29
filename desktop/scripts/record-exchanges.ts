/**
 * Writes into `desktop/contract/exchanges` what Pi sends to a provider and what it makes of a response.
 *
 *   bun desktop/scripts/record-exchanges.ts openai-completions          fills the cases that were not recorded yet
 *   bun desktop/scripts/record-exchanges.ts --all openai-completions    records every case again, after an update of Pi
 *
 * Read the difference before you commit it: what is recorded becomes the promise.
 */
import { writeFileSync } from "node:fs";
import { askQuestion, exchangeNames, exchangePath, readAnswer, readExchanges } from "../test/support/exchanges.ts";

const words = process.argv.slice(2);
const again = words.includes("--all");
const names = words.filter((word) => word !== "--all");
for (const name of names.length ? names : exchangeNames()) {
  const file = readExchanges(name);
  const { questions, answers, ...head } = file;
  let recorded = 0;
  for (const item of questions) {
    if (!again && item.request) continue;
    Object.assign(item, await askQuestion(file, item));
    recorded += 1;
  }
  for (const item of answers) {
    if (!again && item.message) continue;
    Object.assign(item, await readAnswer(file, item));
    recorded += 1;
  }
  const lines = Object.entries(head).map(([field, value]) => `  ${JSON.stringify(field)}: ${JSON.stringify(value)},\n`);
  const list = (items: unknown[]) => `[\n${items.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]`;
  writeFileSync(exchangePath(name), `{\n${lines.join("")}  "questions": ${list(questions)},\n  "answers": ${list(answers)}\n}\n`);
  console.log(`${name}: ${recorded} of ${questions.length + answers.length} cases recorded`);
}
