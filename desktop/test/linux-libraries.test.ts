import { expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error JavaScript build script has no declaration file.
import { stageLinuxLibraries } from "../scripts/stage-linux-libraries.mjs";

/** The beginning of a library for one processor, which is all that is looked at. */
function library(processor: number): Uint8Array {
	const bytes = Buffer.alloc(64);
	bytes.write("\x7fELF", 0, "latin1");
	bytes.writeUInt16LE(processor, 18);
	return bytes;
}

test("the AppImage brings the library that many desktops lack, for the right processor and with its licence", async () => {
	const root = await mkdtemp(join(tmpdir(), "keating-libraries-"));
	try {
		const system = join(root, "usr");
		const destination = join(root, "staged");
		const put = async (path: string, contents: string | Uint8Array) => { await mkdir(dirname(join(system, path)), { recursive: true }); await writeFile(join(system, path), contents); };
		await put("lib/x86_64-linux-gnu/libatomic.so.1", library(62));
		// The folder of the other processor's name holds a library that is not for it.
		await put("lib/aarch64-linux-gnu/libatomic.so.1", library(62));
		await put("share/doc/libatomic1/copyright", "GPL-3 with the GCC runtime exception");
		await stageLinuxLibraries({ platform: "linux", arch: "x64", destination, system });
		expect(new Uint8Array(await readFile(join(destination, "lib/libatomic.so.1")))).toEqual(new Uint8Array(library(62)));
		expect(await readFile(join(destination, "share/doc/libatomic1/copyright"), "utf8")).toContain("runtime exception");
		await expect(stageLinuxLibraries({ platform: "linux", arch: "arm64", destination, system })).rejects.toThrow("needs libatomic.so.1 for arm64");
		await put("lib64/libatomic.so.1", library(183));
		await stageLinuxLibraries({ platform: "linux", arch: "arm64", destination, system });
		expect((await readFile(join(destination, "lib/libatomic.so.1"))).readUInt16LE(18)).toBe(183);
		// What was staged for Linux stays out of the apps for other systems.
		await stageLinuxLibraries({ platform: "darwin", arch: "arm64", destination, system });
		await expect(access(destination)).rejects.toThrow();
		expect(await readdir(root)).toEqual(["usr"]);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("every Linux package has that library or asks for it", async () => {
	const { build } = JSON.parse(await readFile(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
	expect(build.linux.extraFiles).toEqual([{ from: "dist/linux-libraries", to: "usr", filter: ["**/*"] }]);
	expect(build.deb.depends).toContain("libatomic1");
	expect(build.rpm.depends).toContain("libatomic");
});
