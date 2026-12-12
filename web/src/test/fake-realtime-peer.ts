/**
 * A scripted stand-in for OpenAI Realtime over WebRTC, for tests that must run
 * the real provider code without a network, a microphone or a paid session.
 *
 * It fakes only the browser and HTTP edges: `fetch` (key mint and SDP
 * exchange), `RTCPeerConnection`, its data channel, `getUserMedia`, and the
 * `<audio>` element. Everything between those edges is Keating's own code.
 */

export interface SentEvent { type: string; [key: string]: unknown }

export class FakeDataChannel extends EventTarget {
	readyState: RTCDataChannelState = "connecting";
	sent: SentEvent[] = [];
	send(data: string) { this.sent.push(JSON.parse(data) as SentEvent); }
	open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
	/** Deliver a provider event, exactly as the data channel would. */
	receive(event: Record<string, unknown>) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
	}
	ofType(type: string) { return this.sent.filter((event) => event.type === type); }
}

export class FakeAudioElement {
	autoplay = false;
	muted = false;
	volume = 1;
	paused = true;
	srcObject: unknown = null;
	style: Record<string, string> = {};
	playCalls = 0;
	/** Set to make play() reject, as a browser's autoplay policy does. */
	refuse: DOMException | null = null;
	async play() {
		this.playCalls += 1;
		if (this.refuse) throw this.refuse;
		this.paused = false;
	}
	pause() { this.paused = true; }
	remove() {}
}

export interface RealtimeFixture {
	/** The `session` JSON that rode along with the SDP offer, once the call was placed. */
	sessionConfig(): Record<string, any> | null;
	/** Every `/api/courses` request the lesson tool made. */
	courseRequests: string[];
	channel: FakeDataChannel;
	audio: FakeAudioElement;
	peer: FakePeerConnection;
	/** Simulate the remote audio track arriving. */
	deliverTrack(): void;
	restore(): void;
}

class FakePeerConnection extends EventTarget {
	connectionState = "new";
	ontrack: ((event: { streams: unknown[] }) => void) | null = null;
	channel: FakeDataChannel;
	constructor(channel: FakeDataChannel) { super(); this.channel = channel; }
	createDataChannel() { return this.channel as unknown as RTCDataChannel; }
	addTrack() {}
	async createOffer() { return { type: "offer", sdp: "v=0\r\n" }; }
	async setLocalDescription() {}
	async setRemoteDescription() {}
	// As in WebRTC, closing the connection closes its data channel.
	close() { this.connectionState = "closed"; this.channel.readyState = "closed"; }
}
export type { FakePeerConnection };

export function installFakeRealtime(options: { audioRefuses?: DOMException } = {}): RealtimeFixture {
	const g = globalThis as Record<string, unknown>;
	const saved = {
		fetch: g.fetch, RTCPeerConnection: g.RTCPeerConnection, document: g.document, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
		window: Object.getOwnPropertyDescriptor(globalThis, "window"),
	};
	const channel = new FakeDataChannel();
	const audio = new FakeAudioElement();
	if (options.audioRefuses) audio.refuse = options.audioRefuses;
	const peer = new FakePeerConnection(channel);
	let sessionConfig: Record<string, any> | null = null;
	const courseRequests: string[] = [];

	g.fetch = async (url: string, init?: { body?: unknown }) => {
		if (String(url).endsWith("/realtime/client_secrets")) return new Response(JSON.stringify({ value: "ek_test" }));
		if (String(url).endsWith("/realtime/calls")) {
			const body = init?.body;
			if (body instanceof FormData) sessionConfig = JSON.parse(String(body.get("session")));
			return new Response("v=0\r\n");
		}
		if (String(url).includes("/api/courses")) {
			courseRequests.push(String(url));
			return new Response(JSON.stringify({ courses: [{ id: "c-limits", title: "Limits and continuity", lessonCount: 6, role: "owner" }] }));
		}
		return new Response("not found", { status: 404 });
	};
	g.RTCPeerConnection = function () { return peer; } as unknown;
	g.document = { createElement: () => audio, body: { appendChild() {} } };
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		value: { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [{ enabled: true }], getTracks: () => [{ stop() {} }] }) } },
	});
	// Web Audio is not under test here, so a minimal running context.
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: { AudioContext: class { state = "running"; currentTime = 0; destination = {}; addEventListener() {} }, atob },
	});

	return {
		sessionConfig: () => sessionConfig,
		courseRequests,
		channel, audio, peer,
		deliverTrack() {
			const track = { kind: "audio", enabled: true };
			peer.ontrack?.({ streams: [{ id: "remote", getAudioTracks: () => [track] }] });
		},
		restore() {
			g.fetch = saved.fetch;
			g.RTCPeerConnection = saved.RTCPeerConnection;
			g.document = saved.document;
			if (saved.navigator) Object.defineProperty(globalThis, "navigator", saved.navigator);
			if (saved.window) Object.defineProperty(globalThis, "window", saved.window);
			else Reflect.deleteProperty(globalThis, "window");
		},
	};
}
