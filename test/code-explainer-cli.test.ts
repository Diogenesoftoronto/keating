import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CODE_EXPLAINER_LAYOUTS, codeExplainerSpecIssues, type CodeExplainerSpec } from "../packages/learner-contracts/src/code-explainer.js";
import { speakable, timingMatches, type ExplainerTiming } from "../shared/code-explainer/index.js";
import { explainCommand, type ExplainTools } from "../src/core/code-explainer-command.js";
import { makeFilm, type Narrator } from "../src/core/code-explainer.js";
import { findRenderer, HYPERFRAMES, renderFilm } from "../src/core/code-explainer-render.js";
import { analyseAudio, audioSeconds, falRequest, NARRATION_MODEL, recordNarration, takeId } from "../src/core/code-explainer-voice.js";

const posix = process.platform !== "win32";
const folders: string[] = [];
const realFetch = globalThis.fetch;
const realEnvironment = { ...process.env };
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of Object.keys(process.env)) if (!(name in realEnvironment)) delete process.env[name];
  Object.assign(process.env, realEnvironment);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A project on disk, with the files given. */
function project(files: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "keating-explain-"));
  folders.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}
const git = (root: string, ...words: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...words], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const read = (folder: string, file: string) => JSON.parse(readFileSync(join(folder, file), "utf8"));

const SOURCE = "import { open } from './disk.js';\n\nexport function load(path: string) {\n  if (path.includes('..')) return refuse(path);\n  return open(path);\n}\n\nfunction refuse(path: string) {\n  throw new Error(`${path} is outside`);\n}\n";
const places = {
  title: "The door to the disk", kind: "tour",
  steps: [
    { title: "One way in", why: "Every read goes through `load`. A path that climbs out is refused.", path: "src/load.ts", startLine: 3, endLine: 6, symbols: ["load"], edges: [{ to: "refuse" }] },
    { title: "Saying no", why: "The error names the path, so the reader knows what to fix.", path: "src/load.ts", startLine: 8, endLine: 10, symbols: ["refuse"] },
  ],
};

