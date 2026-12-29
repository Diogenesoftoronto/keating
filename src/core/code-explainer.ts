/**
 * Films about code, made on disk: from a spec or an outline to a page that plays
 * anywhere, a HyperFrames project, captions and, when asked for, a recorded
 * narration. `docs/code-explainers.md` is the full guide.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { codeExplainerSourceLines, isCodeExplainerPath, type CodeExplainerSpec } from "../../packages/learner-contracts/src/code-explainer.js";
import { isRecord } from "../../packages/learner-contracts/src/validation.js";
import {
  compileExplainer, EXPLAINER_COMPOSITION, explainerCaptions, explainerPage, explainerVtt, GSAP_SOURCE, outlineToSpec, planTiming, readExplainerInput, speakable, spokenTimes,
  type ExplainerTiming,
} from "../../shared/code-explainer/index.js";
import { languageOfPath } from "../../shared/codebase/classify.js";
import { layNarration, normalizeLoudness, recordNarration } from "./code-explainer-voice.js";
import { keatingRoot, outputsDir } from "./paths.js";
import { resolveSkateSecret } from "./skate-secrets.js";
import { slugify } from "./util.js";

/** The largest spec there can be is well under this, and so is any file worth showing. */
const LARGEST_FILE = 8_000_000;
const NARRATION = "narration.m4a";

/** What speaks: records the lines, then puts them at their moments on one track. */
export interface Narrator {
  record: typeof recordNarration;
  mix(lines: ReadonlyArray<{ file: string; at: number; seconds: number }>, total: number, destination: string): void;
}

export interface FilmOptions {
  /** Folder to write to. Defaults to one named after the title, under `.keating/outputs/explainers`. */
  out?: string;
  /** Records the narration, in the voice of this name when one is given. */
  voice?: string | true;
  /** Hears what is going on while recording. */
  onProgress?: (message: string) => void;
  narrator?: Narrator;
}

export interface Film {
  /** File name for whatever is made from the film later, without an extension. */
  name: string;
  folder: string;
  spec: CodeExplainerSpec;
  timing: ExplainerTiming;
  /** A page with controls, to open in a browser. */
  page: string;
  captions: string;
  narration?: string;
}

/** Reads a spec or an outline and writes the film. Nothing is written, and nothing recorded, unless the input is valid. */
export async function makeFilm(cwd: string, input: string, options: FilmOptions = {}): Promise<Film> {
  const source = resolve(cwd, input);
  const read = readExplainerInput(withSources(readJson(source, input), cwd));
  if (read.kind === "invalid") throw new Error(`${input} cannot be made into a film:\n${read.issues.map((issue) => `  ${issue}`).join("\n")}`);
  const spec = read.kind === "outline" ? outlineToSpec(read.outline, read.files) : read.spec;
  const name = slugify(spec.title);
  const folder = options.out ? resolve(cwd, options.out) : join(outputsDir(cwd), "explainers", name);
  const composition = join(folder, "index.html");
  // `--out .` in a web project must not cost anyone their own page.
  if (existsSync(composition) && !readFileSync(composition, "utf8").includes(`data-composition-id="${EXPLAINER_COMPOSITION}"`)) {
    throw new Error(`${composition} is a page of your own, and the film would replace it. Name another folder with --out.`);
  }
  mkdirSync(folder, { recursive: true });
  const timing = options.voice ? await narrate(cwd, folder, spec, options) : planTiming(spec);
  const audio = options.voice ? { audio: NARRATION } : {};
  const files = {
    // HyperFrames checks every script inside its page for clocks and dice, and GSAP has some of both.
    "index.html": compileExplainer(spec, timing, { ...audio, gsap: "gsap.js" }),
    "gsap.js": GSAP_SOURCE,
    "player.html": explainerPage(spec, timing, audio),
    "captions.vtt": explainerVtt(explainerCaptions(spec, timing)),
    "timing.json": json(timing),
    "spec.json": json(spec),
    "meta.json": json({ id: name, name: spec.title }),
    "hyperframes.json": json({ $schema: "https://hyperframes.heygen.com/schema/hyperframes.json" }),
  };
  for (const [file, content] of Object.entries(files)) {
    if (join(folder, file) !== source) writeFileSync(join(folder, file), content);
  }
  return {
    name, folder, spec, timing, page: join(folder, "player.html"), captions: join(folder, "captions.vtt"),
    ...(options.voice ? { narration: join(folder, NARRATION) } : {}),
  };
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function readJson(file: string, shown: string): unknown {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file at ${shown}.`);
  if (statSync(file).size > LARGEST_FILE) throw new Error(`${shown} is larger than a film can be.`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${shown} is not valid JSON: ${(error as Error).message}`);
  }
}

/**
 * Fills in code that is named but not carried along, so an outline can be a list
 * of places. It comes from the commits the outline names, or else from the
 * project as it is now, with the last commit as what came before.
 */
