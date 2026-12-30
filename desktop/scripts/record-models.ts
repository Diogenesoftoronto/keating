/**
 * Writes the providers and models of the web app into `desktop/contract/models.json`,
 * what it knows of those that run on this computer into `offline-models.json`, and
 * what it finds on a learner's own servers into `servers.json`:
 *
 *   bun desktop/scripts/record-models.ts
 *
 * Run it after an update of Pi or of `packages/runtime-config`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  modelsOnServer, modelsPath, offeredProviders, offlineModelsPath, serversPath, writeOfflineModels, writeProviders,
} from "../test/support/models.ts";

const providers = await offeredProviders();
writeFileSync(modelsPath, writeProviders(providers));
console.log(`${providers.length} providers with ${providers.reduce((sum, provider) => sum + provider.models.length, 0)} models`);

writeFileSync(offlineModelsPath, await writeOfflineModels());

const servers = JSON.parse(readFileSync(serversPath, "utf8"));
for (const item of servers.cases) item.models = await modelsOnServer(item);
const cases = servers.cases.map((item: unknown) => `    ${JSON.stringify(item)}`).join(",\n");
writeFileSync(serversPath, `{\n  "about": ${JSON.stringify(servers.about)},\n  "cases": [\n${cases}\n  ]\n}\n`);
console.log(`${servers.cases.length} servers`);
