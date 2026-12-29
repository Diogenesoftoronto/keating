/**
 * Pure rules that are written twice, in TypeScript and in Rust. Each file in
 * `desktop/contract/rules` names a TypeScript module and calls to its functions.
 * `desktop/scripts/record-rules.ts` writes down what the calls give, and both
 * languages are then held to it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contractDirectory, expand } from "./contract.js";

export interface RuleCase {
  /** The exported function, or a path to it such as `parser.read`. */
  call: string;
  args: unknown[];
  /** What the clock says while it runs, in milliseconds. */
  now?: number;
  /** What came back, as JSON. A rule that gives nothing gives null. */
  result?: unknown;
  /** The message of the error it threw. */
  error?: string;
}

export interface RuleFile {
  about: string;
  /** From the root of the repository. */
  module: string;
  cases: RuleCase[];
}

export const rulesDirectory = join(contractDirectory, "rules");
const root = fileURLToPath(new URL("../../../", import.meta.url));

export const ruleNames = (): string[] => readdirSync(rulesDirectory).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
export const rulePath = (name: string): string => join(rulesDirectory, `${name}.json`);
export const readRules = (name: string): RuleFile => JSON.parse(readFileSync(rulePath(name), "utf8"));

/** Runs one call and says what came out in the words of the rule files. */
export async function runRule(file: RuleFile, item: RuleCase): Promise<{ result: unknown } | { error: string }> {
  const module: unknown = await import(pathToFileURL(join(root, file.module)).href);
  const rule = item.call.split(".").reduce((place: any, name) => place?.[name], module);
  if (typeof rule !== "function") throw new Error(`${file.module} has no function ${item.call}.`);
  const clock = Date.now;
  const RealDate = globalThis.Date;
  if (item.now !== undefined) {
    const now = item.now;
    globalThis.Date = class extends RealDate {
      constructor(...args: any[]) { super(...((args.length ? args : [now]) as [number])); }
      static override now() { return now; }
    } as DateConstructor;
  }
  try {
    const result = await rule(...(expand(item.args) as unknown[]));
    return { result: JSON.parse(JSON.stringify(result ?? null)) };
  } catch (error) {
    return { error: (error as Error).message };
  } finally {
    globalThis.Date = RealDate;
    Date.now = clock;
  }
}
