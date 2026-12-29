/** `keating explain`: what its arguments mean, and what it tells the person who ran it. */
import { join, relative } from "node:path";

import { makeFilm, type Film, type Narrator } from "./code-explainer.js";
import { findRenderer, HYPERFRAMES, renderFilm } from "./code-explainer-render.js";

export interface ExplainTools {
  narrator?: Narrator;
  findRenderer: () => ReturnType<typeof findRenderer>;
  renderFilm: typeof renderFilm;
  say: (line: string) => void;
}

const HELP = `Usage: keating explain <film.json> [--out=DIR] [--voice[=NAME]] [--no-render]

Makes a narrated film about code from scene data: a page that plays in any browser, captions, and an MP4.

  film.json       An outline (title, kind, steps) or a finished spec (scenes). A film saved from the library works too.
                  Code it names but does not carry is read from this project, or from the commits it names.
  --out=DIR       Where to write. Defaults to .keating/outputs/explainers/<title>.
  --voice[=NAME]  Record the narration with fal.ai, billed to your key in FAL_KEY. Only the spoken words are sent.
                  Lines that have not changed are not recorded again.
  --no-render     Skip the MP4, which needs Chrome, ffmpeg and npx.

The guide is docs/code-explainers.md.`;

function parse(args: readonly string[]): { input?: string; out?: string; voice?: string | true; render: boolean } {
  const options: ReturnType<typeof parse> = { render: true };
  for (let index = 0; index < args.length; index++) {
    const [name, ...rest] = args[index]!.split("=");
    const value = rest.length ? rest.join("=") : undefined;
    if (name === "--out") options.out = value ?? args[++index];
    else if (name === "--voice" && value !== "") options.voice = value ?? true;
    else if (name === "--no-render" && value === undefined) options.render = false;
    else if (name!.startsWith("-") || options.input !== undefined) throw new Error(`explain does not know what to do with ${args[index]}. Run keating explain --help.`);
    else options.input = args[index];
    if (name === "--out" && !options.out) throw new Error("--out needs a folder, such as --out=films/startup.");
  }
  return options;
}

export async function explainCommand(cwd: string, args: readonly string[], tools: Partial<ExplainTools> = {}): Promise<void> {
  const { narrator, findRenderer: find, renderFilm: render, say } = { findRenderer, renderFilm, say: console.log, ...tools };
  if (args.includes("--help") || args.includes("-h")) return say(HELP);
  const { input, out, voice, render: wanted } = parse(args);
  if (!input) throw new Error("explain needs a file. Run keating explain --help.");
  const film = await makeFilm(cwd, input, { out, voice, narrator, onProgress: say });
  /** A path as seen from here, or all of it when it is somewhere else. */
  const show = (path: string) => { const near = relative(cwd, path); return /^\.\.(?:[\\/]|$)/.test(near) ? path : near; };
  const scenes = film.spec.scenes.length;
  say(`${film.spec.title}: ${scenes} ${scenes === 1 ? "scene" : "scenes"}, ${length(film)}`);
  say(`Watch it in a browser: ${show(film.page)}`);
  say(`Captions: ${show(film.captions)}`);
  if (film.narration) say(`Narration: ${show(film.narration)}`);
  if (!wanted) return;
  const renderer = find();
  if ("missing" in renderer) {
    say(`No video was rendered. ${renderer.missing.join("\n")}`);
    return;
  }
  say(`Rendering the video with ${HYPERFRAMES}. This takes a few minutes.`);
  await render(film.folder, film.name, renderer, { fps: film.timing.fps, quiet: !process.stderr.isTTY });
  say(`Video: ${show(join(film.folder, `${film.name}.mp4`))}`);
}

const length = ({ timing: { total } }: Film): string => `${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, "0")}`;
