/**
 * A stand-in for @daily-co/daily-js, shaped after its documented call-object
 * API, driven by real browser media APIs. It exists so TavusConversationSurface
 * can be exercised for autoplay, camera permission and mute without joining a
 * paid Tavus room. The `camera-error` payload follows the types shipped in
 * @daily-co/daily-js (DailyEventObjectCameraError).
 *
 * Not Daily's behaviour, only this stand-in's: when the combined request is
 * refused it retries with the microphone alone. Whether real daily-js keeps the
 * microphone after a camera refusal is decided in code it loads from Daily at
 * run time and has not been exercised from here.
 */
type Handler = (event: any) => void;

function tone(): { stream: MediaStream; stop(): void } {
	const context = new AudioContext();
	const oscillator = context.createOscillator();
	const gain = context.createGain();
	const destination = context.createMediaStreamDestination();
	oscillator.frequency.value = 330;
	gain.gain.value = 0.3;
	oscillator.connect(gain).connect(destination);
	oscillator.start();
	return { stream: destination.stream, stop: () => { oscillator.stop(); void context.close(); } };
}

function picture(): MediaStream {
	const canvas = document.createElement("canvas");
	canvas.width = 320; canvas.height = 240;
	const context = canvas.getContext("2d")!;
	let frame = 0;
	setInterval(() => { context.fillStyle = `hsl(${(frame += 3) % 360} 60% 40%)`; context.fillRect(0, 0, 320, 240); }, 100);
	return canvas.captureStream(10);
}

class FakeCall {
	private handlers = new Map<string, Handler[]>();
	private audioOn = true;
	private videoOn = true;
	private micTrack?: MediaStreamTrack;
	private camTrack?: MediaStreamTrack;
	private remoteAudio?: MediaStreamTrack;
	private remoteVideo?: MediaStreamTrack;
	private joined = false;
	constructor(private options: { startVideoOff?: boolean; startAudioOff?: boolean }) {
		this.videoOn = !options.startVideoOff;
		this.audioOn = !options.startAudioOff;
	}
	on(event: string, handler: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]); return this; }
	private emit(event: string, payload: any = {}) { for (const handler of this.handlers.get(event) ?? []) handler({ action: event, ...payload }); }
	async join(_: { url: string }) {
		const w = window as any;
		(w.__voiceDaily ??= { joins: 0, events: [] }).joins += 1;
		let stream: MediaStream | null = null;
		const wantVideo = this.videoOn;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: this.audioOn, video: wantVideo });
		} catch (error: any) {
			const type = error?.name === "NotAllowedError" ? "permissions" : "unknown";
			w.__voiceDaily.events.push(`camera-error:${type}`);
			let audioOk = false;
			try { stream = await navigator.mediaDevices.getUserMedia({ audio: this.audioOn }); audioOk = Boolean(stream); } catch { /* both refused */ }
			this.videoOn = false;
			const msg = String(error?.message ?? error);
			const blockedMedia = audioOk ? ["video"] : ["video", "audio"];
			this.emit("camera-error", { errorMsg: { errorMsg: msg, audioOk, videoOk: false }, error: type === "permissions" ? { type, msg, blockedBy: "user", blockedMedia } : { type, msg } });
			if (!audioOk) this.audioOn = false;
		}
		this.micTrack = stream?.getAudioTracks()[0];
		this.camTrack = stream?.getVideoTracks()[0];
		const audio = tone();
		this.remoteAudio = audio.stream.getAudioTracks()[0];
		this.remoteVideo = picture().getVideoTracks()[0];
		this.joined = true;
		this.emit("joined-meeting");
		this.emit("participant-joined");
	}
	participants() {
		const track = (t?: MediaStreamTrack, on = true) => ({ state: t && on ? "playable" : "off", persistentTrack: t && on ? t : undefined, track: t && on ? t : undefined });
		return {
			local: { local: true, session_id: "local", tracks: { audio: track(this.micTrack, this.audioOn), video: track(this.camTrack, this.videoOn), screenVideo: track(undefined, false) } },
			...(this.joined ? { replica: { local: false, session_id: "replica", tracks: { audio: track(this.remoteAudio), video: track(this.remoteVideo), screenVideo: track(undefined, false) } } } : {}),
		};
	}
	localAudio() { return this.audioOn; }
	localVideo() { return this.videoOn; }
	setLocalAudio(on: boolean) { this.audioOn = on; if (this.micTrack) this.micTrack.enabled = on; this.emit("participant-updated"); }
	setLocalVideo(on: boolean) { this.videoOn = on && Boolean(this.camTrack); this.emit("participant-updated"); }
	localScreenVideo() { return false; }
	sendAppMessage() {}
	async cycleCamera() {}
	startScreenShare() {}
	stopScreenShare() {}
	async leave() {}
	async destroy() {}
}
const Daily = {
	supportedBrowser: () => ({ supportsScreenShare: false }),
	createCallObject: (options: { startVideoOff?: boolean; startAudioOff?: boolean }) => new FakeCall(options),
};
export default Daily;
