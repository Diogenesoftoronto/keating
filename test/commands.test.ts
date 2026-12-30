import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { cliCommandSpecs, cliCommandSections, shellCommandSections } from "../src/core/commands.js";

const ROOT = join(import.meta.dir, "..");

describe("CLI command catalog", () => {
  test("keeps the alternate OpenTUI host separate from the classic Pi shell", () => {
    const shell = cliCommandSpecs.find((spec) => spec.name === "shell");
    const tui = cliCommandSpecs.find((spec) => spec.name === "tui");

    expect(shell?.description).toContain("hyperteacher shell");
    expect(tui).toMatchObject({ args: "[prompt]", section: "Core" });
    expect(tui?.description).toContain("OpenTUI");
  });

  test("includes both hosts in generated CLI help", () => {
    const usages = cliCommandSections().flatMap((section) => section.commands.map((command) => command.usage));
    expect(usages).toContain("keating shell [prompt]");
    expect(usages).toContain("keating tui [prompt]");
    expect(usages).toContain("keating web [port] [runtime options]");
    expect(usages).toContain("keating login [notorganic] [--manual] [--model=inkling-2-small|balanced|flint|mercury-2] [--tutor] [--judgement] | --status");
    expect(usages).toContain("keating logout [notorganic]");
    expect(usages).toContain("keating auth status");
  });

  test("names each command once, and only where it exists", async () => {
    const [cli, shell, prompts] = await Promise.all([
      readFile(join(ROOT, "src/cli/main.ts"), "utf8"),
      readFile(join(ROOT, "src/pi/hyper-teacher/index.ts"), "utf8"),
      readdir(join(ROOT, "pi/prompts")),
    ]);
    const shellNames = shellCommandSections().flatMap((section) => section.commands.map(({ usage }) => usage.slice(1).split(" ")[0]!));
    const cliNames = cliCommandSpecs.map((spec) => spec.name);

    expect(cliNames.filter((name, index) => cliNames.indexOf(name) !== index)).toEqual([]);
    expect(cliNames.filter((name) => name !== "version" && !cli.includes(`\n    case "${name}":`))).toEqual([]);
    expect(shellNames.filter((name) => !shell.includes(`registerCommand("${name}"`) && !prompts.includes(`${name}.md`))).toEqual([]);
  });

  test("lists the options of the command line there, and not in the shell, which ignores them", () => {
    const cli = cliCommandSections().flatMap((section) => section.commands.map((command) => command.usage));
    const shell = shellCommandSections().flatMap((section) => section.commands.map((command) => command.usage));

    expect(cli).toEqual(expect.arrayContaining(["keating due [--readiness]", "keating auto-improve [--cases <JSON pack>] [--force]", "keating setup [--yes]", "keating profile [--name=NAME]"]));
    expect(shell).toEqual(expect.arrayContaining(["/due", "/auto-improve", "/setup"]));
  });
});
