/**
 * Writes down whose work is inside the desktop app in Rust: every crate, every package for Node, the typefaces and the
 * icons, each with its licence. It stops at a licence that is not on the list below, so that none comes in unnoticed.
 *
 * `package-rust.mjs` puts the text into the packages. To read it, or to check only the crates:
 *   bun scripts/licences-rust.mjs [folder with the parts of the app]
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const rust = join(repository, "desktop/rust");

/** All of them let Keating be given away in one piece under its own licence, when they are named and their text is there. */
const ALLOWED = new Set(["0BSD", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "BSL-1.0", "CC0-1.0", "ISC", "MIT", "MIT-0", "MPL-2.0", "Unicode-3.0", "Unlicense", "Zlib"]);

/** Crates that hold files under the GPL or LGPL although they do not say so, and why that is in order. */
const LOOKED_AT = {
  "wayland-protocols-plasma": "The description of KDE's protocol for blurred windows (blur.xml) is under LGPL-2.1-or-later. Keating is built with it, and whoever changes that file can build Keating again from its public source.",
};

/** Whether a licence expression can be met with what is on the list. Before SPDX, crates wrote "MIT/Apache-2.0" for "or". */
export function isAllowed(expression) {
  const words = expression.replaceAll("/", " OR ").replace(/ WITH /g, "~").match(/[()]|[^\s()]+/g) ?? [];
  const some = () => {
    let found = every();
    while (words[0] === "OR") { words.shift(); found = every() || found; }
    return found;
  };
  const every = () => {
    let found = one();
    while (words[0] === "AND") { words.shift(); found = one() && found; }
    return found;
  };
  const one = () => {
    const word = words.shift();
    if (word !== "(") return ALLOWED.has(word?.replace("~", " WITH "));
    const found = some();
    return words.shift() === ")" && found;
  };
  return some() && words.length === 0;
}

/** Every crate that the program is made with, but not those that only build or test it. */
function crates(triple) {
  const told = spawnSync("cargo", ["metadata", "--locked", "--format-version=1", `--filter-platform=${triple}`, `--manifest-path=${rust}/Cargo.toml`], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (told.status !== 0) throw new Error(`cargo metadata failed: ${told.error?.message ?? told.stderr}`);
  const { packages, resolve: { nodes } } = JSON.parse(told.stdout);
  const links = new Map(nodes.map(({ id, deps }) => [id, deps.filter(({ dep_kinds }) => dep_kinds.some(({ kind }) => kind === null)).map(({ pkg }) => pkg)]));
  const inside = new Set([packages.find(({ name }) => name === "keating-app").id]);
  for (const id of inside) for (const link of links.get(id)) inside.add(link); // the set grows while it is walked
  return packages.filter(({ id, source }) => source && inside.has(id)).map(({ name, version, license, authors, manifest_path }) => (
    { name, version, licence: license, authors: authors.join(", "), source: `https://crates.io/crates/${name}/${version}`, folder: dirname(manifest_path) }));
}

function nodePackage(folder) {
  const { name, version, license, author } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  return { name, version, licence: license?.type ?? license, authors: author?.name ?? author, source: `https://www.npmjs.com/package/${name}/v/${version}`, folder };
}

/** The packages in a folder: those that are installed in it, and those that the bundler has put into its programs. */
function packages(folder) {
  const own = /(^|\/)node_modules\/(@[^/]+\/)?[^/]+\/package\.json$/;
  const installed = readdirSync(folder, { recursive: true }).filter((path) => own.test(path)).map((path) => dirname(join(folder, path)));
  const bundled = new Set();
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".js"))) {
    // The bundler writes the path of every file above what it took from it.
    const paths = readFileSync(join(folder, file), "utf8").match(/^\/\/ \S+\.[cm]?[jt]sx?$/gm);
    if (!paths) throw new Error(`${join(folder, file)} does not say which files it was made from. Bundle it without making it smaller.`);
    for (const path of paths) {
      const [, place = "", name] = /((?:web|desktop)\/)?(node_modules\/(?:.*\/node_modules\/)?(?:@[^/]+\/)?[^/]+)\//.exec(path) ?? [];
      if (name) bundled.add(join(repository, place, name));
    }
  }
  const all = [...installed.map((path) => nodePackage(path)), ...[...bundled].map((path) => ({ ...nodePackage(path), isCodeOnly: true }))];
  return all.filter(({ name }) => !name.startsWith("@keating/"));
}

