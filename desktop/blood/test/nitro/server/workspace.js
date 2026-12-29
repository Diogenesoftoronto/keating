// The learner's files and programs, asked for the way Keating's tools ask.
import { check, report, tell } from "/checks.js";

const native = (operation, payload) => keatingDesktop.executeNative(operation, payload);
const run = async (...args) => (await native("shell.exec", { command: args[0], args: args.slice(1) })).stdout;

await check("folder", async () => (await keatingDesktop.getNativeRuntime()).projectRoot);
await check("kept", () => native("fs.read", { path: "notes/tides.txt" }));
await check("write", () => native("fs.write", { path: "notes/tides.txt", content: "The moon \u{1F319}\n" }));
await check("list", async () => (await native("fs.list", { path: "notes" })).map?.(({ name }) => name) ?? await native("fs.list", { path: "notes" }));
await check("run", () => run("cat", "notes/tides.txt"));
await check("environment", () => run("env"));
await check("outside", () => native("fs.read", { path: "../keating-user-secret.bin" }));
await check("embedder", () => native("needle.status", {}));
await check("no embedder", () => native("needle.embed", { texts: ["tides"] }));
await check("bad embedder request", () => native("needle.embed", {}));

const { processId } = await native("process.start", { command: "sleep 601 & sleep 602", shell: true });
await check("running", async () => (await native("process.list")).map(({ command, running }) => ({ command, running })));
await check("stopped", async () => {
	const { running, signal } = await native("process.stop", { processId });
	return { running, signal };
});
await native("process.start", { command: "sleep 603 & sleep 604", shell: true });
document.body.append(Object.assign(document.createElement("pre"), { textContent: JSON.stringify(report, null, 2) }));
await tell("workspace");
