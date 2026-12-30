/**
 * Packs the desktop app in Rust for Linux: an AppImage, a deb and an rpm. It compiles nothing. It takes the finished
 * program and the parts that other scripts have made; desktop/rust/README.md says how to make them.
 *
 *   bun scripts/package-rust.mjs <program> [output folder] [--trial]
 *
 * It needs rpmbuild, dpkg-deb, mksquashfs, readelf and ImageMagick. `--trial` also takes a program that nobody may be
 * given, such as a debug build, and packs it quickly instead of tightly.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, copyFile, cp, lutimes, mkdir, open, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { licences } from "./licences-rust.mjs";
import { download } from "./stage-offline.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packaging = join(desktop, "rust/packaging");
const { version } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const ID = "help.keating.desktop.native";
const PLACE = "opt/keating-rust";

/** By the number in the head of a program for Linux. Every format has its own word for the processor. */
const PROCESSORS = {
  62: { node: "x64", rpm: "x86_64", deb: "amd64", image: "x86_64", triple: "x86_64-unknown-linux-gnu" },
  183: { node: "arm64", rpm: "aarch64", deb: "arm64", image: "arm64", triple: "aarch64-unknown-linux-gnu" },
};

const PARTS = [
  { name: "host", from: "dist/host", has: "host.js", make: "bun scripts/stage-host.mjs" },
  { name: "reader", from: "dist/reader", has: "reader.js", make: "bun scripts/build-reader.mjs" },
  { name: "codebases", from: "../web/public/codebases", has: "index.json", make: "git checkout ../web/public/codebases" },
  { name: "offline", from: "dist/offline", has: "keating-offline", make: "node scripts/stage-offline.mjs", isOptional: true },
];

/** What comes from elsewhere, with the checksum of every file. */
const NODE = { version: "24.23.0", x64: "2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369", arm64: "2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b" };
const RUNTIME = { version: "20251108", x86_64: "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d", aarch64: "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444" };
/** The package for Node says that it is under the MIT licence, but not what else is built into it. */
const ONNX = { version: "1.30.0", files: { LICENSE: "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c", "ThirdPartyNotices.txt": "143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3" } };

/** Which package of Debian and Ubuntu has a library. An rpm asks for the library itself, and rpm finds out for which. */
const DEBIAN = {
  "libasound.so.2": "libasound2t64 | libasound2", "libfreetype.so.6": "libfreetype6",
  "libgcc_s.so.1": "libgcc-s1", "libvulkan.so.1": "libvulkan1", "libxcb.so.1": "libxcb1", "libxkbcommon.so.0": "libxkbcommon0", "libxkbcommon-x11.so.0": "libxkbcommon-x11-0",
};
/** Keating opens these while it runs, so nothing in the program names them. The rpm has them in its own file. */
const DEBIAN_LATER = ["libvulkan1", "libwayland-client0", "xdg-utils"];
const GLIBC = /^(lib(c|m|dl|rt|pthread)\.so|ld-linux)/;
/** Debian counts the C++ library by the compiler that it came with. */
const COMPILERS = { "3.4.29": "11", "3.4.30": "12", "3.4.31": "13.1", "3.4.32": "13.2", "3.4.33": "14", "3.4.34": "15" };

/** Runs a program to its end. What it says is shown only when it fails. */
function run(command, args, environment = {}) {
  return new Promise((done, fail) => {
    const program = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...environment } });
    let said = "";
    for (const stream of [program.stdout, program.stderr]) stream.setEncoding("utf8").on("data", (text) => { said += text; });
    program.on("error", (error) => fail(new Error(`${command} did not start: ${error.message}`)));
    program.on("close", (code) => code === 0 ? done(said) : fail(new Error(`${command} ended with ${code}:\n${said.slice(-4_000)}`)));
  });
}

async function fetched(url, sha256) {
  const cache = join(desktop, "dist/package-cache");
  await mkdir(cache, { recursive: true });
  const path = join(cache, `${sha256.slice(0, 12)}-${basename(url)}`);
  await download(url, path, sha256);
  return path;
}

async function fill(template, target, values) {
  const text = await readFile(join(packaging, template), "utf8");
  await writeFile(target, text.replace(/@([A-Z]+)@/g, (_, name) => {
    if (values[name] === undefined) throw new Error(`Nothing is known for @${name}@ in ${template}.`);
    return values[name];
  }));
}

/** The number of the processor that a program or library for Linux is made for. Nothing for every other file. */
async function processorOf(path) {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(20), 0, 20, 0);
    return bytesRead === 20 && buffer.readUInt32BE(0) === 0x7f454c46 ? buffer.readUInt16LE(18) : undefined;
  } finally {
    await file.close();
  }
}

