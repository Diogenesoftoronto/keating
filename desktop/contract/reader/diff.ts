/** One workspace diff for Rust or Blood. The app limits the whole process
 * tree's lifetime and output just as it does for the learner's programs. */
import { spawnSync } from "node:child_process";
import { workspaceDiff } from "../../src/git-diff.js";

try {
	const result = await workspaceDiff(process.cwd(), process.argv[2] ?? ".", async ({ command, args, env, timeoutMs }) => {
		const metadata = args[0] === "config";
		const child = spawnSync(command, args, {
			env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
			stdio: ["ignore", metadata ? "pipe" : "inherit", metadata ? "ignore" : "inherit"],
			encoding: "utf8",
			maxBuffer: 8192,
			timeout: timeoutMs,
			windowsHide: true,
		});
		if (child.error) throw new Error("Git could not read the workspace.");
		return { exitCode: child.status, stdout: child.stdout ?? "" };
	});
	process.exitCode = result.exitCode ?? 1;
} catch (error) {
	console.error(error instanceof Error ? error.message : "Git could not read the workspace.");
	process.exitCode = 1;
}
