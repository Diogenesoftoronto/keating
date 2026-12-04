import type { Nodepod } from "@scelar/nodepod";
import type { EditResult, SourceEdit as SharedSourceEdit } from "../../../shared/source-edit";
import type * as TypeScript from "typescript";
import { persistSnapshot, loadSnapshots, type SnapshotRecord } from "./nodepod-snapshot-db";
import { captureNodePodProcess } from "./nodepod-process-capture";

let nodePodInstance: Nodepod | null = null;
let nodePodBootPromise: Promise<Nodepod | null> | null = null;
let bootGeneration = 0;
let nodePodTeardownPromise: Promise<void> | null = null;
let closeBootRepository: (() => void) | null = null;

async function loadNodePodBootDependencies() {
	const [{ Nodepod }, { NODEPOD_BOOT_FILES }, { openSandboxRepo, closeSandboxRepo }] = await Promise.all([
		import("@scelar/nodepod"),
		import("./nodepod-boot-files"),
		import("./sandbox-git"),
	]);
	return { Nodepod, NODEPOD_BOOT_FILES, openSandboxRepo, closeSandboxRepo };
}

type NodePodBootDependencies = Pick<Awaited<ReturnType<typeof loadNodePodBootDependencies>>, "NODEPOD_BOOT_FILES" | "openSandboxRepo" | "closeSandboxRepo"> & {
	Nodepod: Pick<typeof import("@scelar/nodepod").Nodepod, "boot">;
};

// Baseline content for diff computation
const baselineContent = new Map<string, string>();
let bootFileCount = 0;
let needsOnlineSetup = false;

export function nodePodBootFailureMessage(fallback: string): string {
	return needsOnlineSetup ? "Go online once to set up the sandbox, then try again." : fallback;
}

export function isInstalledSandboxWorker(
	controller: Pick<ServiceWorker, "state" | "scriptURL"> | null | undefined,
	origin: string,
): boolean {
	return controller?.state === "activated" && controller.scriptURL === new URL("/sw.js", origin).href;
}

export const NODEPOD_LOCAL_ENDPOINT = "nodepod://local";

export function isNodePodActive(): boolean {
	return nodePodInstance !== null;
}

export async function getNodePod(): Promise<Nodepod | null> {
	if (nodePodInstance) return nodePodInstance;
	if (nodePodBootPromise) return nodePodBootPromise;
	return null;
}

