/// <reference lib="webworker" />
import { dress, type DressJob, type Dressed } from "./dress-job";

export interface DresserRequest { id: number; job: DressJob }
export type DresserReply = { id: number; dressed: Dressed } | { id: number; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = async ({ data: { id, job } }: MessageEvent<DresserRequest>) => {
	let reply: DresserReply;
	try {
		reply = { id, dressed: await dress(job) };
	} catch (error) {
		reply = { id, error: error instanceof Error ? error.message : String(error) };
	}
	scope.postMessage(reply);
};
