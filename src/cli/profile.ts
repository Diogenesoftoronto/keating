import type { TuiProfile } from "../tui/profile.js";
import { loadTuiProfile, saveTuiProfile, tuiProfilePath } from "../tui/profile.js";

export interface ProfileCommandOptions {
  name?: string;
}

export const PROFILE_HELP = [
  "Choose what Keating calls you in the terminal interface.",
  "",
  "Usage:",
  "  keating profile",
  "  keating profile --name=\"Ada Lovelace\"",
  "",
  "For the guided setup, run `keating tui`, then type `/setup`.",
].join("\n");

/** What earlier versions took. They still stand in people's scripts. */
const PORTRAIT_OPTIONS = /^--(?:image|initials|learner)(?:=|$)/;

export function parseProfileCommandArgs(args: readonly string[]): { help: boolean; options: ProfileCommandOptions } {
  if (args.includes("--help") || args.includes("-h")) return { help: true, options: {} };
  const options: ProfileCommandOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (PORTRAIT_OPTIONS.test(arg)) throw new Error(`The terminal draws no portraits any more, so ${arg.split("=")[0]} has nothing to set. Choose a name with --name.`);
    if (arg !== "--name" && !arg.startsWith("--name=")) throw new Error(`Unknown profile option: ${arg}. Run \`keating profile --help\`.`);
    const value = arg === "--name" ? args[index += 1] : arg.slice("--name=".length);
    if (value === undefined || value.startsWith("--")) throw new Error("--name needs a value.");
    if (!value.trim()) throw new Error("--name cannot be empty.");
    options.name = value;
  }
  return { help: false, options };
}

export async function configureTuiProfile(cwd: string, { name }: ProfileCommandOptions): Promise<TuiProfile> {
  if (name !== undefined) await saveTuiProfile(cwd, { schemaVersion: 1, displayName: name });
  return loadTuiProfile(cwd);
}

export async function runProfileCommand(cwd: string, args: readonly string[]): Promise<void> {
  const parsed = parseProfileCommandArgs(args);
  if (parsed.help) {
    console.log(PROFILE_HELP);
    return;
  }
  const profile = await configureTuiProfile(cwd, parsed.options);
  console.log(`Keating TUI profile\n  Name: ${profile.displayName}\n  Saved: ${tuiProfilePath(cwd)}`);
  if (parsed.options.name === undefined) console.log(`\n${PROFILE_HELP}`);
}
