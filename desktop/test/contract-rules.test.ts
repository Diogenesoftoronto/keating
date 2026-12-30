import { describe, expect, test } from "bun:test";
import { readRules, ruleNames, runRule } from "./support/rules.js";

describe("rules that are written in TypeScript and in Rust", () => {
  for (const name of ruleNames()) {
    test(name, async () => {
      const file = readRules(name);
      const problems: unknown[] = [];
      for (const item of file.cases) {
        const { result, error } = item;
        const found = await runRule(file, item);
        const expected = error === undefined ? { result } : { error };
        if (!Bun.deepEquals(found, expected, true)) problems.push({ call: item.call, args: item.args, found, expected });
      }
      expect(problems).toEqual([]);
      // On a busy computer it can take seconds before the web app's own code is read.
    }, 60_000);
  }
});
