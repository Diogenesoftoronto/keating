/**
 * A scripted GPT Live gateway served by the harness dev server at /api/live.
 *
 * A real WebSocket server rather than a browser-automation mock: automation
 * mocks deliver messages in a way that counts as a user gesture, which silently
 * unlocks audio and makes an autoplay check meaningless. It also lets a person
 * drive the harness by hand in any browser. No network, no credits.
 *
 * `GET /__voice/scenario?name=captions-only` makes the next session send captions
 * without audio; `GET /__voice/trace` returns the message types seen.
 */
import type { Plugin } from "vite";
import { WebSocketServer, type WebSocket } from "ws";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 24 kHz mono PCM16 tone burst, base64: what a reply chunk looks like. */
function toneChunk(ms: number, startSample: number): string {
	const samples = Math.round((24_000 * ms) / 1000);
	const buffer = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i += 1) {
		const value = Math.sin((2 * Math.PI * 330 * (startSample + i)) / 24_000) * 0.35;
		buffer.writeInt16LE(Math.round(value * 32767), i * 2);
	}
	return buffer.toString("base64");
}

export function fakeLiveGateway(): Plugin {
	let scenario = "reply";
	let trace: string[] = [];
	const heard = new WeakSet<WebSocket>();

	async function script(socket: WebSocket, send: (event: Record<string, unknown>) => void) {
		await sleep(2500);
		// The provider ends the call while the learner is mid-sentence.
		if (scenario === "provider-closes" || scenario === "network-drops") {
			send({ type: "session.input_transcript.delta", delta: "What is a " });
			await sleep(1500);
			if (scenario === "provider-closes") send({ type: "session.closed", usage: { seconds: 4 } });
			else socket.terminate();
			return;
		}
		send({ type: "session.input_transcript.delta", delta: "What is a " });
		await sleep(150);
		send({ type: "session.input_transcript.delta", delta: "derivative?" });
		await sleep(2200); // the learner has stopped: Keating is thinking
		send({ type: "session.output_transcript.delta", delta: "A derivative is " });
		if (scenario === "captions-only") await sleep(1800);
		// ten 200 ms chunks, paced like a streaming model
		else for (let i = 0; i < 10 && socket.readyState === socket.OPEN; i += 1) {
			send({ type: "session.output_audio.delta", delta: toneChunk(200, i * 4800) });
			await sleep(180);
		}
		send({ type: "session.output_transcript.delta", delta: "how fast a quantity changes." });
	}

	return {
		name: "voice-fake-live-gateway",
		enforce: "pre",
		configureServer(server) {
			const sockets = new WebSocketServer({ noServer: true });
			server.middlewares.use((request, response, next) => {
				const url = new URL(request.url ?? "/", "http://localhost");
				if (url.pathname === "/__voice/scenario") {
					scenario = url.searchParams.get("name") ?? "reply";
					trace = [];
					response.end(scenario);
				} else if (url.pathname === "/__voice/trace") {
					response.setHeader("content-type", "application/json");
					response.end(JSON.stringify(trace));
				} else next();
			});
			server.httpServer?.on("upgrade", (request, socket, head) => {
				if (new URL(request.url ?? "/", "http://localhost").pathname !== "/api/live") return;
				sockets.handleUpgrade(request, socket, head, (live) => {
					const send = (event: Record<string, unknown>) => {
						if (live.readyState !== live.OPEN) return;
						trace.push(`out:${String(event.type)}`);
						live.send(JSON.stringify(event));
					};
					live.on("message", (raw) => {
						const message = JSON.parse(String(raw)) as { type?: string };
						// Microphone chunks arrive many times a second: only the first is recorded.
						// Like a real service, nothing is answered until audio arrives.
						if (message.type === "session.input_audio.append") {
							if (heard.has(live)) return;
							heard.add(live);
							trace.push(`in:${message.type}`);
							void script(live, send);
							return;
						}
						trace.push(`in:${message.type}`);
						if (message.type === "keating.live.connect") send({ type: "keating.live.ready", maxCostMicrousd: 1 });
						else if (message.type === "session.start") send({ type: "session.started" });
						else if (message.type === "session.close") send({ type: "session.closed", usage: { seconds: 1 } });
					});
				});
			});
		},
	};
}