export async function bootNodePod(loadDependencies: () => Promise<NodePodBootDependencies> = loadNodePodBootDependencies): Promise<Nodepod | null> {
	if (nodePodTeardownPromise) await nodePodTeardownPromise;
	if (nodePodInstance) return nodePodInstance;
	if (nodePodBootPromise) return nodePodBootPromise;

	const generation = bootGeneration;
	needsOnlineSetup = false;
	const attempt = (async () => {
		let pod: Nodepod | null = null;
		let closeRepository: (() => void) | null = null;
		let stage = "loading modules";
		const baseline = new Map<string, string>();
		const checkActive = () => {
			if (generation !== bootGeneration) throw new DOMException("NodePod boot was stopped", "AbortError");
		};
		try {
			const { Nodepod, NODEPOD_BOOT_FILES, openSandboxRepo, closeSandboxRepo } = await loadDependencies();
			checkActive();
			stage = "starting sandbox";
			const installed = import.meta.env?.PROD && typeof location !== "undefined"
				&& isInstalledSandboxWorker(navigator.serviceWorker?.controller, location.origin);
			pod = await Nodepod.boot({
				files: {},
				workdir: "/workspace",
				swUrl: import.meta.env?.PROD ? "/sw.js" : "/__sw__.js",
				// Its script identity is already known. The SDK still registers the
				// worker, waits for readiness and establishes its authenticated channel.
				...(installed ? { skipSWPreflight: true } : {}),
			});
			checkActive();
			stage = "populating workspace";

			// Populate VFS with bundled source files
			for (const [relPath, content] of Object.entries(NODEPOD_BOOT_FILES)) {
				const vPath = `/workspace/${relPath}`;
				await writeFileToVfs(pod, vPath, content);
				baseline.set(vPath, content);
				checkActive();
			}

			// Create package.json and tsconfig for the workspace
			await writeFileToVfs(
				pod,
				"/workspace/package.json",
				JSON.stringify({
					name: "keating-nodepod-workspace",
					type: "commonjs",
					dependencies: {},
					devDependencies: {},
				},
				null,
				2)
			);

			await writeFileToVfs(
				pod,
				"/workspace/tsconfig.json",
				JSON.stringify(
					{
						compilerOptions: {
							module: "NodeNext",
							moduleResolution: "NodeNext",
							target: "ES2022",
							strict: true,
							outDir: "dist",
							rootDir: ".",
						},
						include: ["src/**/*"],
					},
					null,
					2
				)
			);

			// Seed a small test runner file
			await writeFileToVfs(
				pod,
				"/workspace/run-test.js",
				`// Minimal test harness for NodePod experimentation
const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
  }
}
function assertEq(a, b) {
  if (a !== b) throw new Error(\`Expected \${b}, got \${a}\`);
}
// Agent writes tests here and then runs this file
globalThis.test = test;
globalThis.assertEq = assertEq;
`
			);

			// Open the git-backed sandbox repository for version tracking
			stage = "opening sandbox history";
			closeRepository = closeSandboxRepo;
			await openSandboxRepo();
			checkActive();

			baselineContent.clear();
			for (const [path, content] of baseline) baselineContent.set(path, content);
			bootFileCount = baseline.size;
			closeBootRepository = closeRepository;
			nodePodInstance = pod;
			console.log("[nodepod] Booted successfully with", bootFileCount, "source files, instanceId:", pod.instanceId);
			return pod;
		} catch (err) {
			if (generation === bootGeneration && typeof navigator !== "undefined" && navigator.onLine === false) {
				needsOnlineSetup = stage === "loading modules"
					|| (stage === "starting sandbox" && err instanceof Error && err.name === "NodepodSWSetupError");
			}
			// Keep the original error object: Firefox's terse TypeErrors are only
			// actionable with their stack and the initialization stage attached.
			console.warn(`[nodepod] Boot failed during ${stage}:`, err);
			try { closeRepository?.(); } catch (cleanupError) {
				console.warn("[nodepod] Repository cleanup failed:", cleanupError);
			}
			try { pod?.teardown(); } catch (cleanupError) {
				console.warn("[nodepod] Sandbox cleanup failed:", cleanupError);
			}
			return null;
		}
	})();
	nodePodBootPromise = attempt;
	try {
		return await attempt;
	} finally {
		// A failed attempt must not poison every subsequent boot until reload.
		if (nodePodBootPromise === attempt) nodePodBootPromise = null;
	}
}

export async function teardownNodePod(): Promise<void> {
	if (nodePodTeardownPromise) return nodePodTeardownPromise;
	const stopping = (async () => {
		bootGeneration++;
		await nodePodBootPromise;
		const pod = nodePodInstance;
		nodePodInstance = null;
		nodePodBootPromise = null;
		baselineContent.clear();
		bootFileCount = 0;
		const terminal = activeTerminal;
		activeTerminal = null;
		const closeRepository = closeBootRepository;
		closeBootRepository = null;
		try {
			terminal?.detach();
		} finally {
			try { closeRepository?.(); } finally { pod?.teardown(); }
		}
	})();
	nodePodTeardownPromise = stopping;
	try { await stopping; } finally {
		if (nodePodTeardownPromise === stopping) nodePodTeardownPromise = null;
	}
}

/* ─── VFS helpers ───────────────────────────────────────── */

async function writeFileToVfs(pod: Nodepod, path: string, content: string): Promise<void> {
	// Ensure directory exists
	const dir = path.substring(0, path.lastIndexOf("/"));
	if (dir && dir !== "/") {
		try {
			await pod.fs.mkdir(dir, { recursive: true });
		} catch {
			// may already exist
		}
	}
	await pod.fs.writeFile(path, content);
}

/* ─── Introspection ─────────────────────────────────────── */