/** What a folder says about its licence, also deeper inside, where the work of others often lies. A bundle has only the code of a package, not what else lies there. */
function texts({ folder, isCodeOnly }) {
  const found = [];
  const walk = (inside, isLicences) => {
    for (const entry of readdirSync(join(folder, inside), { withFileTypes: true })) {
      const path = join(inside, entry.name);
      if (entry.isDirectory()) {
        if (!isCodeOnly && !/^\.|^node_modules$|tests?$|example|bench|fuzz|tools/i.test(entry.name)) walk(path, /^licen[cs]es$/i.test(entry.name));
      } else if ((isLicences || /licen[cs]e|^copying|^copyright|notice|^ofl/i.test(entry.name)) && !/\.(rs|[ch]|m?[jt]s|json|svg|html|py|sh|xml)$/.test(entry.name)) found.push(path);
    }
  };
  walk("", false);
  // Some crates were packed with a link in the place of the text.
  return found.sort().map((path) => ({ path, text: readFileSync(join(folder, path), "utf8") })).filter(({ text }) => !/^\.\.\/\S+\s*$/.test(text));
}

/** The licence of a package that brings no text. */
function usualText({ name, licence, authors, source }) {
  // This crate is published from a subfolder, without the repository's LICENSE.
  // https://github.com/dropbox/rust-alloc-no-stdlib/blob/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE
  if (source === "https://crates.io/crates/alloc-stdlib/0.2.4" && licence === "BSD-3-Clause") {
    return readFileSync(join(rust, "packaging/licences/alloc-stdlib-0.2.4.txt"), "utf8");
  }
  const known = ["Apache-2.0", "MIT", "ISC"].find((id) => licence.includes(id));
  if (!known) throw new Error(`${name} brings no text of its licence (${licence}). Put it into rust/packaging/licences.`);
  return readFileSync(join(rust, "packaging/licences", `${known}.txt`), "utf8").replace("@AUTHORS@", authors || `The authors of ${name}`);
}

/** The typefaces and icons in the program. Each licence lies beside its files and begins with the same name. */
function pictures() {
  const fonts = join(rust, "crates/kit/assets/fonts");
  const files = readdirSync(fonts);
  const licences = files.filter((name) => /-(OFL|LICENSE)\.(txt|md)$/.test(name));
  for (const font of files.filter((name) => name.endsWith(".ttf") && !name.startsWith("Keating"))) {
    if (!licences.some((name) => font.startsWith(name.split("-")[0]))) throw new Error(`The typeface ${font} has no licence beside it.`);
  }
  const icons = join(rust, "crates/activities/src/interactive/state_machine/lucide-LICENSE.txt");
  const others = { lucide: "ISC, and MIT for the icons that come from Feather", TwemojiMozilla: "Apache-2.0 for the font, CC-BY-4.0 for the pictures by Twitter and others" };
  return [...licences.map((name) => join(fonts, name)), icons].map((file) => {
    const [name] = basename(file).split("-");
    return { name, licence: others[name] ?? "SIL Open Font License 1.1", texts: [{ text: readFileSync(file, "utf8") }] };
  });
}

/** The public repositories that Keating has read. What it found in them comes with the app, with short quotations. */
function repositories(folder) {
  return JSON.parse(readFileSync(join(folder, "index.json"), "utf8")).repositories.map(({ kind = "github", id, owner, name, license, sha }) => {
    const source = { github: `https://github.com/${owner}/${name}`, tangled: `https://tangled.org/${owner}/${name}`, radicle: id }[kind];
    if (!source) throw new Error(`The address of the repository ${name} is not known.`);
    return { name: owner ? `${owner}/${name}` : name, version: sha.slice(0, 12), licence: license, source, texts: [] };
  });
}

