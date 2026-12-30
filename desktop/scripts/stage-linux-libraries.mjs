import { access, copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** What the parts of the app in machine code ask the system for, and many Linux desktops come without. */
const LIBRARIES = { "libatomic.so.1": ["share/doc/libatomic1/copyright", "share/licenses/libatomic/COPYING.RUNTIME", "share/licenses/libgcc/COPYING.RUNTIME"] };
const FOLDERS = { x64: ["lib/x86_64-linux-gnu", "lib64", "lib"], arm64: ["lib/aarch64-linux-gnu", "lib64", "lib"] };
/** The processor that a library is made for, by the number in its header. */
const PROCESSORS = { x64: 62, arm64: 183 };

const isThere = path => access(path).then(() => true, () => false);
async function isFor(path, arch) {
  const header = await readFile(path).then(bytes => bytes.subarray(0, 20), () => null);
  return header?.length === 20 && header.readUInt32BE(0) === 0x7f454c46 && header.readUInt16LE(18) === PROCESSORS[arch];
}

/**
 * Takes those libraries from the computer that builds the app. An AppImage looks in its own `usr/lib` before
 * the system's folders. The deb and the rpm name the packages they need instead.
 */
export async function stageLinuxLibraries({ platform, arch, destination = join(desktopRoot, "dist", "linux-libraries"), system = "/usr" } = {}) {
  // This is the generated staging directory, never the installed package or user data.
  await rm(destination, { recursive: true, force: true });
  if (platform !== "linux") return;
  if (!FOLDERS[arch]) throw new Error(`No Linux libraries are known for ${arch}.`);
  await mkdir(join(destination, "lib"), { recursive: true });
  for (const [name, licences] of Object.entries(LIBRARIES)) {
    let found;
    for (const folder of FOLDERS[arch]) { const path = join(system, folder, name); if (await isFor(path, arch)) { found = path; break; } }
    if (!found) throw new Error(`The AppImage needs ${name} for ${arch}, and this computer has none. Install libatomic1 (Debian, Ubuntu) or libatomic (Fedora).`);
    await copyFile(found, join(destination, "lib", name));
    for (const licence of licences) {
      if (!await isThere(join(system, licence))) continue;
      await mkdir(dirname(join(destination, licence)), { recursive: true });
      await copyFile(join(system, licence), join(destination, licence));
      break;
    }
  }
}
