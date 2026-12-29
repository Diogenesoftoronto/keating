/**
 * Renders a compiled film to MP4 with HyperFrames, which steps through the page
 * frame by frame in headless Chrome. `npx` fetches it when it is first needed.
 * Chrome and ffmpeg have to be there already: nothing here installs them.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";

export const HYPERFRAMES = "hyperframes@0.8.106";

type Environment = Readonly<Record<string, string | undefined>>;

/** The programs a render uses, by path. */
export interface Renderer { browser: string; ffmpeg: string; ffprobe: string }

const windows = process.platform === "win32";
const program = (name: string) => windows ? `${name}.exe` : name;
const NPX = windows ? "npx.cmd" : "npx";
const entries = (folder: string): string[] => { try { return readdirSync(folder); } catch { return []; } };

function onPath(files: readonly string[], env: Environment): string | undefined {
  const folders = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  return files.flatMap((file) => folders.map((folder) => join(folder, file))).find((path) => existsSync(path));
}

/** The newest browser in a cache that keeps a folder for each version, with another for the platform inside it. */
function newestBuild(cache: string, version: RegExp, files: readonly string[]): string | undefined {
  const versions = entries(cache).filter((name) => version.test(name)).sort((left, right) => right.localeCompare(left, "en", { numeric: true }));
  return versions.flatMap((name) => entries(join(cache, name)).flatMap((folder) => files.map((file) => join(cache, name, folder, file)))).find((path) => existsSync(path));
}