/**
 * The library that holds the learner's lessons names libatomic.so.1 without using anything of it. Not every system has
 * that one, and nobody installs it for an AppImage, so there no lesson could be opened. This takes the name out.
 */
async function forgetAtomic(path) {
  if (/ UND __atomic_/.test(await run("readelf", ["-W", "--dyn-syms", path]))) throw new Error(`${path} uses libatomic.so.1 now. It has to come along.`);
  const file = await readFile(path);
  const at = (place) => Number(file.readBigUInt64LE(place));
  const parts = Array.from({ length: file.readUInt16LE(56) }, (_, index) => at(32) + index * file.readUInt16LE(54))
    .map((head) => ({ kind: file.readUInt32LE(head), offset: at(head + 8), address: at(head + 16), size: at(head + 32) }));
  const { offset, size } = parts.find(({ kind }) => kind === 2); // the list for the program that loads libraries
  const lines = Array.from({ length: size / 16 }, (_, index) => offset + index * 16);
  const names = at(lines.find((line) => at(line) === 5) + 8);
  const loaded = parts.find(({ kind, address, size }) => kind === 1 && names >= address && names < address + size);
  const name = (line) => {
    const start = names - loaded.address + loaded.offset + at(line + 8);
    return file.toString("latin1", start, file.indexOf(0, start));
  };
  const line = lines.find((line) => at(line) === 1 && name(line) === "libatomic.so.1");
  if (line === undefined) return;
  file.copyWithin(line, line + 16, offset + size); // the list ends with empty lines, so there is one more now
  await writeFile(path, file);
}

/** Nobody may be given a program that others can steer, that is not a release build, or that says where it was built. */
async function checkRelease(program) {
  const content = await readFile(program);
  const places = [resolve(desktop, ".."), homedir(), process.env.CARGO_HOME].filter((place) => place && place !== "/");
  const reasons = places.filter((place) => content.includes(place)).map((place) => `It holds the path ${place}.`);
  if (content.includes("GPUI_KIT_DRIVER")) reasons.push("It was built with the feature `driver`.");
  if (/ \.symtab /.test(await run("readelf", ["-SW", program]))) reasons.push("It is not a release build.");
  if (reasons.length) throw new Error(`Nobody may be given ${program}. ${reasons.join(" ")} Build it as desktop/rust/README.md says.`);
}