/**
 * The whole text. `parts` is the folder with the parts of the app, `triple` the system it is for, and `more` has the
 * licences that lie neither in the source nor in a package: `{ name, version, licence, source, texts }`.
 */
export function licences({ parts, triple, more = [] }) {
  const lookedUp = new Map(more.map((item) => [item.name, item]));
  const ofPackage = (item) => {
    if (!item.licence || !isAllowed(item.licence)) throw new Error(`${item.name} ${item.version} is under "${item.licence}", which is not on the list in licences-rust.mjs. Nothing may be packed with it.`);
    const other = lookedUp.get(item.name);
    if (other && other.version !== item.version) throw new Error(`The licence of ${item.name} was looked up for ${other.version}, but ${item.version} is installed.`);
    // Where the GPL is one of two licences, the other one is taken.
    const own = texts(item).filter(({ path }) => !(item.licence.includes("GPL") && /GPL/.test(path)));
    if (!LOOKED_AT[item.name] && own.some(({ text }) => /^\s*GNU (AFFERO |LESSER |LIBRARY )?GENERAL PUBLIC LICENSE/m.test(text))) throw new Error(`${item.name} ${item.version} holds files under the GPL. Look at them before anything is packed.`);
    lookedUp.delete(item.name);
    return { ...item, note: LOOKED_AT[item.name], texts: [...own, ...other?.texts ?? []].length ? [...own, ...other?.texts ?? []] : [{ text: usualText(item) }] };
  };
  const has = (part) => parts && existsSync(join(parts, part));
  const byName = (one, other) => one.name.localeCompare(other.name, "en") || String(one.version).localeCompare(String(other.version), "en");
  const chapters = [
    ["The program is made with these crates", crates(triple).map(ofPackage)],
    ["Its typefaces, and icons by others", pictures()],
    ["The parts that run in Node are made with these packages", ["host", "reader"].filter(has).flatMap((part) => packages(join(parts, part))).map(ofPackage)],
    ["Programs that come with it", [...lookedUp.values()]],
    ["What Keating found in these public repositories comes with the app, with short quotations of their code", has("codebases") ? repositories(join(parts, "codebases")) : []],
  ];

  const numbers = new Map();
  const numbered = [];
  const number = ({ text }) => {
    const key = text.replace(/\s+/g, " ").trim();
    if (!numbers.has(key)) numbers.set(key, numbered.push(text.replaceAll("\r\n", "\n").trim()));
    return numbers.get(key);
  };
  const line = ({ name, version, licence, source, note, texts: all }) => {
    const [address, list, more] = [source && `, ${source}`, all.length > 0 && ` [${[...new Set(all.map(number))].join(", ")}]`, note && `\n    ${note}`];
    return `  ${[name, version].filter(Boolean).join(" ")}: ${licence}${address || ""}${list || ""}${more || ""}`;
  };
  const list = chapters.filter(([, items]) => items.length).map(([title, items]) => {
    const lines = items.toSorted(byName).map(line);
    return `${title}:\n\n${[...new Set(lines)].join("\n")}`;
  });
  return [
    `Whose work is in Keating\n\nKeating itself is under the Mozilla Public License 2.0, which lies beside this file as LICENSE. Its source is at\nhttps://github.com/Diogenesoftoronto/keating.\n\nIt is made with the work of many others. After each name stand its licence, where its source is, and in brackets the\nnumbers of the texts that belong to it. The texts follow after the lists.`,
    ...list,
    ...numbered.map((text, index) => `${"=".repeat(100)}\n[${index + 1}]\n\n${text}`),
  ].join("\n\n") + "\n";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parts = process.argv[2] && resolve(process.argv[2]);
  process.stdout.write(licences({ parts, triple: process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu" }));
}
