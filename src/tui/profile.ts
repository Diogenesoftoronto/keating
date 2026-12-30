/** What the terminal calls the learner, kept with the project. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stateDir } from "../core/paths.js";
import { replaceFile } from "../core/state-file.js";
import { sacredSanitizeText, sacredTruncateText } from "./sacred.js";

export interface TuiProfile {
  schemaVersion: 1;
  displayName: string;
}

export const DEFAULT_TUI_PROFILE: TuiProfile = { schemaVersion: 1, displayName: "Learner" };

const MAX_NAME = 80;

export function tuiProfilePath(cwd: string): string {
  return join(stateDir(cwd), "tui-profile.json");
}

/** A name that is safe to print. What older versions saved beside it, such as a portrait, is left behind. */
export function normalizeTuiProfile(value: unknown): TuiProfile {
  const { displayName } = (value && typeof value === "object" ? value : {}) as Partial<TuiProfile>;
  const name = typeof displayName === "string" ? sacredTruncateText(sacredSanitizeText(displayName), MAX_NAME) : "";
  return { schemaVersion: 1, displayName: name || DEFAULT_TUI_PROFILE.displayName };
}

export async function loadTuiProfile(cwd: string): Promise<TuiProfile> {
  try {
    return normalizeTuiProfile(JSON.parse(await readFile(tuiProfilePath(cwd), "utf8")));
  } catch {
    return DEFAULT_TUI_PROFILE;
  }
}

export async function saveTuiProfile(cwd: string, profile: TuiProfile): Promise<void> {
  await replaceFile(tuiProfilePath(cwd), `${JSON.stringify(normalizeTuiProfile(profile), null, 2)}\n`);
}
