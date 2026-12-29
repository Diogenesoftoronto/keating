#!/usr/bin/env bun

// Turn recordings from scripts/tui-capture.py into PNGs with xterm.js in
// headless Chromium, so a still shows what a real terminal emulator drew.
//
//   bun scripts/tui-render.mjs CAST.json [more.json ...] --out DIR [--only home,answer]
//
// Marks named `<name>-00`, `<name>-01`, … are joined into one strip per name.
// Chromium comes from KEATING_CHROMIUM, or from Playwright's browser cache.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const FONT = '"Adwaita Mono", "DejaVu Sans Mono", "Noto Sans Mono", monospace';

function findChromium() {
  if (process.env.KEATING_CHROMIUM) return process.env.KEATING_CHROMIUM;
  const cache = join(homedir(), ".cache", "ms-playwright");
  const shells = existsSync(cache)
    ? readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse()
    : [];
  for (const shell of shells) {
    const binary = join(cache, shell, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (existsSync(binary)) return binary;
  }
  throw new Error("No headless Chromium found. Set KEATING_CHROMIUM to a chrome-headless-shell binary.");
}

/** A minimal DevTools client: one page, plain request and response. */
async function openPage() {
  const profile = mkdtempSync(join(tmpdir(), "keating-render-"));
  const child = spawn(findChromium(), [
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars",
    "--force-device-scale-factor=1", "--font-render-hinting=none", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise((resolvePromise, reject) => {
    let log = "";
    child.stderr.on("data", (chunk) => {
      log += chunk;
      const match = /DevTools listening on (ws:\S+)/.exec(log);
      if (match) resolvePromise(match[1]);
    });
    child.once("exit", (code) => reject(new Error(`Chromium exited with ${code}\n${log}`)));
  });
  const { host } = new URL(endpoint);
  const targets = await (await fetch(`http://${host}/json`)).json();
  const socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((done, reject) => { socket.onopen = done; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolvePromise, reject) => {
    id += 1;
    pending.set(id, { resolve: resolvePromise, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression) {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    async close() {
      const exited = new Promise((done) => child.once("exit", done));
      // The browser's own shutdown takes its helper processes with it.
      void send("Browser.close").catch(() => {});
      await Promise.race([exited, new Promise((done) => setTimeout(done, 5_000))]);
      child.kill("SIGKILL");
      socket.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

async function loadTerminal(page) {
  const xterm = join(root, "node_modules", "@xterm", "xterm");
  await page.evaluate(`document.documentElement.innerHTML = '<head><style></style></head><body><div id="t"></div></body>'; 0`);
  await page.evaluate(`document.querySelector("style").textContent = ${JSON.stringify(`${readFileSync(join(xterm, "css", "xterm.css"), "utf8")}
    body { margin: 0; background: #0b0e0c; } #t { display: inline-block; }`)}; 0`);
  await page.evaluate(`${readFileSync(join(xterm, "lib", "xterm.js"), "utf8")}; 0`);
}

async function screenshot(page) {
  const box = await page.evaluate(`(() => {
    const box = document.querySelector(".xterm-screen").getBoundingClientRect();
    return { x: box.x, y: box.y, width: Math.ceil(box.width), height: Math.ceil(box.height), scale: 1 };
  })()`);
  await page.send("Emulation.setDeviceMetricsOverride", { width: box.width, height: box.height, deviceScaleFactor: 1, mobile: false });
  const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: box });
  return { data, width: box.width, height: box.height };
}

/** Lay the frames of one animation out in reading order, four across. */
async function strip(page, frames) {
  const data = await page.evaluate(`(async () => {
    const frames = ${JSON.stringify(frames.map((frame) => frame.data))};
    const images = await Promise.all(frames.map(async (data) => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      return image;
    }));
    const gap = 12, scale = 0.6, columns = Math.min(4, images.length);
    const width = Math.round(images[0].width * scale), height = Math.round(images[0].height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = columns * (width + gap) + gap;
    canvas.height = Math.ceil(images.length / columns) * (height + gap) + gap;
    const context = canvas.getContext("2d");
    context.fillStyle = "#3a3f3c";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    images.forEach((image, index) => {
      context.drawImage(image, gap + (index % columns) * (width + gap), gap + Math.floor(index / columns) * (height + gap), width, height);
    });
    return canvas.toDataURL("image/png").split(",")[1];
  })()`);
  return Buffer.from(data, "base64");
}

async function render(page, path, out, only) {
  const cast = JSON.parse(readFileSync(path, "utf8"));
  const [cols, rows] = cast.size;
  await loadTerminal(page);
  await page.evaluate(`(() => {
    window.term = new Terminal({ cols: ${cols}, rows: ${rows}, fontSize: 18, fontFamily: ${JSON.stringify(FONT)},
      cursorInactiveStyle: "bar", cursorStyle: "bar", allowProposedApi: true, theme: { background: "#101214", foreground: "#d8dee9" } });
    term.open(document.querySelector("#t"));
  })()`);
  const strips = new Map();
  const written = [];
  let cursor = 0;
  for (const mark of cast.marks) {
    let pending = "";
    const flush = async () => {
      if (pending) await page.evaluate(`new Promise((done) => term.write(${JSON.stringify(pending)}, () => done(0)))`);
      pending = "";
    };
    for (; cursor < mark.chunk; cursor += 1) {
      const [, text, size] = cast.chunks[cursor];
      if (size) {
        await flush();
        await page.evaluate(`term.resize(${size[0]}, ${size[1]}); 0`);
      }
      pending += text;
    }
    await flush();
    if (only.length > 0 && !only.some((name) => mark.name.startsWith(name))) continue;
    await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))");
    const shot = await screenshot(page);
    const group = /^(.*)-\d\d$/.exec(mark.name)?.[1];
    if (group) {
      strips.set(group, [...(strips.get(group) ?? []), shot]);
      continue;
    }
    const target = join(out, `${cast.name}.${mark.name}.png`);
    writeFileSync(target, Buffer.from(shot.data, "base64"));
    written.push(target);
  }
  for (const [group, frames] of strips) {
    const target = join(out, `${cast.name}.${group}.strip.png`);
    writeFileSync(target, await strip(page, frames));
    written.push(target);
  }
  return written;
}

const casts = [];
let out = join(root, ".keating", "tui", "captures");
let only = [];
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === "--out") out = resolve(process.argv[++index]);
  else if (argument === "--only") only = process.argv[++index].split(",");
  else casts.push(argument);
}
if (casts.length === 0) {
  console.error(`Usage: bun ${basename(import.meta.path)} CAST.json [...] --out DIR [--only mark,mark]`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const page = await openPage();
try {
  for (const cast of casts) for (const target of await render(page, cast, out, only)) console.log(target);
} finally {
  await page.close();
}