export interface NodePodMemoryStats {
	vfs: { fileCount: number; totalBytes: number; dirCount: number; watcherCount: number };
	engine: { moduleCacheSize: number; transformCacheSize: number };
	heap: { usedMB: number; totalMB: number; limitMB: number } | null;
}

export interface NodePodInfo {
	instanceId: string;
	sabEnabled: boolean;
	memoryStats: NodePodMemoryStats | null;
	bootFileCount: number;
}

export async function nodePodInfo(): Promise<NodePodInfo | null> {
	const pod = await getNodePod();
	if (!pod) return null;
	let memoryStats: NodePodMemoryStats | null = null;
	try {
		memoryStats = pod.memoryStats();
	} catch {
		// memoryStats may throw in some nodepod versions
	}
	return { instanceId: pod.instanceId, sabEnabled: pod.isSharedArrayBufferEnabled, memoryStats, bootFileCount };
}

/* ─── VFS ───────────────────────────────────────────────── */

export interface VfsEntry {
	name: string;
	path: string;
	isDir: boolean;
	size: number;
}

export async function nodePodReaddir(dirPath: string): Promise<VfsEntry[]> {
	const pod = await getNodePod();
	if (!pod) return [];

	const names: string[] = await pod.fs.readdir(dirPath);

	const entries = await Promise.all(
		names.map(async (name) => {
			const fullPath = dirPath.endsWith("/") ? `${dirPath}${name}` : `${dirPath}/${name}`;
			try {
				const stat = await pod!.fs.stat(fullPath);
				return {
					name,
					path: fullPath,
					isDir: !!stat.isDirectory,
					size: typeof stat.size === "number" ? stat.size : 0,
				};
			} catch {
				return { name, path: fullPath, isDir: false, size: 0 };
			}
		})
	);

	return entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
}

export async function nodePodReadTextFile(path: string): Promise<string> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	return pod.fs.readFile(path, "utf8");
}

export async function nodePodWriteTextFile(path: string, content: string): Promise<void> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	await writeFileToVfs(pod, path, content);
}

export async function nodePodDeletePath(path: string, recursive = false): Promise<void> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");

	let isDir = false;
	try {
		const stat = await pod.fs.stat(path);
		isDir = !!stat.isDirectory;
	} catch {
		// stat may fail on some paths; fall through to file-first
	}

	try {
		if (isDir) {
			await pod.fs.rmdir(path, { recursive });
		} else {
			await pod.fs.unlink(path);
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		if (msg.includes("ENOENT")) {
			throw new Error(`Path not found: ${path}`);
		} else if (isDir && msg.includes("ENOTEMPTY")) {
			throw new Error(`Directory not empty: ${path}. Use recursive delete.`, { cause: e });
		} else {
			throw e;
		}
	}
}

export async function nodePodCreatePath(parent: string, name: string, isDir: boolean): Promise<void> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	const path = parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
	if (isDir) {
		await pod.fs.mkdir(path, { recursive: true });
	} else {
		await writeFileToVfs(pod, path, "");
	}
}

export async function nodePodExists(path: string): Promise<boolean> {
	try {
		const pod = await getNodePod();
		if (!pod) return false;
		await pod.fs.stat(path);
		return true;
	} catch {
		return false;
	}
}

/* ─── Source editing ────────────────────────────────────── */

export type SourceEdit = SharedSourceEdit;
export type { EditResult } from "../../../shared/source-edit";

/**
 * Apply a single search/replace edit to a file in the NodePod VFS.
 * The search block must match exactly (including whitespace).
 */
