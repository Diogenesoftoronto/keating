// Builds paper-reader.html from reader.body.html and reader.css, on top of the 2026-11-19 chat board.
// Usage: node build.mjs [--abs]   (--abs writes absolute image paths, for previews that inline local files)
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { GLYPHS, svg } from "../2026-11-19-review-chat-mockups/src/glyphs.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const board = join(here, "../2026-11-19-review-chat-mockups/src");
const abs = process.argv.includes("--abs");
const read = (f) => readFileSync(f, "utf8");
const b64 = (f, mime) => `data:${mime};base64,${readFileSync(f).toString("base64")}`;

// Only the board blocks the reader uses: chrome, tokens, header, chat and phones.
const KEEP = ["Page chrome", "Keating tokens", "App header", "Chat", "Phones"];
const sheet = read(join(board, "shared.css"));
const marks = [...sheet.matchAll(/\/\* ── ([^─*]+?) (?:─+|── \*\/)/g)].map((m) => [m.index, m[1].trim()]);
let css = "";
marks.forEach(([start, name], k) => { if (KEEP.some((p) => name.startsWith(p))) css += sheet.slice(start, marks[k + 1]?.[0] ?? sheet.length); });

const margin = b64(join(here, "../../../web/src/assets/fonts/keating-type/KeatingMargin-Regular.woff2"), "font/woff2");
const fontFace = `@font-face{font-family:"Keating Margin";src:url(${margin}) format("woff2");font-weight:400;font-display:swap}`;
const fonts = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;0,7..72,700;1,7..72,400&family=Space+Mono:wght@400;700&display=swap">`;
const vars = `:root{--bot-img:url(${b64(join(board, "assets/bot.png"), "image/png")});--logo-img:url(${b64(join(board, "assets/logo.png"), "image/png")});--seat-img:url(${b64(join(board, "assets/bot-sit.webp"), "image/webp")})}`;

let body = read(join(here, "reader.body.html"));
body = body.replace(/\{\{i:([a-z]+)(?::([a-z ]+))?\}\}/g, (_, id, cls) => { if (!GLYPHS[id]) throw new Error(`no glyph "${id}"`); return svg(id, cls ?? ""); });
body = body.replace(/\{\{page:(\d+)\}\}/g, (_, n) => abs ? join(here, `assets/page-${n}.webp`) : `assets/page-${n}.webp`);
const left = body.match(/\{\{[^}]*\}\}/g);
if (left) throw new Error("unresolved macros: " + left.join(" "));

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Keating paper reader</title>${fonts}<style>${vars}${fontFace}${css}${read(join(here, "reader.css"))}</style></head><body>${body}
<script>${read(join(board, "shared.js"))}</script></body></html>`;
const out = abs ? process.argv[process.argv.indexOf("--abs") + 1] : join(here, "paper-reader.html");
writeFileSync(out, html);
console.log(out, (html.length / 1024).toFixed(0) + " KB");
