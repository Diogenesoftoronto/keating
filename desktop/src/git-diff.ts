import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

interface DiffCommand {
	command: "git";
	args: string[];
	env: Record<string, string>;
	timeoutMs: number;
}

type Runner = (command: DiffCommand) => Promise<{ exitCode: number | null; stdout: string; truncated?: boolean }>;

function entry(path: string) {
	return lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	});
}

// Ask Git to parse one field as data without following includes.
// SHA-256 indexes use a different record size. Never copy any configuration text.
async function objectFormat(config: string, env: Record<string, string>, run: Runner) {
	if (!(await entry(config))?.isFile()) return;
	const { stdout, exitCode, truncated } = await run({
		command: "git",
		args: ["config", "--no-includes", "--file", config, "--default", "sha1", "--get", "extensions.objectformat"],
		env,
		timeoutMs: 5_000,
	});
	if (exitCode !== 0 || truncated) throw new Error("Git could not read the workspace's object format.");
	if (stdout.trim() === "sha256") {
		await writeFile(join(env.GIT_DIR, "config"), "[core]\nrepositoryFormatVersion = 1\n[extensions]\nobjectFormat = sha256\n");
	} else if (stdout.trim() !== "sha1") throw new Error("Unknown Git object format.");
}

/**
 * An unstaged diff needs only the workspace's index, objects and files. Give
 * the diff a private directory so it never loads the project's config or hooks.
 * Even an ordinary diff can otherwise run a clean filter or file monitor.
 */
export async function workspaceDiff(root: string, name: string, run: Runner) {
	const path = relative(root, resolve(root, name));
	if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path))
		throw new Error("Path must stay inside the desktop workspace.");

	const git = join(root, ".git");
	const objects = join(git, "objects");
	const index = join(git, "index");
	if (!(await entry(git))?.isDirectory() || !(await entry(objects))?.isDirectory())
		throw new Error("The workspace needs a Git repository of its own.");
	const file = await entry(index);
	if (
		(file && !file.isFile()) ||
		(await entry(join(objects, "info")))?.isSymbolicLink() ||
		(await entry(join(objects, "pack")))?.isSymbolicLink() ||
		await entry(join(objects, "info", "alternates"))
	)
		throw new Error("The workspace needs its own Git index and objects.");

	const isolated = await mkdtemp(join(tmpdir(), "keating-diff-"));
	try {
		await mkdir(join(isolated, "refs"));
		await writeFile(join(isolated, "HEAD"), "ref: refs/heads/main\n");
		const env = {
			GIT_DIR: isolated,
			GIT_WORK_TREE: root,
			GIT_INDEX_FILE: index,
			GIT_OBJECT_DIRECTORY: objects,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: join(isolated, "global"),
			GIT_ATTR_NOSYSTEM: "1",
			GIT_NO_LAZY_FETCH: "1",
			GIT_ALLOW_PROTOCOL: "",
			GIT_OPTIONAL_LOCKS: "0",
			GIT_TERMINAL_PROMPT: "0",
		};
		await objectFormat(join(git, "config"), env, run);
		return await run({
			command: "git",
			args: [
				"--no-pager", "--literal-pathspecs", "-c", "diff.autoRefreshIndex=false",
				"diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", "--", path || ".",
			],
			env,
			timeoutMs: 30_000,
		});
	} finally {
		await rm(isolated, { recursive: true, force: true });
	}
}