describe("keating explain, from a list of places", () => {
  test("reads the code from the project, and carries only the lines it shows", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places });
    const film = await makeFilm(root, "film.json");
    expect(film.folder).toBe(join(root, ".keating/outputs/explainers/the-door-to-the-disk"));
    expect(readdirSync(film.folder).sort()).toEqual(["captions.vtt", "gsap.js", "hyperframes.json", "index.html", "meta.json", "player.html", "spec.json", "timing.json"]);
    const spec: CodeExplainerSpec = read(film.folder, "spec.json");
    expect(codeExplainerSpecIssues(spec)).toEqual([]);
    expect(spec.files.map(({ path, language, startLine }) => [path, language, startLine])).toEqual([["src/load.ts", "typescript", 3], ["src/load.ts", "typescript", 8]]);
    expect(JSON.stringify(spec)).not.toContain("disk.js");
    const timing: ExplainerTiming = read(film.folder, "timing.json");
    expect(timingMatches(spec, timing)).toBe(true);
    expect(readFileSync(film.captions, "utf8")).toStartWith("WEBVTT\n");
    const composition = readFileSync(join(film.folder, "index.html"), "utf8");
    expect(composition).toContain('data-composition-id="code-explainer"');
    expect(composition).not.toContain("<audio");
    expect(composition).toContain('<script src="gsap.js"></script>');
    // A folder with two compositions would be rendered with its sound twice.
    expect(readFileSync(film.page, "utf8")).not.toContain("data-composition-id");
    // The finished spec makes the same film again, byte for byte.
    const again = await makeFilm(root, ".keating/outputs/explainers/the-door-to-the-disk/spec.json", { out: "again" });
    for (const file of ["index.html", "player.html", "captions.vtt", "timing.json", "spec.json"]) expect(readFileSync(join(again.folder, file), "utf8")).toBe(readFileSync(join(film.folder, file), "utf8"));
  });

  test("compares with the last commit when a change names none, and with the commits when it does", async () => {
    const root = project({ "src/load.ts": SOURCE });
    git(root, "init", "-q");
    git(root, "add", ".");
    git(root, "commit", "-qm", "first");
    const first = git(root, "rev-parse", "HEAD");
    writeFileSync(join(root, "src/load.ts"), SOURCE.replace("path.includes('..')", "!inside(path)"));
    const change = { title: "A better check", kind: "change", steps: [{ title: "Ask the path itself", why: "Two dots are not the only way out.", path: "src/load.ts", startLine: 3, endLine: 6, before: { path: "src/load.ts", startLine: 3, endLine: 6 }, change: "changed" }] };
    const sides = async (file: string, outline: unknown) => {
      writeFileSync(join(root, file), JSON.stringify(outline));
      const { spec } = await makeFilm(root, file);
      return Object.fromEntries(spec.files.map(({ revision, source }) => [revision ?? "now", source.split("\n")[1]]));
    };
    const old = "  if (path.includes('..')) return refuse(path);";
    const now = "  if (!inside(path)) return refuse(path);";
    expect(await sides("uncommitted.json", change)).toEqual({ before: old, now });
    git(root, "commit", "-qam", "second");
    const second = git(root, "rev-parse", "HEAD");
    // What is on disk by now does not matter to a film about two commits.
    writeFileSync(join(root, "src/load.ts"), "// gone\n");
    expect(await sides("both.json", { ...change, repo: { name: "door", commit: second, baseCommit: first } })).toEqual({ before: old, now });
    expect(await sides("one.json", { ...change, repo: { name: "door", commit: second } })).toEqual({ before: old, now });
    await expect(sides("gone.json", { ...change, repo: { name: "door", commit: "0".repeat(40) } })).rejects.toThrow('src/load.ts could not be read at 0000000000000000000000000000000000000000. Fetch that commit, or put the code under "files".');
    await expect(sides("option.json", { ...change, repo: { name: "door", commit: "--output=/tmp/x" } })).rejects.toThrow("repo.commit and repo.baseCommit must each be a commit id, branch or tag.");
  }, 30_000);

  test("never reads outside the project", async () => {
    const outside = project({ "secret.ts": SOURCE });
    const root = project({});
    symlinkSync(join(outside, "secret.ts"), join(root, "link.ts"));
    const at = (path: string) => ({ ...places, steps: [{ ...places.steps[0], path }] });
    writeFileSync(join(root, "link.json"), JSON.stringify(at("link.ts")));
    writeFileSync(join(root, "climb.json"), JSON.stringify(at(`../${outside.split("/").at(-1)}/secret.ts`)));
    await expect(makeFilm(root, "link.json")).rejects.toThrow("link.ts leads outside this project.");
    await expect(makeFilm(root, "climb.json")).rejects.toThrow("steps[0].path must be a path relative to the repository root");
    expect(readdirSync(root).sort()).toEqual(["climb.json", "link.json", "link.ts"]);
  });

  test("says what is wrong in words that help", async () => {
    const root = project({ "src/load.ts": SOURCE, "broken.json": "{", "wrong.json": { ...places, kind: "story" }, "past.json": { ...places, steps: [{ ...places.steps[0], endLine: 40 }] }, "absent.json": { ...places, steps: [{ ...places.steps[0], path: "src/save.ts" }] } });
    await expect(makeFilm(root, "nothing.json")).rejects.toThrow("There is no file at nothing.json.");
    await expect(makeFilm(root, "broken.json")).rejects.toThrow("broken.json is not valid JSON");
    await expect(makeFilm(root, "wrong.json")).rejects.toThrow("wrong.json cannot be made into a film:\n  kind must be tour or change.");
    await expect(makeFilm(root, "past.json")).rejects.toThrow("steps[0] asks for lines 3 to 40 of src/load.ts, which has 10.");
    await expect(makeFilm(root, "absent.json")).rejects.toThrow("src/save.ts is not in this project.");
  });

  test("does not replace a page that is not a film", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places, "index.html": "<h1>My site</h1>" });
    await expect(makeFilm(root, "film.json", { out: "." })).rejects.toThrow("is a page of your own");
    expect(readFileSync(join(root, "index.html"), "utf8")).toBe("<h1>My site</h1>");
    // Its own film may be made again in the same place, even from the spec in that folder.
    const film = await makeFilm(root, "film.json", { out: "films/door" });
    writeFileSync(join(film.folder, "spec.json"), JSON.stringify(film.spec));
    await makeFilm(root, "films/door/spec.json", { out: "films/door" });
    expect(readFileSync(join(film.folder, "spec.json"), "utf8")).toBe(JSON.stringify(film.spec));
  });
});

