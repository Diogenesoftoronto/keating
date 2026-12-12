import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { JudgementDiagnostics } from "../JudgementDiagnostics";
import { Button, EmptyState, Eyebrow, IconButton, Loading, Menu, Prose, SelectField, StatusDot } from "../../design-system/kit";
import { KeatingGlyph, type GlyphName } from "../../design-system/glyphs";
import { useMotionAllowed } from "../../design-system/motion";
import { createLevelMeter } from "../../keating/live-audio-level";
import { liveBoardAnswerIsCorrect } from "../../keating/live-board";
import { LIVE_MOMENT_MS, resolveLiveCharacter, type LiveLevels } from "../../keating/live-character";
import type { LiveFailure } from "../../keating/live-errors";
import { LIVE_IMAGE_ACCEPT } from "../../keating/live-image";
import { liveStage } from "./stage-state";
import { readSpeechOutputLevel } from "../../keating/live-output-level";
import LiveBoard from "./LiveBoard";
import LiveCharacter, { type LiveCharacterSource } from "./LiveCharacter";
import TavusConversationSurface, { type TavusConversationControls } from "./TavusConversationSurface";
import type { LiveSessionController } from "./use-live-session";
import "../../pages/live.css";

export interface LiveConversationProps {
	session: LiveSessionController;
	diagnostics?: ReactNode;
	/** Delay a provider-hosted room during preflight and isolated component previews. */
	connectEmbeddedSurface?: boolean;
	/** Shown as a dismiss control; omitted on the standalone page. */
	onClose?: () => void;
	/** Opens the settings dialog on a given tab, when the host has one. */
	onOpenSettings?: (tab: "providers" | "speech") => void;
	/** Offered when a live session cannot start but dictation would still work. */
	onUseDictation?: () => void;
	/** Which Keating Bot to put on the stage. Defaults to the rigged model when one is installed. */
	character?: LiveCharacterSource;
	/** Stands in for the real microphone and voice levels in previews, where nothing is playing. */
	previewLevels?: () => LiveLevels;
}