function withSources(value: unknown, cwd: string): unknown {
  if (!isRecord(value) || (value.files !== undefined && !Array.isArray(value.files))) return value;
  const repo = isRecord(value.repo) ? value.repo : {};
  const files = (value.files ?? []).map((file: unknown) => {
    if (!isRecord(file) || file.source !== undefined || !isCodeExplainerPath(file.path)) return file;
    return { language: languageOfPath(file.path) ?? "text", ...file, source: readSource(cwd, file.path, file.revision === "before", repo) };
  });
  const carried = new Set(files.filter(isRecord).map((file) => `${file.revision ?? ""}:${file.path}`));
  for (const [index, step] of (Array.isArray(value.steps) ? value.steps : []).entries()) {
    if (!isRecord(step)) continue;
    for (const [place, old] of [[step, step.change === "removed"], [step.before, true]] as const) {
      if (!isRecord(place) || !isCodeExplainerPath(place.path) || carried.has(`${old ? "before" : ""}:${place.path}`)) continue;
      const { path, startLine, endLine } = place as { path: string; startLine: number; endLine: number };
      if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) continue;
      const lines = codeExplainerSourceLines(readSource(cwd, path, old, repo));
      if (endLine > lines.length) throw new Error(`steps[${index}] asks for lines ${startLine} to ${endLine} of ${path}, which has ${lines.length}.`);
      files.push({ path, language: languageOfPath(path) ?? "text", source: lines.slice(startLine - 1, endLine).join("\n"), startLine, ...(old ? { revision: "before" } : {}) });
    }
  }
  return { ...value, files };
}

function readSource(cwd: string, path: string, old: boolean, repo: Record<string, unknown>): string {
  const named = old ? repo.baseCommit ?? repo.commit ?? "HEAD" : repo.commit;
  if (named !== undefined) {
    // Anything else could be read as an option. The validator would refuse it too, but only after git had seen it.
    if (typeof named !== "string" || !/^[A-Za-z0-9][\w./-]{0,79}$/.test(named)) throw new Error("repo.commit and repo.baseCommit must each be a commit id, branch or tag.");
    const revision = old && repo.baseCommit === undefined && repo.commit !== undefined ? `${named}^` : named;
    try {
      return execFileSync("git", ["cat-file", "blob", `${revision}:./${path}`], { cwd, encoding: "utf8", maxBuffer: LARGEST_FILE, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      throw new Error(`${path} could not be read at ${revision}. Fetch that commit, or put the code under "files".`);
    }
  }
  const file = join(cwd, path);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`${path} is not in this project. Run the command from the project's own folder, or put the code under "files".`);
  if (!realpathSync(file).startsWith(realpathSync(cwd) + sep)) throw new Error(`${path} leads outside this project.`);
  if (statSync(file).size > LARGEST_FILE) throw new Error(`${path} is too large to show.`);
  return readFileSync(file, "utf8");
}

/** The words go out to be spoken, and only the words: the code on screen stays here. */
async function narrate(cwd: string, folder: string, spec: CodeExplainerSpec, { voice, onProgress, narrator = STUDIO }: FilmOptions): Promise<ExplainerTiming> {
  const lines = spec.scenes.map((scene) => speakable(scene.narration, spec.language));
  let key: Promise<string> | undefined;
  const takes = await narrator.record(lines, {
    key: () => key ??= falKey(), cache: join(keatingRoot(cwd), "cache", "narration"), ...(typeof voice === "string" ? { voice } : {}),
    onRecord: (line) => onProgress?.(`Recording scene ${lines.indexOf(line) + 1} of ${lines.length}`),
  });
  const timing = planTiming(spec, Object.fromEntries(spec.scenes.map((scene, index) =>
    [scene.id, { duration: takes[index]!.seconds, words: spokenTimes(scene.narration, takes[index]!.characters, spec.language) }])));
  narrator.mix(takes.map(({ file, seconds }, index) => ({ file, seconds, at: timing.scenes[index]!.voStart })), timing.total, join(folder, NARRATION));
  return timing;
}

const STUDIO: Narrator = {
  record: recordNarration,
  mix(lines, total, destination) {
    const raw = `${destination}.wav`;
    try {
      layNarration(lines, total, raw);
      // Two channels, although there is one voice: folding them into one afterwards would raise the peaks past the limit.
      normalizeLoudness(raw, destination, { loudness: -16, peak: -1.5 }, ["-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart"]);
    } finally {
      rmSync(raw, { force: true });
    }
  },
};

async function falKey(): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    // Another program may hold the lock on the secret store for a moment.
    const key = process.env.FAL_KEY || resolveSkateSecret("fal_api_key@secrets");
    if (key) return key;
    if (attempt === 3) throw new Error("Recording needs a fal.ai key. Set FAL_KEY, or leave out --voice for a silent film with captions.");
    await wait(400);
  }
}