/** The headless shell renders fastest, so every copy of it comes before a Chrome made for people. */
function findBrowser(env: Environment, home: string): string | undefined {
  const mac = process.platform === "darwin";
  const caches = mac ? join(home, "Library", "Caches") : windows ? env.LOCALAPPDATA ?? join(home, "AppData", "Local") : env.XDG_CACHE_HOME ?? join(home, ".cache");
  const playwright = env.PLAYWRIGHT_BROWSERS_PATH ?? join(caches, "ms-playwright");
  const shells = ["chrome-headless-shell", "headless_shell"].map(program);
  const applications = mac
    ? ["/Applications", join(home, "Applications")].flatMap((folder) => ["Google Chrome", "Chromium"].map((name) => join(folder, `${name}.app`, "Contents", "MacOS", name)))
    : [env.ProgramW6432, env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].flatMap((folder) => folder ? [join(folder, "Google", "Chrome", "Application", "chrome.exe")] : []);
  return newestBuild(join(home, ".cache", "puppeteer", "chrome-headless-shell"), /./, shells)
    ?? newestBuild(join(home, ".cache", "hyperframes", "chrome", "chrome-headless-shell"), /./, shells)
    ?? newestBuild(playwright, /^chromium_headless_shell-/, shells)
    ?? onPath([...shells, ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"].map(program)], env)
    ?? applications.find((path) => existsSync(path))
    ?? newestBuild(playwright, /^chromium-/, [program("chrome")]);
}

const encodersOf = (ffmpeg: string): string => {
  try { return execFileSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; }
};

/** One black frame of 16 by 16 pixels. Some systems ship an ffprobe that lists H.264 and still cannot open it. */
const FRAME = Buffer.from("AAAAAWdCwArZHsBEAAADAAQAAAMACDxImSAAAAABaMuDyyAAAAFliIQFf///D0UAAULfgA==", "base64");
const readsVideo = (ffprobe: string): boolean => spawnSync(ffprobe, ["-v", "error", "-f", "h264", "-i", "pipe:0"], { input: FRAME, stdio: ["pipe", "ignore", "ignore"] }).status === 0;

/** What this machine renders with, or everything it lacks and how to get it. */
export function findRenderer(env: Environment = process.env, home: string = homedir()): Renderer | { missing: string[] } {
  const missing: string[] = [];
  const find = (variables: readonly string[], search: () => string | undefined, absent: string): string => {
    const variable = variables.find((name) => env[name]);
    const path = variable ? env[variable] : search();
    if (path && existsSync(path)) return path;
    missing.push(variable ? `${variable} names ${path}, which does not exist.` : absent);
    return "";
  };
  const browser = find(["HYPERFRAMES_BROWSER_PATH", "CHROME_PATH"], () => findBrowser(env, home),
    `Chrome or Chromium was not found. Install one, set CHROME_PATH to one, or run: npx ${HYPERFRAMES} browser ensure`);
  const ffmpeg = find(["HYPERFRAMES_FFMPEG_PATH", "FFMPEG_PATH"], () => onPath([program("ffmpeg")], env), "ffmpeg was not found. Install it, or set FFMPEG_PATH to it.");
  const ffprobe = find(["HYPERFRAMES_FFPROBE_PATH", "FFPROBE_PATH"], () => onPath([program("ffprobe")], env), "ffprobe was not found. It comes with ffmpeg. Install it, or set FFPROBE_PATH to it.");
  if (ffmpeg && !/\b(?:libx264|h264_videotoolbox)\b/.test(encodersOf(ffmpeg))) missing.push(`${ffmpeg} was built without the libx264 encoder, which HyperFrames uses for MP4. Set FFMPEG_PATH to an ffmpeg that has it.`);
  if (ffprobe && !readsVideo(ffprobe)) missing.push(`${ffprobe} cannot open H.264 video, which HyperFrames checks its work with. Set FFPROBE_PATH to one from a complete ffmpeg.`);
  if (!onPath([NPX], env)) missing.push("npx was not found. It comes with Node.js.");
  return missing.length ? { missing } : { browser, ffmpeg, ffprobe };
}

/** HyperFrames is somebody else's program. It gets what it needs to run, and none of the keys that may be in the environment. */
const PASSED = /^(?:path|pathext|home|user|logname|term|colorterm|no_color|lang|lc_\w+|tz|tmpdir|temp|tmp|systemroot|systemdrive|comspec|windir|userprofile|appdata|localappdata|programdata|programfiles.*|programw6432|xdg_\w+|ld_library_path|https?_proxy|no_proxy|node_extra_ca_certs|npm_config_(?:cache|registry|userconfig|prefer_offline|offline)|producer_\w+)$/i;

export interface RenderOptions {
  fps: number;
  /** Say nothing while it works. Its last words are part of the error when it fails. */
  quiet?: boolean;
}

/** Renders `index.html` in a folder to a video of that name beside it. */
export async function renderFilm(folder: string, name: string, { browser, ffmpeg, ffprobe }: Renderer, { fps, quiet }: RenderOptions): Promise<void> {
  // HyperFrames keeps its working files beside its output, so it writes to a folder of its own, which goes whatever happens.
  const workshop = mkdtempSync(join(folder, ".render-"));
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([variable]) => PASSED.test(variable))),
    HYPERFRAMES_BROWSER_PATH: browser, HYPERFRAMES_FFMPEG_PATH: ffmpeg, HYPERFRAMES_FFPROBE_PATH: ffprobe,
    HYPERFRAMES_NO_TELEMETRY: "1", HYPERFRAMES_NO_UPDATE_CHECK: "1", HYPERFRAMES_NO_AUTO_INSTALL: "1", HYPERFRAMES_SKIP_SKILLS: "1", DO_NOT_TRACK: "1",
  };
  // Every argument is a bare word, because Windows starts npx through a shell.
  const words = ["--yes", HYPERFRAMES, "render", ".", "--output", `${basename(workshop)}/film.mp4`, "--fps", String(fps), "--strict", "--no-best-effort"];
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(NPX, words, { cwd: folder, env, shell: windows, stdio: quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"] });
      let said = "";
      for (const stream of [child.stdout, child.stderr]) stream?.setEncoding("utf8").on("data", (text: string) => { said = (said + text).slice(-2000); });
      child.on("error", reject);
      child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`HyperFrames could not render the film.${said.trim() ? `\n${said.trim()}` : ""}`)));
    });
    renameSync(join(workshop, "film.mp4"), join(folder, `${name}.mp4`));
  } finally {
    rmSync(workshop, { recursive: true, force: true });
  }
}