export async function nodePodApplyEdit(edit: SourceEdit): Promise<EditResult> {
	const pod = await getNodePod();
	if (!pod) {
		return { success: false, file: edit.file, message: "NodePod is not available" };
	}

	let original: string;
	try {
		original = await pod.fs.readFile(edit.file, "utf8");
	} catch (error) {
		return {
			success: false,
			file: edit.file,
			message: `Cannot read file: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	const searchNormalized = edit.search.replace(/\r\n/g, "\n");
	const contentNormalized = original.replace(/\r\n/g, "\n");

	if (!contentNormalized.includes(searchNormalized)) {
		return {
			success: false,
			file: edit.file,
			message:
				`Search block not found in file. Ensure the search text matches exactly, including ` +
				`indentation and newlines. File: ${edit.file}`,
		};
	}

	const occurrences = contentNormalized.split(searchNormalized).length - 1;
	if (occurrences > 1) {
		return {
			success: false,
			file: edit.file,
			message:
				`Search block appears ${occurrences} times in the file. ` +
				`Edit rejected for safety — include more surrounding context to make the search unique.`,
		};
	}

	if (!preEditSnapshotByFile.has(edit.file)) {
		try {
			const snap = await nodePodCreateSnapshot(`pre-edit-${Date.now()}`);
			preEditSnapshotByFile.set(edit.file, { id: snap.id, data: snap.data });
		} catch {
			// Validation will report rollback as unavailable if snapshot capture fails.
		}
	}

	// A replacer function keeps `$&`, `$$`, and `$1` in the replacement literal.
	const nextContent = contentNormalized.replace(searchNormalized, () => edit.replace);
	await pod.fs.writeFile(edit.file, nextContent);

	const linesRemoved = searchNormalized.split("\n").length;
	const linesAdded = edit.replace.split("\n").length;

	return {
		success: true,
		file: edit.file,
		message: `Edited ${edit.file}: ${linesRemoved} lines removed, ${linesAdded} lines added. Reason: ${edit.reason || "unspecified"}`,
		diff: {
			linesRemoved,
			linesAdded,
			charDelta: edit.replace.length - searchNormalized.length,
		},
	};
}

/**
 * Apply multiple edits in sequence. Stops on first failure.
 */
export async function nodePodApplyEdits(edits: SourceEdit[]): Promise<{ results: EditResult[]; rollbackSnapshots: Map<string, string> }> {
	const results: EditResult[] = [];
	const rollbackSnapshots = new Map<string, string>();

	for (const edit of edits) {
		const pod = await getNodePod();
		if (!pod) {
			results.push({ success: false, file: edit.file, message: "NodePod unavailable" });
			break;
		}

		let currentContent: string;
		try {
			currentContent = await pod.fs.readFile(edit.file, "utf8");
		} catch {
			currentContent = "";
		}

		if (!rollbackSnapshots.has(edit.file)) {
			rollbackSnapshots.set(edit.file, currentContent);
		}

		const result = await nodePodApplyEdit(edit);
		results.push(result);

		if (!result.success) {
			break;
		}
	}

	return { results, rollbackSnapshots };
}

/**
 * Rollback files in NodePod VFS to their pre-edit state.
 */
export async function nodePodRollbackEdits(snapshots: Map<string, string>): Promise<void> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	for (const [file, content] of snapshots) {
		await pod.fs.writeFile(file, content);
	}
}

/**
 * Get all current VFS file contents that have baselines (i.e. boot files + any edits).
 */
export async function nodePodGetAllFileContents(): Promise<Array<{ path: string; content: string }>> {
	const pod = await getNodePod();
	if (!pod) return [];
	const files: Array<{ path: string; content: string }> = [];
	for (const [vPath] of baselineContent) {
		try {
			const content = await pod.fs.readFile(vPath, "utf8");
			files.push({ path: vPath, content });
		} catch {
			// file deleted
		}
	}
	return files;
}
export function nodePodComputeDiff(): Array<{ file: string; baseline: string; current: string; changed: boolean; charDelta: number }> {
	const diffs: Array<{ file: string; baseline: string; current: string; changed: boolean; charDelta: number }> = [];
	for (const [file, baseline] of baselineContent) {
		// We can't read current from sync context; this is a placeholder for async diff
		// The actual diff is done by source_diff tool which reads async
	}
	return diffs;
}

/**
 * Async diff for a single file.
 */
export async function nodePodDiffFile(file: string): Promise<{ baseline: string | undefined; current: string; changed: boolean; charDelta: number } | null> {
	const pod = await getNodePod();
	if (!pod) return null;
	const baseline = baselineContent.get(file);
	let current: string;
	try {
		current = await pod.fs.readFile(file, "utf8");
	} catch {
		return null;
	}
	return {
		baseline,
		current,
		changed: current !== baseline,
		charDelta: current.length - (baseline?.length ?? 0),
	};
}

/**
 * Get a list of all files that differ from baseline.
 */
export async function nodePodChangedFiles(): Promise<Array<{ file: string; charDelta: number }>> {
	const pod = await getNodePod();
	if (!pod) return [];
	const changed: Array<{ file: string; charDelta: number }> = [];
	for (const [file, baseline] of baselineContent) {
		try {
			const current = await pod.fs.readFile(file, "utf8");
			if (current !== baseline) {
				changed.push({ file, charDelta: current.length - baseline.length });
			}
		} catch {
			// file deleted or unreadable
		}
	}
	return changed;
}

/* ─── Shell ─────────────────────────────────────────────── */

export interface ShellSession {
	id: string;
	command: string;
	args: string[];
	stdout: string;
	stderr: string;
	exitCode: number | null;
	running: boolean;
	startedAt: number;
	durationMs: number | null;
	ok: boolean;
	result: string;
}

export async function nodePodRunCapturing(command: string, args: string[] = []): Promise<ShellSession> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");

	const id = crypto.randomUUID?.() ?? `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	const startedAt = performance.now();

	const session: ShellSession = {
		id,
		command,
		args,
		stdout: "",
		stderr: "",
		exitCode: null,
		running: true,
		startedAt,
		durationMs: null,
		ok: false,
		result: "",
	};

	try {
		const completed = await captureNodePodProcess(pod, command, args);
		session.stdout = completed.stdout;
		session.stderr = completed.stderr;
		session.exitCode = completed.exitCode;
	} catch (e) {
		session.stderr += `\n[spawn error: ${e instanceof Error ? e.message : String(e)}]`;
		session.exitCode = session.exitCode ?? -1;
	} finally {
		session.running = false;
		session.durationMs = Math.round(performance.now() - startedAt);
		session.ok = session.exitCode === 0;
		session.result = session.stdout || session.stderr;
	}
	return session;
}

/**
 * Run a Node.js script by writing it to a temp file and executing it.
 */
export async function nodePodRunScript(code: string, filename = "/workspace/_agent_script.js"): Promise<ShellSession> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	await writeFileToVfs(pod, filename, code);
	return nodePodRunCapturing("node", [filename]);
}

/* ─── Snapshots ─────────────────────────────────────────── */

// In-memory snapshot log for the current session
const snapshotLog: Array<SnapshotRecord> = [];

export function getSnapshotLog(): SnapshotRecord[] {
	return [...snapshotLog];
}

export async function nodePodLoadSnapshotsFromDB(): Promise<SnapshotRecord[]> {
	return loadSnapshots();
}

export async function nodePodFindSnapshot(id: string): Promise<SnapshotRecord | null> {
	const snapshots = await loadSnapshots();
	return snapshots.find((snapshot) => snapshot.id === id) ?? null;
}

export async function nodePodCreateSnapshot(name?: string): Promise<SnapshotRecord> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	const snap = pod.snapshot();
	const entry: SnapshotRecord = {
		id: name ?? `snapshot-${Date.now()}`,
		instanceId: pod.instanceId,
		createdAt: new Date().toISOString(),
		label: name,
		data: snap,
	};
	snapshotLog.unshift(entry);
	// cap to 20 in memory
	snapshotLog.splice(20);
	// persist to IndexedDB (fire-and-forget with catch)
	persistSnapshot(entry).catch(() => {});
	return entry;
}