describe("the narration", () => {
  /** Speaks at ten characters a second, after a quarter of a second of nothing. */
  const reader = () => {
    const heard = { lines: [] as string[], mixed: undefined as Parameters<Narrator["mix"]> | undefined };
    const narrator: Narrator = {
      record: async (texts, { onRecord }) => texts.map((text) => {
        heard.lines.push(text);
        onRecord?.(text);
        return { file: `${heard.lines.length}.mp3`, seconds: 0.25 + text.length / 10, characters: Array.from(text, (_, index) => ({ start: 0.25 + index / 10, end: 0.35 + index / 10 })) };
      }),
      mix: (...arguments_) => { heard.mixed = arguments_; writeFileSync(arguments_[2], "sound"); },
    };
    return { heard, narrator };
  };

  test("sets the pace, word by word, and every take starts when its scene says", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places });
    const { heard, narrator } = reader();
    const said: string[] = [];
    const film = await makeFilm(root, "film.json", { voice: true, narrator, onProgress: (message) => said.push(message) });
    const { spec, timing } = film;
    expect(heard.lines).toEqual(spec.scenes.map((scene) => speakable(scene.narration)));
    // Only words go out. The code stays here.
    expect(heard.lines.join(" ")).not.toContain("refuse(path)");
    expect(said).toEqual(spec.scenes.map((_, index) => `Recording scene ${index + 1} of ${spec.scenes.length}`));
    timing.scenes.forEach((scene, index) => expect(scene.voDuration).toBeCloseTo(0.25 + heard.lines[index]!.length / 10, 2));
    const scene = timing.scenes.findIndex((entry) => entry.text.includes("Every read"));
    const word = timing.scenes[scene]!.words.find((entry) => entry.w.includes("refused"))!;
    expect(word.s).toBeCloseTo(timing.scenes[scene]!.voStart + 0.25 + heard.lines[scene]!.indexOf("refused") / 10, 2);
    expect(word.e).toBeCloseTo(word.s + "refused".length / 10, 2);
    const [lines, total, destination] = heard.mixed!;
    expect(lines.map((line) => line.at)).toEqual(timing.scenes.map((entry) => entry.voStart));
    expect(total).toBe(timing.total);
    expect(destination).toBe(film.narration!);
    for (const page of ["index.html", "player.html"]) expect(readFileSync(join(film.folder, page), "utf8")).toContain('<audio id="narration" src="narration.m4a" data-start="0"');
    // English words for the signs in a name would sound odd in a film told in another language.
    writeFileSync(join(root, "autre.json"), JSON.stringify({ ...spec, language: "fr", scenes: spec.scenes.map((entry) => ({ ...entry, narration: "Tout passe par `load()`.", layout: { type: "title" } })) }));
    const french = reader();
    await makeFilm(root, "autre.json", { voice: true, narrator: french.narrator });
    expect(new Set(french.heard.lines)).toEqual(new Set(["Tout passe par load()."]));
  });

  const fal = (answers: Record<string, () => Response | Promise<Response>>) => {
    const asked: Array<{ url: string; body?: unknown; key: string | null }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      asked.push({ url, key: new Headers(init.headers).get("Authorization"), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const answer = answers[url];
      if (!answer) throw new TypeError(`Nothing answers ${url}`);
      return answer();
    }) as unknown as typeof fetch;
    return asked;
  };
  const queue = "https://queue.fal.run/voices/one";
  const job = { status_url: `${queue}/requests/7/status`, response_url: `${queue}/requests/7` };

  test("waits for a job, and keeps the key to its own service and out of its messages", async () => {
    let polls = 0;
    const asked = fal({ [queue]: () => Response.json(job), [job.status_url]: () => Response.json({ status: ++polls < 2 ? "IN_PROGRESS" : "COMPLETED" }), [job.response_url]: () => Response.json({ audio: { url: "https://files.example/a.mp3" } }) });
    expect(await falRequest("voices/one", { text: "Hello" }, "s3cret")).toEqual({ audio: { url: "https://files.example/a.mp3" } });
    expect(asked.map(({ url }) => url)).toEqual([queue, job.status_url, job.status_url, job.response_url]);
    expect(asked[0]!.body).toEqual({ text: "Hello" });
    fal({ [queue]: () => new Response("Key s3cret has no credit", { status: 403 }) });
    await expect(falRequest("voices/one", {}, "s3cret")).rejects.toThrow("fal.ai answered 403 for voices/one: Key [key] has no credit");
    const lured = fal({ [queue]: () => Response.json({ ...job, status_url: "https://elsewhere.example/status" }) });
    await expect(falRequest("voices/one", {}, "s3cret")).rejects.toThrow("did not queue the job");
    expect(lured).toHaveLength(1);
    // A job that may already be running is never sent twice.
    const lost = fal({});
    await expect(falRequest("voices/one", {}, "s3cret")).rejects.toThrow("Nothing answers");
    expect(lost).toHaveLength(1);
    process.env.KEATING_OFFLINE = "1";
    const silent = fal({});
    await expect(falRequest("voices/one", {}, "s3cret")).rejects.toThrow("KEATING_OFFLINE=1");
    expect(silent).toHaveLength(0);
  });

  /** A voice service that says ten characters a second, and always sounds the same. */
  const service = (root: string, sound: string) => {
    const file = join(root, "voice.mp3");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", sound, file]);
    const asked: Array<{ url: string; key: string | null }> = [];
    const lines: string[] = [];
    const address = `https://queue.fal.run/${NARRATION_MODEL}`;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      asked.push({ url, key: new Headers(init.headers).get("Authorization") });
      if (url === address) {
        const job = `${address}/requests/${lines.push(JSON.parse(String(init.body)).text) - 1}`;
        return Response.json({ status_url: `${job}/status`, response_url: job });
      }
      if (url.endsWith("/status")) return Response.json({ status: "COMPLETED" });
      if (url.endsWith(".mp3")) return new Response(readFileSync(file));
      const letters = [...lines[Number(url.split("/").at(-1))]!];
      return Response.json({ audio: { url: "https://files.example/a.mp3" }, timestamps: [{ characters: letters, character_start_times_seconds: letters.map((_, index) => index / 10), character_end_times_seconds: letters.map((_, index) => (index + 1) / 10) }] });
    }) as unknown as typeof fetch;
    return { asked, lines };
  };
  const audio = test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"));

  audio("records a line once, and again only when it changes", async () => {
    const root = project();
    const { asked } = service(root, "sine=duration=3");
    let keys = 0;
    const options = { cache: join(root, "takes"), key: async () => { keys++; return "s3cret"; } };
    const [take] = await recordNarration(["Ten chars."], options);
    expect(take!.characters).toHaveLength(10);
    // It stops soon after the last letter, however long the file goes on. The full stop is a pause, not a word.
    expect(take!.seconds).toBeCloseTo(0.9 + 0.25, 5);
    expect(audioSeconds(take!.file)).toBeGreaterThan(2.9);
    expect(asked.find(({ url }) => url.endsWith(".mp3"))!.key).toBeNull();
    const calls = asked.length;
    await recordNarration(["Ten chars."], options);
    expect(asked).toHaveLength(calls);
    expect(keys).toBe(1);
    await recordNarration(["Ten chars!"], options);
    expect(asked.length).toBeGreaterThan(calls);
    expect(readdirSync(options.cache).filter((file) => !/^[0-9a-f]{20}\.(?:mp3|json)$/.test(file))).toEqual([]);
  }, 30_000);

  audio("makes one track as long as the film, loud enough and never too loud", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places });
    process.env.FAL_KEY = "s3cret";
    // Quiet speech with a hard consonant every second.
    const { asked, lines } = service(root, "aevalsrc=0.9*sin(1900*t)*lt(mod(t\\,1)\\,0.02)+0.03*sin(1900*t):duration=20");
    const film = await makeFilm(root, "film.json", { voice: true });
    expect([...lines].sort()).toEqual(film.spec.scenes.map((scene) => speakable(scene.narration)).sort());
    expect(asked.filter(({ url, key }) => key !== null && !url.startsWith("https://queue.fal.run/"))).toEqual([]);
    expect(audioSeconds(film.narration!)).toBeCloseTo(film.timing.total, 1);
    const heard = analyseAudio(film.narration!, "ebur128=peak=true");
    expect(Number(/I:\s+(\S+) LUFS(?![\s\S]*I:)/.exec(heard)![1])).toBeWithin(-17.5, -14.5);
    expect(Number(/Peak:\s+(\S+) dBFS/.exec(heard)![1])).toBeLessThan(0);
    // Nothing is left over from making it, and the key is nowhere.
    expect(readdirSync(film.folder).filter((file) => file.includes("narration"))).toEqual(["narration.m4a"]);
    const written = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    expect(written.filter((file) => readFileSync(file).includes("s3cret"))).toEqual([]);
  }, 60_000);

  test("names a take as the film scripts always have, so their recordings are still found", () => {
    expect(takeId("fal", "google/gemini-3.8-flash-tts", "Kore", "calm", "That is all.")).toBe("5308f855437596bceb11");
  });
});

