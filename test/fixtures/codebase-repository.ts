/** Throwaway git repositories with a past, made in one go. Everybody in them is made up. */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface MadeCommit {
  /** The branch or other ref it goes on: `refs/heads/main` when absent. The first on a ref has no parent. */
  ref?: string;
  /** Position of the commit that a new branch leaves from. */
  from?: number;
  /** Position of the last commit of a branch that is merged. What the merge holds of it is in `files`. */
  merges?: number;
  by?: string;
  on: string;
  message: string;
  /** What it writes. */
  files?: Record<string, string>;
  moves?: readonly (readonly [from: string, to: string])[];
}

/** Git with nobody's settings, hooks or signature. */
export const GIT_ALONE = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

export function git(folder: string, args: readonly string[], input?: string): string {
  // Nothing here has to outlive a power cut, and waiting for a busy disk is most of the time this takes.
  const { status, stdout, stderr } = spawnSync("git", ["-C", folder, "-c", "core.fsync=none", ...args], { input, encoding: "utf8", env: { ...process.env, ...GIT_ALONE } });
  if (status !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout.trim();
}

const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

/** Makes a repository out of its commits, oldest first, and gives back their ids. */
export function makeRepository(folder: string, commits: readonly MadeCommit[]): string[] {
  mkdirSync(folder, { recursive: true });
  git(folder, ["init", "-q", "-b", "main"]);
  const stream = commits.map(({ ref = "refs/heads/main", from, merges, by = "Mira Olsen", on, message, files = {}, moves = [] }, at) => {
    const who = `${by} <${by.split(" ")[0]!.toLowerCase()}@example.org> ${Date.parse(on) / 1000} +0000`;
    return [
      `commit ${ref}\nmark :${at + 1}\nauthor ${who}\ncommitter ${who}\n${data(message)}`,
      ...(from === undefined ? [] : [`from :${from + 1}\n`]), ...(merges === undefined ? [] : [`merge :${merges + 1}\n`]),
      ...moves.map(([from, to]) => `R ${from} ${to}\n`),
      ...Object.entries(files).map(([path, text]) => `M 100644 inline ${path}\n${data(text)}`),
    ].join("");
  }).join("\n");
  const marks = join(folder, ".git", "made");
  git(folder, ["fast-import", "--quiet", `--export-marks=${marks}`], stream);
  git(folder, ["reset", "-q", "--hard"]);
  const ids = new Map(readFileSync(marks, "utf8").trim().split("\n").map((line) => line.split(" ") as [string, string]));
  return commits.map((_, at) => ids.get(`:${at + 1}`)!);
}

export interface MadeRecord {
  id: string;
  on: string;
  /** What was typed, oldest first. */
  prompts: readonly string[];
  files?: readonly string[];
  agent?: string;
}

/** What Entire keeps about one session, without the transcript. */
const recordFiles = ({ id, on, prompts, files = [], agent = "Claude Code" }: MadeRecord, folder = ""): Record<string, string> => ({
  [`${folder}metadata.json`]: JSON.stringify({ cli_version: "0.13.7", checkpoint_id: id, branch: "main", files_touched: files, sessions: [{ metadata: `/${folder}0/metadata.json`, prompt: `/${folder}0/prompt.txt` }] }),
  [`${folder}0/metadata.json`]: JSON.stringify({ checkpoint_id: id, session_id: "11111111-2222-3333-4444-555555555555", created_at: on, files_touched: files, agent, checkpoint_transcript_start: 0 }),
  [`${folder}0/prompt.txt`]: prompts.join("\n\n---\n\n"),
});

/** A record on a ref of its own, as Entire has kept them since 0.10. `shard` is the folder in front of it. */
export const recordOnRef = (record: MadeRecord, shard = record.id.slice(-2)): MadeCommit => ({ ref: `refs/entire/checkpoints/${shard}/${record.id}`, on: record.on, message: `Checkpoint: ${record.id}`, files: recordFiles(record) });
/** A record in a folder of the branch that Entire kept before that. */
export const recordOnBranch = (record: MadeRecord, ref = "refs/heads/entire/checkpoints/v1"): MadeCommit => ({ ref, on: record.on, message: `Checkpoint: ${record.id}`, files: recordFiles(record, `${record.id.slice(0, 2)}/${record.id.slice(2)}/`) });