export async function nodePodRestoreSnapshot(data: unknown): Promise<void> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");
	const snapshot = normalizeSnapshotPayload(data);
	await pod.restore(snapshot as ReturnType<typeof pod.snapshot>);
}

function normalizeSnapshotPayload(data: unknown): unknown {
	if (data && typeof data === "object") {
		const value = data as Record<string, unknown>;
		if (Array.isArray(value.entries)) return value;
		if (value.data) return normalizeSnapshotPayload(value.data);
	}
	throw new Error("Invalid NodePod snapshot payload: expected a volume snapshot with entries.");
}

/* ─── Terminal ──────────────────────────────────────────── */

let activeTerminal: ReturnType<Nodepod["createTerminal"]> | null = null;

export interface XTermClasses {
	Terminal: unknown;
	FitAddon?: unknown;
	WebglAddon?: unknown;
	SerializeAddon?: unknown;
}

export function nodePodCreateTerminal(xtermClasses: XTermClasses): ReturnType<Nodepod["createTerminal"]> | null {
	if (!nodePodInstance) return null;
	activeTerminal = nodePodInstance.createTerminal({
		Terminal: xtermClasses.Terminal,
		FitAddon: xtermClasses.FitAddon,
		WebglAddon: xtermClasses.WebglAddon,
		SerializeAddon: xtermClasses.SerializeAddon,
		fontSize: 13,
		fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
	});
	return activeTerminal;
}

