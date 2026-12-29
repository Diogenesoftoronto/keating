import { Loading } from "../../design-system/kit";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DailyCall, DailyParticipant, DailyParticipantsObject } from "@daily-co/daily-js";

import { playSpeechElement, releaseSpeechOutput } from "../../keating/speech";
import "../../pages/live.css";

export interface TavusConversationControls {
	ready: boolean;
	microphoneOn: boolean;
	cameraOn: boolean;
	screenOn: boolean;
	screenShareSupported: boolean;
	toggleMicrophone: () => void;
	toggleCamera: () => void;
	toggleScreen: () => void;
	flipCamera: () => void;
}

export interface TavusConversationSurfaceProps {
	url: string;
	title: string;
	onEvent: (event: unknown) => unknown | Promise<unknown>;
	onControlsChange?: (controls: TavusConversationControls | null) => void;
	/** Delay joining the Daily room while a host is still in preflight or preview. */
	connect?: boolean;
}

type CallState = "paused" | "connecting" | "waiting" | "live" | "failed";

function remoteParticipant(participants: DailyParticipantsObject | null): DailyParticipant | null {
	if (!participants) return null;
	return Object.values(participants).find((participant) => !participant.local) ?? null;
}

function playableTrack(participant: DailyParticipant | null, kind: "audio" | "video" | "screenVideo") {
	const track = participant?.tracks[kind];
	return track?.state === "playable" ? track.persistentTrack ?? track.track ?? null : null;
}

const TAVUS_AUDIO_KEY = "tavus:audio";

/**
 * Point an element at a remote track and start it.
 *
 * The track is attached after an asynchronous join, long after the click that
 * opened the call, so `autoPlay` alone is not enough: Safari and Firefox refuse
 * it. An explicit play() both starts playback when allowed and reports a
 * refusal as a "tap to enable sound" block instead of leaving a silent call.
 */
function attachTrack(element: HTMLMediaElement | null, track: MediaStreamTrack | null, audioKey?: string): void {
	if (!element) return;
	const current = element.srcObject;
	if (track && current instanceof MediaStream && current.getTracks()[0] === track) return;
	element.srcObject = track ? new MediaStream([track]) : null;
	if (!track) {
		if (audioKey) releaseSpeechOutput(audioKey);
		return;
	}
	if (audioKey) void playSpeechElement(audioKey, element);
	else void element.play().catch(() => {});
}

/** The parts of Daily's `camera-error` event that say which device failed. */
export interface DeviceErrorEvent {
	errorMsg?: { audioOk?: boolean; videoOk?: boolean };
	error?: { type?: string; blockedMedia?: string[]; missingMedia?: string[]; failedMedia?: string[] };
}

/**
 * `audioOk` and `videoOk` are optional in Daily's contract; the typed error may
 * be the only thing naming the device, so both are read.
 */
export function deviceLoss({ errorMsg, error }: DeviceErrorEvent): { audio: boolean; video: boolean } {
	const named = error?.blockedMedia ?? error?.missingMedia ?? error?.failedMedia ?? [];
	const both = error?.type === "cam-mic-in-use" || error?.type === "undefined-mediadevices";
	return {
		audio: both || errorMsg?.audioOk === false || named.includes("audio") || error?.type === "mic-in-use",
		video: both || errorMsg?.videoOk === false || named.includes("video") || error?.type === "cam-in-use",
	};
}

/** What to tell the learner when Daily could not open a device but the call carries on. */
export function deviceNotice(audioLost: boolean, videoLost: boolean, type?: string): string {
	if (audioLost && videoLost) return "Keating could not use your microphone or camera. You can still watch and read the captions; allow access in your browser to talk.";
	if (audioLost) return "Keating could not use your microphone. Allow microphone access in your browser to talk; captions and Keating's replies continue.";
	// Daily did not say which device, so promise nothing about either.
	if (!videoLost) return "Keating could not open your camera or microphone. Check this site's access to them in your browser.";
	if (type === "cam-in-use") return "Your camera is in use by another app. Voice and captions continue without it.";
	if (type === "not-found") return "No camera was found. Voice and captions continue without it.";
	return "Your camera is off because access was not granted. Voice and captions continue without it.";
}

/**
 * A headless Daily call rendered entirely by Keating.
 *
 * `createCallObject` does not create or mount an iframe. Daily owns WebRTC and
 * device state; Keating owns every visible pixel and keeps Tavus app messages
 * on the same event path as the rest of the live session.
 */
