/**
 * Recorded narration: one take for each line of a script, kept so that only
 * changed lines are recorded again, then laid on a single track. The film
 * scripts under `video/` import this file as it stands, so it needs only Node.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Says when each character is spoken, so a highlight lands on its word without a second service listening back. */
export const NARRATION_MODEL = "elevenlabs/tts/eleven-v4";
export const NARRATION_VOICE = "Alice";

const QUEUE = "https://queue.fal.run/";
/** Characters the service speaks in one request. */
const LONGEST_LINE = 5_000;
const AT_ONCE = 3;
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

/** The name of a take: anything that changes how it sounds gives it another one. */
export const takeId = (...parts: unknown[]): string => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 20);

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Sends one job to fal.ai's queue and waits for its result. */
export async function falRequest(model: string, input: unknown, key: string): Promise<any> {
  if (process.env.KEATING_OFFLINE === "1") throw new Error("KEATING_OFFLINE=1 forbids calls to fal.ai, and a line has no recording yet.");
  const ask = async (url: string, body?: string): Promise<any> => {
    for (let attempt = 1; ; attempt++) {
      const last = attempt === 4;
      let response: Response;
      try {
        response = await fetch(url, {
          method: body ? "POST" : "GET", body, signal: AbortSignal.timeout(body ? 180_000 : 30_000),
          headers: { Authorization: `Key ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        });
      } catch (error) {
        // A job whose answer got lost may be running, and asking again would pay for it twice.
        if (body || last) throw error;
        await pause(1_500 * attempt);
        continue;
      }
      if (response.ok) return response.json();
      const said = (await response.text()).replaceAll(key, "[key]").slice(0, 400);
      if (last || (response.status !== 429 && response.status < 500)) throw new Error(`fal.ai answered ${response.status} for ${model}: ${said}`);
      await pause(1_500 * attempt);
    }
  };
  const job = await ask(QUEUE + model, JSON.stringify(input));
  // The service names the addresses to watch. The key is only for its own queue.
  if (![job.status_url, job.response_url].every((url) => typeof url === "string" && url.startsWith(QUEUE))) throw new Error(`fal.ai did not queue the job for ${model}.`);
  for (const started = Date.now(); ; await pause(1_000)) {
    const { status, error } = await ask(job.status_url);
    if (status === "COMPLETED" && !error) return ask(job.response_url);
    if (status !== "IN_QUEUE" && status !== "IN_PROGRESS") throw new Error(`fal.ai could not finish the job for ${model}: ${String(error ?? status).slice(0, 400)}`);
    if (Date.now() - started > 300_000) throw new Error(`fal.ai has not finished the job for ${model} after five minutes.`);
  }
}

/** Downloads a file that a finished job points at. */
export async function falFile(file: { url?: unknown } | undefined): Promise<Buffer> {
  if (typeof file?.url !== "string" || !file.url.startsWith("https://")) throw new Error("fal.ai returned no audio.");
  const response = await fetch(file.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`The recording could not be downloaded: ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

export interface NarrationTake {
  file: string;
  /** Seconds from the start of the file to the end of the last word. */
  seconds: number;
  /** When each character of the text is said, by its place in the text. Empty when the service spoke other words. */
  characters: Array<{ start: number; end: number }>;
}

export interface RecordOptions {
  /** The fal.ai key. Asked for only when a line has no recording yet. */
  key: () => Promise<string>;
  /** Folder that keeps the takes. */
  cache: string;
  voice?: string;
  /** Called before each new recording. */
  onRecord?: (text: string) => void;
}

/** Records every line, or finds the recording it made earlier. */
export async function recordNarration(texts: readonly string[], options: RecordOptions): Promise<NarrationTake[]> {
  for (const tool of [FFMPEG, FFPROBE]) if (spawnSync(tool, ["-version"]).error) throw new Error(`${tool} was not found. Recording a narration needs ffmpeg and ffprobe.`);
  mkdirSync(options.cache, { recursive: true });
  const takes: NarrationTake[] = [];
  const waiting = [...texts.entries()];
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) takes[next[0]] = await recordTake(next[1], options);
  };
  try {
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, texts.length) }, work));
  } finally {
    // One refused line stops the rest, so nobody pays for a film that cannot be finished.
    waiting.length = 0;
  }
  return takes;
}

async function recordTake(text: string, { key, cache, voice = NARRATION_VOICE, onRecord }: RecordOptions): Promise<NarrationTake> {
  if (text.length > LONGEST_LINE) throw new Error(`A line has ${text.length} characters when it is spoken; the voice takes ${LONGEST_LINE}. Split its scene in two.`);
  const id = takeId(NARRATION_MODEL, voice, text);
  const file = join(cache, `${id}.mp3`);
  const notes = join(cache, `${id}.json`);
  if (!existsSync(file) || !existsSync(notes)) {
    onRecord?.(text);
    const { audio, timestamps } = await falRequest(NARRATION_MODEL, { text, voice, timestamps: true, output_format: "mp3_44100_192" }, await key());
    save(file, await falFile(audio));
    save(notes, JSON.stringify(timestamps ?? []));
  }
  const characters = characterTimes(text, JSON.parse(readFileSync(notes, "utf8")));
  const spoken = text.search(/[\p{L}\p{N}][^\p{L}\p{N}]*$/u);
  const seconds = audioSeconds(file);
  // Some takes end in a second of nothing, or in a breath.
  return { file, characters, seconds: characters.length && spoken >= 0 ? Math.min(seconds, characters[spoken]!.end + 0.25) : seconds };
}

/** A take that was cut off halfway through writing would be played as it is ever after. */
function save(path: string, content: Buffer | string): void {
  const draft = `${path}.${randomUUID()}`;
  writeFileSync(draft, content);
  renameSync(draft, path);
}

function characterTimes(text: string, chunks: unknown): NarrationTake["characters"] {
  if (!Array.isArray(chunks)) return [];
  const letters: string[] = chunks.flatMap((chunk) => chunk?.characters ?? []);
  const starts: number[] = chunks.flatMap((chunk) => chunk?.character_start_times_seconds ?? []);
  const ends: number[] = chunks.flatMap((chunk) => chunk?.character_end_times_seconds ?? []);
  if (letters.join("") !== text || ![...starts, ...ends].every(Number.isFinite) || starts.length !== letters.length || ends.length !== letters.length) return [];
  return letters.flatMap((letter, index) => Array.from({ length: letter.length }, () => ({ start: starts[index]!, end: ends[index]! })));
}

const ffmpeg = (args: string[]) => execFileSync(FFMPEG, ["-v", "error", "-y", ...args], { stdio: ["ignore", "pipe", "pipe"] });

/** Length of an audio or video file. */
export function audioSeconds(file: string): number {
  return Number(execFileSync(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim());
}

/** What an analysis filter of ffmpeg reports about a file. */
export function analyseAudio(file: string, filter: string): string {
  const { status, stderr } = spawnSync(FFMPEG, ["-hide_banner", "-nostats", "-i", file, "-af", filter, "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (status !== 0) throw new Error(`Audio analysis failed: ${stderr.slice(-2000)}`);
  return stderr;
}

/** Puts every line at its moment on one track that lasts `total` seconds. A line with `seconds` stops there, without a click. */
export function layNarration(lines: ReadonlyArray<{ file: string; at: number; seconds?: number }>, total: number, destination: string): void {
  const parts = lines.map(({ at, seconds }, index) => `[${index}]${seconds === undefined ? "" : `atrim=end=${seconds},afade=t=out:st=${Math.max(0, seconds - 0.05)}:d=0.05,`}adelay=${Math.round(at * 1000)}:all=1[v${index}]`);
  ffmpeg([...lines.flatMap(({ file }) => ["-i", file]), "-filter_complex",
    `${parts.join(";")};${lines.map((_, index) => `[v${index}]`).join("")}amix=inputs=${lines.length}:normalize=0,apad=whole_dur=${total}[out]`,
    "-map", "[out]", "-ar", "48000", "-ac", "2", "-t", String(total), destination]);
}

/** Brings a track to a loudness: with a single gain when its peaks leave room for one, or else by holding the loudest moments down. `encoding` says how to write it. */
export function normalizeLoudness(source: string, destination: string, { loudness, peak }: { loudness: number; peak: number }, encoding: readonly string[] = ["-ar", "48000", "-ac", "2"]): void {
  const target = `I=${loudness}:TP=${peak}:LRA=11`;
  const heard = JSON.parse(analyseAudio(source, `loudnorm=${target}:print_format=json`).match(/\{[^{}]*"input_i"[^{}]*\}/)![0]);
  ffmpeg(["-i", source, "-af",
    `loudnorm=${target}:linear=true:measured_I=${heard.input_i}:measured_TP=${heard.input_tp}:measured_LRA=${heard.input_lra}:measured_thresh=${heard.input_thresh}:offset=${heard.target_offset}`,
    ...encoding, destination]);
}
