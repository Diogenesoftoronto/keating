/** Writes `desktop/contract/teaching-evolution.json`. Run it when the loop in `shared/evolution` changed on purpose. */
import { writeFileSync } from "node:fs";
import { RECORDS, record } from "../test/support/teaching-evolution.ts";

const { records, cases, ...head } = await record();
const lines = (values: string[]) => values.map((value) => `    ${value}`).join(",\n");
const body = Object.entries(head).map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)},\n`).join("");
const kept = Object.entries(records).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`);
writeFileSync(RECORDS, `{\n${body}  "records": {\n${lines(kept)}\n  },\n  "cases": [\n${lines(cases.map((item) => JSON.stringify(item)))}\n  ]\n}\n`);
console.log(`${kept.length} records, ${cases.length} readings`);
