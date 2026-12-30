import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";

import { configureTuiProfile, parseProfileCommandArgs, PROFILE_HELP } from "../src/cli/profile.js";
import { loadTuiProfile, normalizeTuiProfile, saveTuiProfile, tuiProfilePath } from "../src/tui/profile.js";
import { sacredTextWidth } from "../src/tui/sacred.js";

describe("TUI profile", () => {
  test("keeps a name that is safe to print, however it was saved", () => {
    expect(normalizeTuiProfile({ displayName: "  Ada\nLovelace  " })).toEqual({ schemaVersion: 1, displayName: "Ada Lovelace" });
    expect(normalizeTuiProfile({ displayName: "\u001b[31mÉlodie" })).toEqual({ schemaVersion: 1, displayName: "Élodie" });
    for (const nothing of [null, "text", {}, { displayName: 7 }, { displayName: "  " }]) expect(normalizeTuiProfile(nothing).displayName).toBe("Learner");
    expect(sacredTextWidth(normalizeTuiProfile({ displayName: "界".repeat(50) }).displayName)).toBeLessThanOrEqual(80);
  });

  test("is kept with the project, without the portrait an older version saved", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-tui-profile-"));
    mkdirSync(dirname(tuiProfilePath(cwd)), { recursive: true });
    await writeFile(tuiProfilePath(cwd), JSON.stringify({ schemaVersion: 1, displayName: "Octavia Butler", avatar: { kind: "custom", path: "portrait.png" } }));
    const profile = await loadTuiProfile(cwd);
    expect(profile).toEqual({ schemaVersion: 1, displayName: "Octavia Butler" });
    await saveTuiProfile(cwd, profile);
    expect(JSON.parse(await readFile(tuiProfilePath(cwd), "utf8"))).toEqual({ schemaVersion: 1, displayName: "Octavia Butler" });
  });

  test("is set from the command line, which says what became of the portrait", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-tui-profile-cli-"));
    expect(parseProfileCommandArgs(["--name=Ada Lovelace"])).toEqual({ help: false, options: { name: "Ada Lovelace" } });
    expect(parseProfileCommandArgs(["--name", "Ada Lovelace"])).toEqual({ help: false, options: { name: "Ada Lovelace" } });
    expect(PROFILE_HELP).toContain("/setup");
    expect(await configureTuiProfile(cwd, { name: "Ada Lovelace" })).toEqual({ schemaVersion: 1, displayName: "Ada Lovelace" });
    expect(await configureTuiProfile(cwd, {})).toEqual({ schemaVersion: 1, displayName: "Ada Lovelace" });
    for (const gone of ["--image=a.png", "--initials", "--learner"]) expect(() => parseProfileCommandArgs([gone])).toThrow("draws no portraits any more");
    expect(() => parseProfileCommandArgs(["--unknown"])).toThrow("Unknown profile option");
    expect(() => parseProfileCommandArgs(["--name"])).toThrow("--name needs a value");
    expect(() => parseProfileCommandArgs(["--name= "])).toThrow("--name cannot be empty");
  });
});
