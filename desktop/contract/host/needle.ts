import type { DesktopNeedleRuntime } from "../../src/needle-runtime.js";
import type { HostService } from "./host.js";

/** The local embedder behind the workspace's `needle.*` operations. Loaded when first asked for. */
export class NeedleService implements HostService {
	private workspace: string | undefined;
	private runtime: Promise<DesktopNeedleRuntime> | undefined;

	private load(): Promise<DesktopNeedleRuntime> {
		const workspace = this.workspace;
		if (!workspace) return Promise.reject(new Error("needle_runtime_unavailable"));
		return this.runtime ??= import("../../src/needle-runtime.js").then(({ DesktopNeedleRuntime }) => new DesktopNeedleRuntime(workspace));
	}

	async call(operation: string, params: Record<string, unknown>): Promise<unknown> {
		if (operation === "open") {
			if (typeof params.workspace !== "string" || !params.workspace) throw new Error("Needle needs a workspace.");
			this.workspace = params.workspace;
			return undefined;
		}
		const runtime = await this.load();
		switch (operation) {
			case "status": return runtime.status(params);
			case "embed": return runtime.embed(params);
			case "install": await runtime.install(params); return { ok: true };
			case "remove": await runtime.remove(params); return { ok: true };
			case "cancelDownload": runtime.cancelDownload(params); return { ok: true };
			default: throw new Error("Needle operation is not known.");
		}
	}

	async close(): Promise<void> {
		const runtime = await this.runtime?.catch(() => undefined);
		runtime?.stop();
	}
}
