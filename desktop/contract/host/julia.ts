import type { JuliaRuntime } from "../../../shared/julia/desktop.js";
import type { HostService } from "./host.js";

/**
 * Keating's local judge. Its results are only comparable with one exact
 * tokenizer and ONNX Runtime, so every shell uses this implementation instead
 * of writing its own. Loaded when first asked for.
 */
export class JuliaService implements HostService {
	private options: { directory: string; bundledDirectory?: string } | undefined;
	private runtime: Promise<JuliaRuntime> | undefined;

	private load(): Promise<JuliaRuntime> {
		const options = this.options;
		if (!options) return Promise.reject(new Error("Julia is not available."));
		return this.runtime ??= import("../../../shared/julia/desktop.js").then(({ JuliaRuntime }) => new JuliaRuntime(options));
	}

	async call(operation: string, params: Record<string, unknown>): Promise<unknown> {
		if (operation === "open") {
			if (typeof params.directory !== "string" || !params.directory) throw new Error("Julia needs a directory.");
			this.options = {
				directory: params.directory,
				bundledDirectory: typeof params.bundledDirectory === "string" ? params.bundledDirectory : undefined,
			};
			return undefined;
		}
		// Nothing to stop or to free when it was never loaded.
		if (!this.runtime && (operation === "unload" || operation === "cancelScoring" || operation === "cancelDownload")) return undefined;
		const runtime = await this.load();
		switch (operation) {
			case "status": return runtime.status();
			case "download": return runtime.download();
			case "cancelDownload": return runtime.cancelDownload();
			case "remove": return runtime.remove();
			case "scoreLabels": return runtime.scoreLabels(params.request);
			case "cancelScoring": return runtime.cancelRequest(String(params.requestId));
			case "unload": return runtime.unload();
			default: throw new Error("Julia operation is not known.");
		}
	}

	async close(): Promise<void> {
		const runtime = await this.runtime?.catch(() => undefined);
		await runtime?.stop();
	}
}
