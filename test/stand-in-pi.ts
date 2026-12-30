/** A stand-in for the Pi command. Code under test starts it as it starts the real one, and it answers from a list. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AuthStorage } from "@earendil-works/pi-coding-agent";
import { configPath } from "../src/core/config.js";
import { configDir } from "../src/core/paths.js";

export interface StandInPi {
  /** Every prompt it was asked, in order. */
  prompts(): Promise<string[]>;
  restore(): void;
}

/** The first answer whose `to` occurs in the prompt is printed; a prompt nobody planned for makes the command fail. */
export async function standInPi(cwd: string, answers: ReadonlyArray<{ to: string; say: string }>): Promise<StandInPi> {
  const root = join(cwd, "stand-in-pi");
  const cli = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
  const extension = join(root, "src/pi/providers-extension.ts");
  const asked = join(root, "asked.jsonl");
  for (const path of [cli, extension]) await mkdir(dirname(path), { recursive: true });
  await writeFile(extension, "");
  await writeFile(asked, "");
  await writeFile(cli, `
    const { appendFileSync } = require("node:fs");
    const prompt = process.argv.at(-1);
    appendFileSync(${JSON.stringify(asked)}, JSON.stringify(prompt) + "\\n");
    const answer = ${JSON.stringify(answers)}.find(({ to }) => prompt.includes(to));
    if (!answer) { console.error("The stand-in has no answer to: " + prompt.slice(0, 200)); process.exit(1); }
    console.log(answer.say);
  `);
  await mkdir(dirname(configPath(cwd)), { recursive: true });
  const saved = await readFile(configPath(cwd), "utf8").then((text) => JSON.parse(text), () => ({}));
  await writeFile(configPath(cwd), JSON.stringify({ ...saved, apiRetry: { ...saved.apiRetry, maxRetries: 0 },
    pi: { ...saved.pi, defaultProvider: "openai", defaultModel: "stand-in", runtimePreference: "embedded-only" } }));
  // A key of its own, in the workspace of the test: enough for Keating to start the command, and of no use to anybody.
  AuthStorage.create(join(configDir(cwd), "auth.json")).set("openai", { type: "api_key", key: "stand-in" });
  const previous = process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
  process.env.KEATING_PACKAGE_ROOT_OVERRIDE = root;
  return {
    prompts: async () => (await readFile(asked, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as string),
    restore: () => {
      if (previous === undefined) delete process.env.KEATING_PACKAGE_ROOT_OVERRIDE;
      else process.env.KEATING_PACKAGE_ROOT_OVERRIDE = previous;
    },
  };
}