describe("the video", () => {
  const command = async (root: string, words: string[], tools: Partial<ExplainTools> = {}) => {
    const lines: string[] = [];
    await explainCommand(root, words, { say: (line) => lines.push(line), findRenderer: () => { throw new Error("The renderer was looked for"); }, ...tools });
    return lines;
  };

  test("is rendered beside the pages, or the command says what it takes", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places });
    const film = ".keating/outputs/explainers/the-door-to-the-disk";
    expect((await command(root, ["film.json", "--no-render"])).slice(1)).toEqual([`Watch it in a browser: ${film}/player.html`, `Captions: ${film}/captions.vtt`]);
    const missing = await command(root, ["film.json"], { findRenderer: () => ({ missing: ["Chrome or Chromium was not found.", "npx was not found."] }) });
    expect(missing.at(-1)).toBe("No video was rendered. Chrome or Chromium was not found.\nnpx was not found.");
    expect(existsSync(join(root, film, "player.html"))).toBe(true);
    const rendered: unknown[] = [];
    const renderer = { browser: "chrome", ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
    const lines = await command(root, ["--out", "films/door", "film.json"], { findRenderer: () => renderer, renderFilm: async (...given) => { rendered.push(given.slice(0, 3)); } });
    expect(rendered).toEqual([[join(root, "films/door"), "the-door-to-the-disk", renderer]]);
    expect(lines.at(-1)).toBe("Video: films/door/the-door-to-the-disk.mp4");
    expect((await command(root, ["film.json", "--out=.", "--no-render"])).at(-1)).toBe("Captions: captions.vtt");
    const elsewhere = project();
    expect((await command(root, ["film.json", `--out=${elsewhere}`, "--no-render"])).at(-1)).toBe(`Captions: ${join(elsewhere, "captions.vtt")}`);
  });

  test("explains its arguments, and stops at one it does not know", async () => {
    const root = project({ "src/load.ts": SOURCE, "film.json": places });
    expect((await command(root, ["--help"]))[0]).toStartWith("Usage: keating explain <film.json>");
    for (const words of [["film.json", "--fast"], ["film.json", "other.json"], ["film.json", "--voice="], ["film.json", "--no-render=1"]]) {
      await expect(command(root, words)).rejects.toThrow(`explain does not know what to do with ${words[1]}.`);
    }
    await expect(command(root, ["film.json", "--out"])).rejects.toThrow("--out needs a folder");
    await expect(command(root, ["--no-render"])).rejects.toThrow("explain needs a file.");
    expect(existsSync(join(root, ".keating"))).toBe(false);
  });

  const script = (path: string, body: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };

  test.skipIf(!posix)("finds the newest headless browser, and names everything that is missing", () => {
    const home = project();
    const bin = join(home, "bin");
    const here = { PATH: bin, XDG_CACHE_HOME: join(home, ".cache"), PLAYWRIGHT_BROWSERS_PATH: join(home, "browsers") };
    expect(findRenderer(here, home)).toMatchObject({ missing: [expect.stringContaining("Chrome or Chromium was not found."), expect.stringContaining("ffmpeg was not found."), expect.stringContaining("ffprobe was not found."), "npx was not found. It comes with Node.js."] });
    const ffmpeg = script(join(bin, "ffmpeg"), "echo ' V....D libopenh264 H.264'");
    const ffprobe = script(join(bin, "ffprobe"), "exit 0");
    script(join(bin, "npx"), "exit 0");
    script(join(bin, "chromium"), "exit 0");
    expect(findRenderer(here, home)).toEqual({ missing: [`${ffmpeg} was built without the libx264 encoder, which HyperFrames uses for MP4. Set FFMPEG_PATH to an ffmpeg that has it.`] });
    // Some Linux systems have both, from a build that cannot open what the first one makes.
    script(ffmpeg, "echo ' V....D libx264 H.264'");
    script(ffprobe, "cat > /dev/null; exit 1");
    expect(findRenderer(here, home)).toEqual({ missing: [`${ffprobe} cannot open H.264 video, which HyperFrames checks its work with. Set FFPROBE_PATH to one from a complete ffmpeg.`] });
    script(ffprobe, "[ \"$(wc -c)\" -eq 52 ]");
    // A Mac's own encoder does as well.
    for (const encoder of ["h264_videotoolbox", "libx264"]) {
      script(ffmpeg, `echo ' V....D ${encoder} H.264'`);
      expect(findRenderer(here, home)).toEqual({ browser: join(bin, "chromium"), ffmpeg, ffprobe });
    }
    for (const version of ["999", "1255", "1090"]) script(join(home, "browsers", `chromium_headless_shell-${version}`, "chrome-headless-shell-linux64", "chrome-headless-shell"), "exit 0");
    expect(findRenderer(here, home)).toMatchObject({ browser: join(home, "browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell") });
    const shell = script(join(home, ".cache/puppeteer/chrome-headless-shell/linux-160.0.1/chrome-headless-shell-linux64/chrome-headless-shell"), "exit 0");
    expect(findRenderer(here, home)).toMatchObject({ browser: shell });
    expect(findRenderer({ ...here, CHROME_PATH: join(bin, "chromium") }, home)).toMatchObject({ browser: join(bin, "chromium") });
    expect(findRenderer({ ...here, CHROME_PATH: "/no/such/chrome" }, home)).toEqual({ missing: ["CHROME_PATH names /no/such/chrome, which does not exist."] });
  });

  test.skipIf(!posix)("runs HyperFrames without the keys in the environment, and leaves no half-made video", async () => {
    const root = project();
    const film = join(root, "a film");
    mkdirSync(film);
    script(join(root, "bin/npx"), 'printf "%s\\n" "$@" > words; env > seen; while [ "$1" != "--output" ]; do shift; done; echo video > "$2"; mkdir "$(dirname "$2")/work-1"; [ -z "$PRODUCER_FAIL" ] || { echo "no luck" >&2; exit 3; }');
    Object.assign(process.env, { PATH: `${join(root, "bin")}:${process.env.PATH}`, FAL_KEY: "s3cret", OPENAI_API_KEY: "s3cret", npm_config__authToken: "s3cret" });
    const renderer = { browser: "/browsers/shell", ffmpeg: "/tools/ffmpeg", ffprobe: "/tools/ffprobe" };
    await renderFilm(film, "door", renderer, { fps: 30, quiet: true });
    expect(readFileSync(join(film, "words"), "utf8").trim().split("\n")).toEqual(["--yes", HYPERFRAMES, "render", ".", "--output", expect.stringMatching(/^\.render-\w+\/film\.mp4$/), "--fps", "30", "--strict", "--no-best-effort"]);
    const seen = readFileSync(join(film, "seen"), "utf8");
    expect(seen).not.toContain("s3cret");
    for (const line of ["HYPERFRAMES_BROWSER_PATH=/browsers/shell", "HYPERFRAMES_FFMPEG_PATH=/tools/ffmpeg", "HYPERFRAMES_NO_TELEMETRY=1", "HYPERFRAMES_NO_AUTO_INSTALL=1", "DO_NOT_TRACK=1"]) expect(seen).toContain(line);
    expect(readFileSync(join(film, "door.mp4"), "utf8")).toBe("video\n");
    process.env.PRODUCER_FAIL = "1";
    await expect(renderFilm(film, "window", renderer, { fps: 30, quiet: true })).rejects.toThrow("HyperFrames could not render the film.\nno luck");
    expect(readdirSync(film).sort()).toEqual(["door.mp4", "seen", "words"]);
  });
});

test("the guide names every layout, and its examples are films", async () => {
  const guide = readFileSync(join(import.meta.dir, "../docs/code-explainers.md"), "utf8");
  for (const layout of CODE_EXPLAINER_LAYOUTS) expect(guide).toContain(`| \`${layout}\` | `);
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1]!);
  const root = project(Object.fromEntries(examples.map((example, index) => [`${index}.json`, example])));
  const films = await Promise.all(examples.map((_, index) => makeFilm(root, `${index}.json`)));
  expect(films.map((film) => film.spec.scenes.length)).toEqual([5, 1]);
});
