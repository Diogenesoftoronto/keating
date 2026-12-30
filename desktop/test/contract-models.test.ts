import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  modelsOnServer, modelsPath, offeredProviders, offlineModelsPath, serversPath, writeOfflineModels, writeProviders,
} from "./support/models.js";

test("the recorded models are those of the web app (else run desktop/scripts/record-models.ts)", async () => {
  expect(writeProviders(await offeredProviders()) === readFileSync(modelsPath, "utf8")).toBe(true);
});

test("the recorded offline models are those of the web app (else run desktop/scripts/record-models.ts)", async () => {
  expect(await writeOfflineModels()).toBe(readFileSync(offlineModelsPath, "utf8"));
});

test("the web app finds the recorded models on a learner's own servers", async () => {
  for (const item of JSON.parse(readFileSync(serversPath, "utf8")).cases) {
    expect(await modelsOnServer(item), item.name).toEqual(item.models);
  }
  // The web app leaves half a second between two requests.
}, 60_000);
