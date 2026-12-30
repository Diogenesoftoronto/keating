/** What `keating tui --help` prints: the commands, from the same list as the palette. */
import { TUI_COMMANDS } from "./view-model.js";

const groups = [...new Set(TUI_COMMANDS.map(({ group }) => group))];
const width = Math.max(...TUI_COMMANDS.map(({ id }) => id.length)) + 3;

export const TUI_HELP = [
  "Usage: keating tui [question]",
  "",
  "Opens the terminal interface in this folder, and asks the question if there is one.",
  "",
  "Type a command after a slash, or press Ctrl+P to find one:",
  ...groups.flatMap((group) => ["", `  ${group}`, ...TUI_COMMANDS.filter((command) => command.group === group).map(({ id, description, shortcut }) => `    /${id.padEnd(width)}${description}${shortcut ? ` (${shortcut})` : ""}`)]),
  "",
  "/codebase takes a repository as well: a folder, owner/name for GitHub, or a link.",
  "    /codebase .                   the project you are in",
  "    /codebase karpathy/micrograd",
].join("\n");