/** Puts everything where it will lie on a learner's computer, and says which parts were left out. */
async function gather({ program, machine, root, work, epoch }) {
  const [app, resources, share] = [join(root, PLACE), join(root, PLACE, "resources"), join(root, "usr/share")];
  await mkdir(resources, { recursive: true });
  await copyFile(program, join(app, "keating"));
  const without = [];
  for (const { name, from, has, make, isOptional } of PARTS) {
    if (existsSync(join(desktop, from, has))) {
      // Bare is another program like Node. Some packages bring their libraries for both.
      await cp(join(desktop, from), join(resources, name), { recursive: true, dereference: true, filter: (path) => !path.endsWith(".bare") });
    } else if (isOptional) without.push(`${name}, because desktop/${from} is not there. This makes it, in the folder desktop: ${make}`);
    else throw new Error(`desktop/${from} is missing. This makes it, in the folder desktop: ${make}`);
  }

  await forgetAtomic(join(resources, `host/node_modules/rocksdb-native/prebuilds/linux-${machine.node}/rocksdb-native.node`));

  const nodeName = `node-v${NODE.version}-linux-${machine.node}`;
  const archive = await fetched(`https://nodejs.org/dist/v${NODE.version}/${nodeName}.tar.xz`, NODE[machine.node]);
  await run("tar", ["-xJf", archive, "-C", work, "--no-same-owner", `${nodeName}/bin/node`, `${nodeName}/LICENSE`]);
  await rename(join(work, nodeName, "bin/node"), join(resources, "node"));

  const read = async (path) => ({ text: await readFile(path, "utf8") });
  const onnx = await Promise.all(Object.entries(ONNX.files).map(async ([name, sha256]) => read(await fetched(`https://raw.githubusercontent.com/microsoft/onnxruntime/v${ONNX.version}/${name}`, sha256))));
  const more = [
    { name: "onnxruntime-node", version: ONNX.version, texts: onnx },
    { name: "onnxruntime-common", version: ONNX.version, texts: onnx.slice(0, 1) },
    { name: "Node", version: NODE.version, licence: "MIT, and others for what is built into it", source: "https://github.com/nodejs/node", texts: [await read(join(work, nodeName, "LICENSE"))] },
    { name: "The first part of the AppImage", version: RUNTIME.version, licence: "MIT, and others for what is built into it, LGPL-2.1 for libfuse", source: "https://github.com/AppImage/type2-runtime", texts: [await read(join(packaging, "licences/appimage-runtime.txt"))] },
  ];
  const offline = join(resources, "offline");
  if (existsSync(offline)) {
    const folder = join(offline, "licenses");
    const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
    more.push({ name: "LiteRT-LM", version: JSON.parse(readFileSync(join(offline, "runtime.json"), "utf8")).version, licence: "Apache-2.0, and others for what is built into it", source: "https://github.com/google-ai-edge/LiteRT-LM", texts: await Promise.all(files.map(read)) });
  }
  await writeFile(join(app, "third-party-licences.txt"), licences({ parts: resources, triple: machine.triple, more }));
  await copyFile(join(desktop, "../LICENSE"), join(app, "LICENSE"));

  for (const folder of ["bin", "share/applications", "share/metainfo"]) await mkdir(join(root, "usr", folder), { recursive: true });
  await symlink(`/${PLACE}/keating`, join(root, "usr/bin/keating-rust"));
  await copyFile(join(packaging, `${ID}.desktop`), join(share, "applications", `${ID}.desktop`));
  await fill(`${ID}.metainfo.xml`, join(share, "metainfo", `${ID}.metainfo.xml`), { VERSION: version, DATE: new Date(epoch * 1000).toISOString().slice(0, 10) });
  const magick = spawnSync("magick", ["-version"]).status === 0 ? "magick" : "convert";
  await Promise.all([48, 64, 128, 256].map(async (size) => {
    const folder = join(share, `icons/hicolor/${size}x${size}/apps`);
    await mkdir(folder, { recursive: true });
    // The picture is 470 pixels wide and not as high. An icon is square.
    await run(magick, [join(desktop, "../web/public/brand/logo-badge.png"), "-background", "none", "-gravity", "center", "-extent", "470x470", "-resize", `${size}x${size}`, "-strip", "-define", "png:exclude-chunks=date,time", join(folder, `${ID}.png`)]);
  }));
  return without;
}

/** Gives every file the same rights and time wherever it was made, and finds out what the programs need of the system. */
async function settle({ root, machine, epoch }) {
  const [own, needed, glibc, cxx] = [new Set(), new Set(), [], []];
  let size = 0;
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) { await lutimes(path, epoch, epoch); continue; }
    const processor = entry.isFile() ? await processorOf(path) : undefined;
    await chmod(path, entry.isDirectory() || processor ? 0o755 : 0o644);
    if (entry.isFile()) size += Math.ceil((await stat(path)).size / 1024);
    if (!processor) continue;
    if (PROCESSORS[processor] !== machine) throw new Error(`${relative(root, path)} is for another processor than the program. Make its part again for this one.`);
    own.add(entry.name);
    const facts = await run("readelf", ["-dVW", path]);
    for (const [, name] of facts.matchAll(/\(NEEDED\).*\[(.+)\]/g)) needed.add(name);
    for (const [, library, number] of facts.matchAll(/Name: (GLIBC|GLIBCXX)_([\d.]+)\s+Flags: none/g)) (library === "GLIBC" ? glibc : cxx).push(number);
  }
  // Last, because every new file changes the time of its folder.
  for (const entry of entries) if (!entry.isSymbolicLink()) await lutimes(join(entry.parentPath, entry.name), epoch, epoch);

  const newest = (numbers) => numbers.sort((one, other) => one.localeCompare(other, "en", { numeric: true })).at(-1);
  const libraries = [...needed].filter((name) => !own.has(name) && !GLIBC.test(name) && name !== "libstdc++.so.6");
  const unknown = libraries.filter((name) => !DEBIAN[name]);
  const compiler = COMPILERS[newest(cxx)];
  if (unknown.length || !compiler) throw new Error(`package-rust.mjs does not know which package of Debian has ${unknown.join(", ") || `version ${newest(cxx)} of the C++ library`}.`);
  const depends = new Set([`libc6 (>= ${newest(glibc)})`, `libstdc++6 (>= ${compiler})`, ...libraries.map((name) => DEBIAN[name]), ...DEBIAN_LATER]);
  return { size, glibc: newest(glibc), depends: [...depends].sort(), own: [...own].filter((name) => name.includes(".so")) };
}

