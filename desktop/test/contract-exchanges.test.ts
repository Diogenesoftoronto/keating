import { describe, expect, test } from "bun:test";
import { askQuestion, exchangeNames, readAnswer, readExchanges } from "./support/exchanges.js";

describe("conversations with providers are still led as recorded", () => {
  for (const name of exchangeNames()) {
    test(name, async () => {
      const file = readExchanges(name);
      const problems: unknown[] = [];
      const compare = (name: string, found: unknown, recorded: unknown) => {
        if (!Bun.deepEquals(found, recorded, true)) problems.push({ name, found, recorded });
      };
      for (const item of file.questions) compare(item.name, await askQuestion(file, item), { request: item.request });
      for (const item of file.answers) compare(item.name, await readAnswer(file, item), { changes: item.changes, message: item.message });
      expect(problems).toEqual([]);
    });
  }
});
