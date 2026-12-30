/**
 * Makes the page that shows what a tutor wrote in HTML in the learner's own browser:
 *
 *   bun desktop/scripts/record-page.ts
 *
 * Run it after `desktop/contract/page/page.*` changed, or what they take from the web app.
 */
import { writeFileSync } from "node:fs";
import { madePath, makePage, policiesPath, writePolicies } from "../test/support/page.ts";

writeFileSync(madePath, await makePage());
writeFileSync(policiesPath, writePolicies());
console.log(`wrote ${madePath} and ${policiesPath}`);