export default function TavusConversationSurface({
	url,
	title,
	onEvent,
	onControlsChange,
	connect = true,
}: TavusConversationSurfaceProps) {
	const callRef = useRef<DailyCall | null>(null);
	const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
	const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
	const localVideoRef = useRef<HTMLVideoElement | null>(null);
	const onEventRef = useRef(onEvent);
	const [participants, setParticipants] = useState<DailyParticipantsObject | null>(null);
	const [callState, setCallState] = useState<CallState>(connect ? "connecting" : "paused");
	const [error, setError] = useState<string | null>(null);
	const [microphoneOn, setMicrophoneOn] = useState(true);
	const [cameraOn, setCameraOn] = useState(true);
	const [screenOn, setScreenOn] = useState(false);
	const [screenShareSupported, setScreenShareSupported] = useState(false);
	// A problem that leaves the call usable, such as a refused camera.
	const [notice, setNotice] = useState<string | null>(null);
	onEventRef.current = onEvent;

	const primaryRemote = useMemo(() => remoteParticipant(participants), [participants]);
	const localParticipant = participants?.local ?? null;
	const remoteVideoTrack = playableTrack(primaryRemote, "screenVideo") ?? playableTrack(primaryRemote, "video");
	const remoteAudioTrack = playableTrack(primaryRemote, "audio");
	const localVideoTrack = playableTrack(localParticipant, "video");

	useEffect(() => attachTrack(remoteVideoRef.current, remoteVideoTrack), [remoteVideoTrack]);
	useEffect(() => {
		attachTrack(remoteAudioRef.current, remoteAudioTrack, TAVUS_AUDIO_KEY);
	}, [remoteAudioTrack]);
	useEffect(() => () => releaseSpeechOutput(TAVUS_AUDIO_KEY), []);
	useEffect(() => attachTrack(localVideoRef.current, localVideoTrack), [localVideoTrack]);

	const reportLocalState = useCallback((call: DailyCall) => {
		setMicrophoneOn(call.localAudio());
		setCameraOn(call.localVideo());
		setScreenOn(call.localScreenVideo());
	}, []);

	useEffect(() => {
		let disposed = false;
		let call: DailyCall | null = null;
		if (!connect) {
			setCallState("paused");
			setError(null);
			setParticipants(null);
			return () => {
				disposed = true;
				onControlsChange?.(null);
			};
		}
		setCallState("connecting");

		void import("@daily-co/daily-js").then(async ({ default: Daily }) => {
			if (disposed) return;
			setScreenShareSupported(Daily.supportedBrowser().supportsScreenShare);
			call = Daily.createCallObject({
				startAudioOff: false,
				startVideoOff: false,
				subscribeToTracksAutomatically: true,
			});
			callRef.current = call;

			const updateParticipants = () => {
				if (disposed || !call) return;
				const next = call.participants();
				setParticipants({ ...next });
				reportLocalState(call);
				setCallState(remoteParticipant(next) ? "live" : "waiting");
			};
			const handleAppMessage = (event: { data?: unknown }) => {
				void Promise.resolve(onEventRef.current(event.data ?? event)).then((outbound) => {
					if (outbound !== undefined && call && !disposed) call.sendAppMessage(outbound, "*");
				}).catch((reason) => {
					if (!disposed) setError(reason instanceof Error ? reason.message : "Keating could not finish that PAL activity.");
				});
			};
			const handleError = (event: { errorMsg?: string }) => {
				if (disposed) return;
				const message = event.errorMsg || "The Tavus video connection was interrupted.";
				setError(message);
				setCallState("failed");
				onEventRef.current({
					message_type: "keating",
					event_type: "keating.embed_error",
					properties: { message },
				});
			};
			// Daily reports a refused or missing camera and microphone here, and the
			// call stays joined. The camera is an accessory, so the call must stay
			// usable and say what is missing instead of being marked failed.
			const handleDeviceError = (event: DeviceErrorEvent) => {
				if (disposed) return;
				const lost = deviceLoss(event);
				setNotice(deviceNotice(lost.audio, lost.video, event.error?.type));
				if (!call) return;
				if (lost.video) {
					try { call.setLocalVideo(false); } catch { /* the call may already be closing */ }
				}
				reportLocalState(call);
			};
			// Non-fatal means the call continues; only `error` ends it.
			const handleNonfatal = (event: { errorMsg?: string }) => {
				if (disposed) return;
				setNotice(event.errorMsg || "Part of the Tavus connection had a problem. The conversation continues.");
			};

			call.on("joined-meeting", updateParticipants);
			call.on("participant-joined", updateParticipants);
			call.on("participant-updated", updateParticipants);
			call.on("participant-left", updateParticipants);
			call.on("local-screen-share-started", updateParticipants);
			call.on("local-screen-share-stopped", updateParticipants);
			call.on("app-message", handleAppMessage);
			call.on("error", handleError);
			call.on("camera-error", handleDeviceError);
			call.on("nonfatal-error", handleNonfatal);

			await call.join({ url });
			if (!disposed) updateParticipants();
		}).catch((reason) => {
			if (disposed) return;
			const message = reason instanceof Error ? reason.message : "Tavus video could not connect.";
			setError(message);
			setCallState("failed");
			onEventRef.current({
				message_type: "keating",
				event_type: "keating.embed_error",
				properties: { message },
			});
		});

		return () => {
			disposed = true;
			onControlsChange?.(null);
			if (callRef.current === call) callRef.current = null;
			if (call) void call.leave().catch(() => {}).finally(() => void call?.destroy().catch(() => {}));
		};
	}, [connect, onControlsChange, reportLocalState, url]);

	const toggleMicrophone = useCallback(() => {
		const call = callRef.current;
		if (!call) return;
		call.setLocalAudio(!call.localAudio());
		reportLocalState(call);
	}, [reportLocalState]);

	const toggleCamera = useCallback(() => {
		const call = callRef.current;
		if (!call) return;
		call.setLocalVideo(!call.localVideo());
		reportLocalState(call);
	}, [reportLocalState]);

	const toggleScreen = useCallback(() => {
		const call = callRef.current;
		if (!call) return;
		try {
			if (call.localScreenVideo()) call.stopScreenShare();
			else call.startScreenShare();
			reportLocalState(call);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Screen sharing could not start.");
		}
	}, [reportLocalState]);

	const flipCamera = useCallback(() => {
		const call = callRef.current;
		if (!call) return;
		void call.cycleCamera().catch((reason) => {
			setError(reason instanceof Error ? reason.message : "The camera could not be switched.");
		});
	}, []);

	const controls = useMemo<TavusConversationControls>(() => ({
		ready: callState === "waiting" || callState === "live",
		microphoneOn,
		cameraOn,
		screenOn,
		screenShareSupported,
		toggleMicrophone,
		toggleCamera,
		toggleScreen,
		flipCamera,
	}), [callState, cameraOn, flipCamera, microphoneOn, screenOn, screenShareSupported, toggleCamera, toggleMicrophone, toggleScreen]);

	useEffect(() => onControlsChange?.(controls), [controls, onControlsChange]);

	const status = callState === "paused"
		? "Keating Bot is ready to join."
		: callState === "connecting"
		? "Opening your camera and microphone…"
		: callState === "waiting"
			? "Keating Bot is joining…"
			: error ?? notice;

	return <section aria-label={title} className="lv-hosted">
		<video ref={remoteVideoRef} autoPlay playsInline className="lv-remote"
			style={{objectFit: playableTrack(primaryRemote, "screenVideo") ? "contain" : "cover"}}
			aria-label={playableTrack(primaryRemote, "screenVideo") ? "Keating Bot shared activity" : "Keating Bot video"}/>
		<audio ref={remoteAudioRef} autoPlay aria-label="Keating Bot audio"/>
		<div className="lv-inset k-grid"><video ref={localVideoRef} muted autoPlay playsInline aria-label="Your camera preview"
			hidden={!cameraOn || !localVideoTrack} style={{transform: "scaleX(-1)"}}/>
			<span>{screenOn ? "Sharing your screen" : cameraOn && localVideoTrack ? "Your camera is on" : "Your camera is off"}</span></div>
		{status && (callState === "connecting" || callState === "waiting" ? <Loading size="inline" className="lv-host-status" aria-live="polite" label={status}/> : <p className={error ? "lv-host-status" : "lv-host-status lv-host-notice"} role={callState === "failed" ? "alert" : "status"} aria-live="polite">{status}</p>)}
	</section>;
}