export function nodePodGetTerminal(): ReturnType<Nodepod["createTerminal"]> | null {
	return activeTerminal;
}

export function nodePodDetachTerminal(): void {
	if (activeTerminal) {
		activeTerminal.detach();
		activeTerminal = null;
	}
}

/* ─── Validation Bridge ─────────────────────────────────── */

/** Track the most recent snapshot per file path for rollback. */
const preEditSnapshotByFile = new Map<string, { id: string; data: unknown }>();

let tsCompilerPromise: Promise<typeof TypeScript> | null = null;

async function loadTypeScriptCompiler(): Promise<typeof TypeScript> {
	tsCompilerPromise ??= import("typescript") as Promise<typeof TypeScript>;
	return tsCompilerPromise;
}

export async function transpileTsToJs(source: string, filename = "source.ts"): Promise<string> {
	const ts = await loadTypeScriptCompiler();
	return ts.transpileModule(source, {
		fileName: filename,
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
			moduleResolution: ts.ModuleResolutionKind.NodeNext,
			skipLibCheck: true,
		},
	}).outputText;
}

/**
 * Given a .ts path in the VFS, transpile it to .js and write the JS
 * counterpart so NodePod's `require()` can load it.
 */
export async function writeJsCounterpart(tsPath: string): Promise<string> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");

	const jsPath = tsPath.replace(/\.ts$/, ".js");
	const tsContent = await nodePodReadTextFile(tsPath);
	const jsContent = await transpileTsToJs(tsContent, tsPath);
	await writeFileToVfs(pod, jsPath, jsContent);
	return jsPath;
}

export interface ValidationResult {
	passed: boolean;
	exitCode: number | null;
	stdout: string;
	stderr: string;
	durationMs: number;
	restored: boolean;
	message: string;
}

/**
 * Validate a source edit by running a test script inside NodePod.
 * If the test fails and a pre-edit snapshot exists for the file,
 * automatically rolls back to that snapshot.
 */
export async function nodePodValidateEdit(
	tsFilePath: string,
	testScript: string,
	options: { autoRollback?: boolean; snapshotLabel?: string } = {}
): Promise<ValidationResult> {
	const pod = await getNodePod();
	if (!pod) throw new Error("NodePod unavailable");

	const { autoRollback = true } = options;

	// Step 1: capture a fallback snapshot if validation is called without source_edit.
	let snapId: string | null = null;
	if (autoRollback && !preEditSnapshotByFile.has(tsFilePath)) {
		try {
			const snap = await nodePodCreateSnapshot(`validate-${Date.now()}`);
			preEditSnapshotByFile.set(tsFilePath, { id: snap.id, data: snap.data });
			snapId = snap.id;
		} catch {
			// snapshot failed, continue without rollback safety
		}
	}

	// Step 2: transpile the TS file to JS so require() works
	let jsPath: string;
	try {
		jsPath = await writeJsCounterpart(tsFilePath);
	} catch (e) {
		return {
			passed: false,
			exitCode: null,
			stdout: "",
			stderr: `Transpile failed: ${e instanceof Error ? e.message : String(e)}`,
			durationMs: 0,
			restored: false,
			message: `Could not transpile ${tsFilePath} to JS.`,
		};
	}

	// Step 3: run the test script
	const started = performance.now();
	const filename = `/workspace/_validate_${Date.now()}.js`;
	const session = await nodePodRunScript(testScript, filename);
	const durationMs = Math.round(performance.now() - started);

	const passed = session.exitCode === 0;

	// Step 4: rollback on failure if snapshot exists
	let restored = false;
	if (!passed && autoRollback) {
		const saved = preEditSnapshotByFile.get(tsFilePath);
		if (saved) {
			try {
				await nodePodRestoreSnapshot(saved.data);
				restored = true;
				preEditSnapshotByFile.delete(tsFilePath);
			} catch {
				// restore failed, leave partial state
			}
		}
	}

	const message = passed
		? `Validation passed. (${durationMs}ms)`
		: restored
			? `Validation failed (exit ${session.exitCode}). Automatic rollback to snapshot ${snapId ?? "unknown"} completed. Edit was reverted.`
			: `Validation failed (exit ${session.exitCode}). No snapshot available for rollback — edit remains in place.`;

	return {
		passed,
		exitCode: session.exitCode,
		stdout: session.stdout,
		stderr: session.stderr,
		durationMs,
		restored,
		message,
	};
}