function formatElapsed(ms: number): string {
	const total = Math.floor(ms / 1000);
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${String(minutes).padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

/**
 * Most phone browsers cannot share a screen at all: they have media devices but no way to capture
 * the display. There the control is left out and the camera is what the learner is offered. With
 * no media devices at all (a server render, an insecure page) nothing can be told, so it stays.
 */
function screenShareAvailable(): boolean {
	const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
	return !media || typeof media.getDisplayMedia === "function";
}

type Action = {id: string; label: string; glyph: GlyphName; onSelect(): void; disabled?: boolean; description?: string; pressed?: boolean};

function FailureCard({failure, session, onDismiss, onOpenSettings, onUseDictation, fatal}: LiveConversationProps & {
	failure: LiveFailure; onDismiss(): void; fatal: boolean;
}) {
	const actions: Action[] = [];
	if (failure.retry) actions.push({id: "retry", label: "Try again", glyph: "refresh", onSelect: session.retry});
	const alternative = session.alternativeModel;
	if (failure.switchModel && alternative) actions.push({id: "alternative", label: "Use " + alternative.label, glyph: "refresh", onSelect: () => session.switchModel(alternative.value)});
	const tab = failure.settings;
	if (tab && onOpenSettings) actions.push({id: "settings", label: tab === "providers" ? "Providers & Models" : "Speech settings", glyph: "gear", onSelect: () => onOpenSettings(tab)});
	if (failure.dictation && onUseDictation) actions.push({id: "dictation", label: "Type or dictate instead", glyph: "mic", onSelect: onUseDictation});
	return <section className="lv-failure" role={fatal ? "alert" : "status"}>
		<div className="lv-row"><strong>{failure.title}</strong><IconButton label="Dismiss" glyph="x" onClick={onDismiss}/></div>
		<p>{failure.message}</p>{failure.hint && <p>{failure.hint}</p>}
		<div className="lv-recover">{actions.map((a,i) => <Button key={a.id} variant={i === 0 ? "primary" : "line"} glyph={a.glyph} onClick={a.onSelect}>{a.label}</Button>)}</div>
		{failure.detail && failure.detail !== failure.message && <details><summary>Technical detail</summary><p>{failure.detail}</p></details>}
	</section>;
}

function TranscriptLine({speaker, text, draft}: {speaker: "You" | "Keating"; text: string; draft?: boolean}) {
	if (!text) return null;
	return <div className="lv-utterance"><Eyebrow muted={speaker === "You"}>{speaker}{draft && " · now"}</Eyebrow>
		{speaker === "Keating" ? <Prose><p>{draft ? <em>{text}</em> : text}</p></Prose> : <p>{draft ? <em>{text}</em> : text}</p>}
	</div>;
}

/**
 * The short-lived things the bot does: come in, gesture at a new card, look at
 * what was just shared, clap for a right answer. Each is a flag that stays up
 * for a moment and then lets the conversation show through again.
 */
function useLiveMoments(session: LiveSessionController) {
	const [arriving, setArriving] = useState(true);
	const [presenting, setPresenting] = useState(false);
	const [watching, setWatching] = useState(false);
	const [celebrating, setCelebrating] = useState(false);
	const timers = useRef(new Map<string, number>());
	const hold = useCallback((name: string, set: (on: boolean) => void, ms: number) => {
		window.clearTimeout(timers.current.get(name));
		set(true);
		timers.current.set(name, window.setTimeout(() => set(false), ms));
	}, []);
	useEffect(() => {
		const pending = timers.current;
		pending.set("arriving", window.setTimeout(() => setArriving(false), LIVE_MOMENT_MS.arriving));
		return () => { for (const timer of pending.values()) window.clearTimeout(timer); };
	}, []);

	const cards = session.board.length;
	const seenCards = useRef(cards);
	useEffect(() => {
		const grew = cards > seenCards.current;
		seenCards.current = cards;
		if (grew) hold("presenting", setPresenting, LIVE_MOMENT_MS.presenting);
	}, [cards, hold]);

	const shared = session.videoSource ?? session.sharedImage?.previewUrl ?? null;
	const seenShared = useRef(shared);
	useEffect(() => {
		const fresh = shared !== null && shared !== seenShared.current;
		seenShared.current = shared;
		if (fresh) hold("watching", setWatching, LIVE_MOMENT_MS.watching);
	}, [shared, hold]);

	const celebrate = useCallback(() => hold("celebrating", setCelebrating, LIVE_MOMENT_MS.celebrating), [hold]);
	return { arriving, presenting, watching, celebrating, celebrate };
}

/**
 * The learner's microphone and Keating's voice, read once a frame.
 *
 * The levels go two places without passing through React: onto the room as
 * `--lv-in` and `--lv-out`, which the styles use for the light at the desk's
 * edge and the glow behind the bot, and into a ref the rigged model reads to
 * move its mouth. `data-voiced` says whether Keating is audible right now, so
 * the sprite's mouth stops between words instead of running on a timer.
 */
function useLiveLevels(room: RefObject<HTMLElement | null>, stream: MediaStream | null, active: boolean, preview?: () => LiveLevels) {
	const levels = useRef<LiveLevels>({ input: 0, output: 0 });
	useEffect(() => {
		const node = room.current;
		if (!node) return;
		if (!active) {
			levels.current = { input: 0, output: 0 };
			node.style.removeProperty("--lv-in");
			node.style.removeProperty("--lv-out");
			delete node.dataset.voiced;
			return;
		}
		const meter = createLevelMeter(stream);
		let frame = 0;
		let shownIn = -1;
		let shownOut = -1;
		let voiced: boolean | null = null;
		const tick = () => {
			const next = preview ? preview() : { input: meter.read(), output: readSpeechOutputLevel() };
			levels.current = next;
			const input = Math.round(next.input * 40) / 40;
			const output = Math.round(next.output * 40) / 40;
			if (input !== shownIn) { shownIn = input; node.style.setProperty("--lv-in", String(input)); }
			if (output !== shownOut) { shownOut = output; node.style.setProperty("--lv-out", String(output)); }
			const audible = next.output > 0.05;
			if (audible !== voiced) { voiced = audible; node.dataset.voiced = String(audible); }
			frame = document.hidden ? 0 : requestAnimationFrame(tick);
		};
		const wake = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(tick); };
		document.addEventListener("visibilitychange", wake);
		wake();
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("visibilitychange", wake);
			meter.stop();
		};
	}, [room, stream, active, preview]);
	return useCallback(() => levels.current, []);
}