async function pack({ root, work, output, machine, epoch, facts, isTrial }) {
  const environment = { SOURCE_DATE_EPOCH: String(epoch) };
  const target = (arch, ending) => join(output, `Keating-Rust-${version}-linux-${arch}.${ending}`);
  const linked = (from, to) => run("cp", ["-al", from, to]); // the same files under a second name, not a copy
  const level = isTrial ? 1 : 19;

  const rpm = async () => {
    const spec = join(work, "keating.spec");
    await fill("keating.spec", spec, { VERSION: version, ROOT: root, LEVEL: level, OWN: facts.own.join("|") });
    await run("rpmbuild", ["-bb", `--target=${machine.rpm}`, "--define", `_topdir ${work}/rpm`, "--define", `_rpmdir ${work}`, "--define", "_rpmfilename packed.rpm", spec], environment);
    await rename(join(work, "packed.rpm"), target(machine.rpm, "rpm"));
    return target(machine.rpm, "rpm");
  };
  const deb = async (folder) => {
    const documents = join(folder, "usr/share/doc/keating-desktop-rust");
    await mkdir(join(folder, "DEBIAN"));
    await mkdir(documents, { recursive: true });
    await copyFile(join(packaging, "copyright"), join(documents, "copyright"));
    await fill("control", join(folder, "DEBIAN/control"), { VERSION: version, ARCH: machine.deb, SIZE: facts.size, DEPENDS: facts.depends.join(", ") });
    await run("dpkg-deb", ["--root-owner-group", "-Zxz", `-z${isTrial ? 0 : 6}`, "--build", folder, target(machine.deb, "deb")], environment);
    return target(machine.deb, "deb");
  };
  const image = async (folder) => {
    const filled = join(work, "image.squashfs");
    const runtime = await fetched(`https://github.com/AppImage/type2-runtime/releases/download/${RUNTIME.version}/runtime-${machine.rpm}`, RUNTIME[machine.rpm]);
    const icon = `usr/share/icons/hicolor/256x256/apps/${ID}.png`;
    for (const [name, to] of [["AppRun", "keating"], [`${ID}.desktop`, `usr/share/applications/${ID}.desktop`], [`${ID}.png`, icon], [".DirIcon", icon]]) await symlink(to, join(folder, name));
    await run("mksquashfs", [folder, filled, "-root-owned", "-noappend", "-no-progress", "-quiet", "-no-xattrs", "-b", "1M", "-comp", "zstd", "-Xcompression-level", String(level)], environment);
    await writeFile(target(machine.image, "AppImage"), Buffer.concat([await readFile(runtime), await readFile(filled)]), { mode: 0o755 });
    return target(machine.image, "AppImage");
  };
  // Adding a hard link changes ctime. Finish all links before dpkg-deb starts reading, since tar 1.34 checks it.
  const [debRoot, imageRoot] = [join(work, "deb"), join(work, "image")];
  await linked(root, debRoot);
  await linked(join(root, PLACE), imageRoot);
  await mkdir(join(imageRoot, "usr"));
  await linked(join(root, "usr/share"), join(imageRoot, "usr/share"));
  return Promise.all([image(imageRoot), deb(debRoot), rpm()]);
}

async function main() {
  const words = process.argv.slice(2);
  const isTrial = words.includes("--trial");
  const [given, folder = join(desktop, "release/rust")] = words.filter((word) => word !== "--trial");
  if (!given) throw new Error("Say which program to pack: bun scripts/package-rust.mjs <program> [output folder] [--trial]");
  const [program, output] = [resolve(given), resolve(folder)];
  const machine = PROCESSORS[await processorOf(program)];
  if (!machine) throw new Error(`${program} is not a program for Linux on x86_64 or arm64.`);
  if (!isTrial) await checkRelease(program);
  const epoch = Number(process.env.SOURCE_DATE_EPOCH ?? await run("git", ["-C", desktop, "log", "-1", "--format=%ct"]));

  const work = join(output, "work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const place = { root: join(work, "root"), work, output, machine, epoch };
  const without = await gather({ program, ...place });
  const facts = await settle(place);
  const files = await pack({ ...place, facts, isTrial });
  await rm(work, { recursive: true });

  for (const file of files) {
    const content = await readFile(file);
    console.log(`${file}\n  ${(content.length / 1e6).toFixed(1)} MB, sha256 ${createHash("sha256").update(content).digest("hex")}`);
  }
  console.log(`Installed: ${(facts.size / 1000 * 1.024).toFixed(0)} MB. Needs glibc ${facts.glibc} or newer.`);
  console.log(`Debian and Ubuntu bring: ${facts.depends.join(", ")}`);
  for (const part of without) console.log(`WITHOUT ${part}`);
  if (isTrial) console.log("A TRIAL: nobody may be given these files.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