/** Clear the pre-edit snapshot tracker (e.g. after a successful session). */
export function clearPreEditSnapshots(): void {
	preEditSnapshotByFile.clear();
}

/* ─── Virtual servers ───────────────────────────────────── */

export function nodePodGetPreviewUrl(port: number): string | null {
	if (!nodePodInstance) return null;
	return nodePodInstance.port(port) ?? null;
}

/* ─── execute bridge (for tools + visualizer probes) ─────── */

export async function nodePodExecute(operation: string, payload: unknown): Promise<unknown> {
	const pod = await getNodePod();
	if (!pod) {
		throw new Error("NodePod is not available");
	}

	switch (operation) {
		case "runtime.ping": {
			const info = await nodePodInfo();
			return { ok: true, ...info, timestamp: Date.now() };
		}

		case "shell.exec": {
			const p = (payload || {}) as Record<string, unknown>;
			const command = typeof p.command === "string" ? p.command : "";
			const args = Array.isArray(p.args) ? p.args.map(String) : [];
			const session = await nodePodRunCapturing(command, args);
			return session;
		}

		case "script.run": {
			const p = (payload || {}) as Record<string, unknown>;
			const code = String(p.code ?? "");
			const filename = typeof p.filename === "string" ? p.filename : "/workspace/_agent_script.js";
			if (!code.trim()) throw new Error("script.run requires payload.code");
			return await nodePodRunScript(code, filename);
		}

		case "fs.read": {
			const p = (payload || {}) as Record<string, unknown>;
			const path = String(p.path ?? "");
			if (p.encoding === "utf8") {
				const content = await nodePodReadTextFile(path);
				return { content, encoding: "utf8" };
			}
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const content: Uint8Array = await (pod.fs.readFile(path) as any);
			return { content: uint8ArrayToBase64(content), encoding: "base64" };
		}

		case "fs.list": {
			const p = (payload || {}) as Record<string, unknown>;
			const path = String(p.path ?? "/workspace") || "/workspace";
			return await nodePodReaddir(path);
		}

		case "fs.write": {
			const p = (payload || {}) as Record<string, unknown>;
			const path = String(p.path ?? "");
			const encoding = p.encoding === "base64" ? "base64" : "utf8";
			const contentStr = String(p.content ?? "");
			const data: string | Uint8Array = encoding === "base64" ? base64ToUint8Array(contentStr) : contentStr;
			await pod.fs.writeFile(path, data);
			return { ok: true, path };
		}

		case "snapshot.create": {
			const p = (payload || {}) as Record<string, unknown>;
			const result = await nodePodCreateSnapshot(typeof p.label === "string" ? p.label : undefined);
			return result;
		}

		case "snapshot.restore": {
			const p = (payload || {}) as Record<string, unknown>;
			const data = p.data;
			if (!data) throw new Error("snapshot.restore requires payload.data");
			await nodePodRestoreSnapshot(data);
			return { ok: true, instanceId: pod.instanceId };
		}

		default:
			throw new Error(`Unsupported NodePod operation: ${operation}`);
	}
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
	const binary = Array.from(bytes)
		.map((b) => String.fromCharCode(b))
		.join("");
	return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
	const binary = atob(base64);
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