/**
 * The call, as a room: Keating Bot at its desk, what it shows you beside it,
 * what is being said underneath, and the controls along the bottom edge.
 */
export default function LiveConversation({session, diagnostics, connectEmbeddedSurface = true, onClose, onOpenSettings, onUseDictation, character, previewLevels}: LiveConversationProps) {
	const roomRef = useRef<HTMLDivElement>(null);
	const transcriptRef = useRef<HTMLDivElement>(null);
	const imageInputRef = useRef<HTMLInputElement>(null);
	const [captions, setCaptions] = useState(true);
	const [saidOpen, setSaidOpen] = useState(false);
	const [dismissedFailure, setDismissedFailure] = useState<LiveFailure | null>(null);
	const [host, setHost] = useState<TavusConversationControls | null>(null);
	const onControls = useCallback((v: TavusConversationControls | null) => setHost(v), []);
	const motion = useMotionAllowed();
	useEffect(() => {
		const node = transcriptRef.current;
		if (node && saidOpen) node.scrollTop = node.scrollHeight;
	}, [session.transcript, saidOpen]);
	const embedded = session.embeddedSurface;
	const muted = embedded ? host?.microphoneOn === false : session.micMuted;
	const camera = embedded ? host?.cameraOn === true : session.videoSource === "camera";
	const screen = embedded ? Boolean(host?.screenOn) : session.videoSource === "screen";
	const failed = session.phase === "failed";
	const live = session.phase === "live";
	// Closed by the provider; the surface stays until End saves the conversation.
	const disconnected = live && session.speechState === "closed";
	const connected = live && !disconnected;
	const tools = session.tools.filter(tool => tool.status === "running");
	const stage = liveStage({phase: session.phase, speechState: session.speechState, muted, toolRunning: tools.length > 0,
		awaitingReply: session.awaitingReply, audioBlocked: session.audioBlocked});
	const speaking = stage.visual === "speaking";
	const moments = useLiveMoments(session);
	const moment = resolveLiveCharacter({
		phase: disconnected ? "failed" : session.phase, speaking, muted: Boolean(muted) || session.audioBlocked, working: stage.visual === "thinking" || stage.visual === "working",
		arriving: moments.arriving, presenting: moments.presenting, celebrating: moments.celebrating, watching: moments.watching,
		sharing: Boolean(session.videoSource), boardUp: session.board.length > 0,
	});
	const readLevels = useLiveLevels(roomRef, session.inputStream, live && motion && !embedded, previewLevels);
	const { answerBoard, board: boardCards } = session;
	const celebrate = moments.celebrate;
	const answer = useCallback(async (cardId: string, optionIds: readonly string[]) => {
		const card = boardCards.find(entry => entry.id === cardId);
		if (card && liveBoardAnswerIsCorrect(card, optionIds)) celebrate();
		return answerBoard(cardId, optionIds);
	}, [answerBoard, boardCards, celebrate]);

	const status = disconnected ? "Disconnected" : live ? "Live" : failed ? "Not connected" : session.phase === "ended" ? "Ended" : "Connecting…";
	const actions: Action[] = [{id: "mic", label: muted ? "Unmute your microphone" : "Mute your microphone", pressed: Boolean(muted),
		glyph: muted ? "micoff" : "mic", onSelect: embedded ? () => host?.toggleMicrophone() : session.toggleMic, disabled: embedded ? !host?.ready : !connected}];
	if (embedded || session.videoCapable) {
		const disabled = embedded ? !host?.ready : session.videoStarting || failed;
		actions.push({id: "camera", label: camera ? "Turn your camera off" : "Turn your camera on", glyph: camera ? "camera" : "cameraoff", pressed: camera,
			onSelect: embedded ? () => host?.toggleCamera() : () => camera ? session.stopVideo() : session.startVideo("camera"), disabled: disabled || (!embedded && disconnected && !camera)});
		if (embedded || screenShareAvailable()) actions.push({id: "screen", label: screen ? "Stop sharing your screen" : "Share your screen", glyph: "screen", pressed: screen,
			onSelect: embedded ? () => host?.toggleScreen() : () => screen ? session.stopVideo() : session.startVideo("screen"),
			disabled: disabled || (!embedded && disconnected && !screen) || Boolean(embedded && !host?.screenShareSupported),
			description: embedded && host && !host.screenShareSupported ? "Screen sharing is unavailable in this browser" : undefined});
	}
	if (embedded || camera) actions.push({id: "flip", label: "Flip your camera", glyph: "refresh",
		onSelect: embedded ? () => host?.flipCamera() : session.flipCamera, disabled: embedded ? !host?.ready || !camera : session.videoStarting || disconnected});
	if (!embedded && session.imageCapable) actions.push({id: "photo", label: session.imageSending ? "Preparing image…" : "Add an image",
		glyph: "image", onSelect: () => imageInputRef.current?.click(), disabled: session.imageSending || !connected});
	const {turns, draft} = session.transcript;
	const failure = failed ? session.failure : session.notice;
	const board = !embedded && session.boardCapable && session.board.length > 0;
	const nothingSaid = !turns.length && !draft.user && !draft.assistant;
	const lastTurn = turns.at(-1);
	const drafting = Boolean(draft.user || draft.assistant);
	const latestCard = session.board.at(-1);
	return <div ref={roomRef} className="lv-session" data-phase={session.phase} data-board={board ? "cards" : undefined}
		data-share={screen ? "screen" : camera ? "camera" : undefined} data-embedded={embedded ? "true" : undefined} data-said={saidOpen ? "open" : undefined}>
		<div className="lv-scene" aria-hidden="true"/>
		<header className="lv-header">
			<div className="lv-clock">{session.phase === "connecting" ? <Loading size="inline" label={status}/> : <><StatusDot tone={failed ? "bad" : connected ? "ok" : "idle"} aria-hidden="true"/>{status}</>}
				{live && <time>{formatElapsed(session.elapsedMs)}</time>}</div>
			<SelectField label="Live model" value={session.model.value} onValueChange={session.switchModel}>
				{!session.models.some(m => m.value === session.model.value) && <option value={session.model.value}>{session.model.label}</option>}
				{session.models.map(m => <option key={m.value} value={m.value}>{m.label}{m.grade === "recommended" ? " · recommended" :
					m.video === "none" ? m.image ? " · image input" : " · no vision" : ""}</option>)}
			</SelectField>
			<IconButton glyph="quote" label={captions ? "Turn captions off" : "Turn captions on"} pressed={captions} onClick={() => setCaptions(!captions)}/>
			<IconButton glyph="message" label={saidOpen ? "Hide the transcript" : "Show the transcript"} pressed={saidOpen} onClick={() => setSaidOpen(!saidOpen)}/>
			{onClose && <IconButton glyph="x" label="Close live conversation" onClick={onClose}/>}
		</header>
		<main className="lv-call">
			<section className="lv-stage" aria-label="Conversation stage">
				{embedded ? <TavusConversationSurface key={embedded.url} url={embedded.url} title={embedded.title} onEvent={session.handleEmbeddedEvent} onControlsChange={onControls} connect={connectEmbeddedSurface}/>
					: <LiveCharacter state={moment.state} attention={moment.attention} card={latestCard?.kind} source={character} readLevels={readLevels}/>}
				<div className="lv-plate">
					<span className="lv-speaker" role="status">Keating · {stage.visual === "idle" || stage.visual === "working" || stage.visual === "connecting" ? stage.label : moment.label}</span>
					{tools.length > 0 && <Loading className="lv-tool" size="inline" label={`Working on ${tools.map(t => t.name).join(", ")}…`} />}
				</div>
			</section>
			{connected && session.audioBlocked && <div className="lv-sound" role="alert">
				<p><strong>Keating's voice is blocked.</strong> Your browser will not play sound until you allow it. Captions still work.</p>
				<Button variant="primary" glyph="speaker" onClick={session.enableAudio}>Tap to enable sound</Button>
			</div>}
			{board && <LiveBoard cards={session.board} onAnswer={answer} onRemove={session.removeBoardCard}/>}
			{!embedded && <div className="lv-yours">
				<div className="lv-pip" data-on={session.videoSource ? "true" : "false"}><video ref={session.previewRef} muted playsInline autoPlay aria-label="Your camera or shared screen"
					hidden={!session.videoSource} style={{transform: camera && session.cameraFacing === "user" ? "scaleX(-1)" : undefined}}/>
					{session.videoSource && <span>{screen ? "Sharing your screen" : "Your camera is on"}</span>}</div>
				{session.sharedImage && !session.videoSource && <figure className="lv-image"><img src={session.sharedImage.previewUrl} alt={"Shared image: " + session.sharedImage.filename}/>
					<figcaption><b>Image shared</b><p>{session.sharedImage.filename}</p></figcaption></figure>}
			</div>}
			<div className="lv-notices">
				{session.imageError && <p className="lv-failure" role="alert">{session.imageError}</p>}
				{failure && (!failed || dismissedFailure !== failure) && <FailureCard failure={failure} fatal={failed} session={session}
					onOpenSettings={onOpenSettings} onUseDictation={failed ? onUseDictation : undefined} onDismiss={failed ? () => setDismissedFailure(failure) : session.dismissNotice}/>}
				{diagnostics}
			</div>
			<div className="lv-captions" hidden={!captions}>
				{nothingSaid && connected && !muted && <p className="lv-hint">Say something to begin — Keating is listening.{session.boardCapable && !embedded ? " Ask to see anything you would rather look at than hear." : ""}</p>}
				{!drafting && lastTurn && <TranscriptLine speaker="Keating" text={lastTurn.assistant}/>}
				<div aria-live="polite"><TranscriptLine speaker="You" text={draft.user} draft/><TranscriptLine speaker="Keating" text={draft.assistant} draft/></div>
			</div>
			<div className="lv-controls">
				{actions.map((a,i) => <span className={i >= 2 && actions.length > 3 ? "lv-extra" : undefined} key={a.id} title={a.description}>
					<IconButton glyph={a.glyph} label={a.label} aria-description={a.description} disabled={a.disabled} pressed={a.pressed} onClick={a.onSelect}/></span>)}
				{actions.length > 3 && <Menu className="lv-more" label="More call controls" trigger={<IconButton glyph="more" label="More call controls"/>} items={actions.slice(2)}/>}
				<Button glyph="hangup" className="lv-end k-lift" onClick={session.end}>End</Button>
			</div>
			{disconnected && <p className="lv-failure" role="status">The call has disconnected. End saves this conversation.</p>}
			{!embedded && session.imageCapable && <input hidden ref={imageInputRef} type="file" accept={LIVE_IMAGE_ACCEPT} aria-label="Choose a still image" onChange={event => {
				const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void session.shareImage(file);
			}}/>}
		</main>
		<aside className="lv-said" aria-label="Transcript" hidden={!saidOpen}>
			<div className="lv-row"><Eyebrow>Transcript</Eyebrow><IconButton glyph="x" label="Hide the transcript" onClick={() => setSaidOpen(false)}/></div>
			<div ref={transcriptRef} className="lv-lines" tabIndex={0}>
				{nothingSaid && <EmptyState heading={failed || session.phase === "ended" ? "Nothing was said." :
					live && !muted ? "Say something to begin — Keating is listening." : "No transcript yet."} />}
				{turns.map((t,i) => <div key={i}><TranscriptLine speaker="You" text={t.user}/><TranscriptLine speaker="Keating" text={t.assistant}/></div>)}
				<TranscriptLine speaker="You" text={draft.user} draft/><TranscriptLine speaker="Keating" text={draft.assistant} draft/>
			</div>
			{session.judgementSessionId && <JudgementDiagnostics sessionId={session.judgementSessionId}/>}
			<footer className="lv-footer"><span data-glyph-host><KeatingGlyph name="lock" size={14}/> {board ? "Saved to this session with the board when you end" : "Saved to this session when you end"}</span></footer>
		</aside>
	</div>;
}
