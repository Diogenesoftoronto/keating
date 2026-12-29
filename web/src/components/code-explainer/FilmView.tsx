import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from "react";
import { chapterAt, compileExplainer, explainerCaptions, explainerChapters, EXPLAINER_CAPTIONS_MESSAGE, planTiming, timingMatches, type ExplainerChapter } from "../../../../shared/code-explainer/index.js";
import { KeatingGlyph } from "../../design-system/glyphs";
import { IconButton, Kbd, TabPanel, Tabs } from "../../design-system/kit";
import { useMotionAllowed } from "../../design-system/motion";
import { HyperframesPlayer, type HyperframesCommand, type HyperframesHandle } from "../HyperframesPlayer";
import { CodeSpans } from "../lesson/CodeSpans";
import { PlaybackPosition } from "../PlaybackPosition";
import type { CodeExplainerPlayerProps } from "./CodeExplainerPlayer";
import { Film, Recording } from "./film";
import { chooseVoice, Reader } from "./reader";

/** Stage width in pixels below which a caption inside the picture is too small to read. It then moves under it. */
const READABLE = 660;
/** Time on a chapter before the page hears of it, so dragging past one does not open its file. */
const DWELL = 150;
/** Into a chapter, going back means its start; near the start it means the chapter before. */
const REWIND = 3;

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function watchDark(notify: () => void): () => void {
	const observer = new MutationObserver(notify);
	observer.observe(document.documentElement, { attributeFilter: ["class"] });
	return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

/** The device's voice for a language, once the browser has listed its voices. */
function useVoice(language: string | undefined): SpeechSynthesisVoice | undefined {
	const [voice, setVoice] = useState<SpeechSynthesisVoice>();
	useEffect(() => {
		if (language === undefined || typeof speechSynthesis === "undefined") return setVoice(undefined);
		const find = () => {
			const found = chooseVoice(speechSynthesis.getVoices(), language);
			setVoice((known) => found?.voiceURI === known?.voiceURI ? known : found);
		};
		find();
		speechSynthesis.addEventListener?.("voiceschanged", find);
		return () => speechSynthesis.removeEventListener?.("voiceschanged", find);
	}, [language]);
	return voice;
}

let films = 0;
/** Whether the learner last asked for films to be read aloud. The next film follows. */
let readAloud = false;

export default function FilmView({ spec, audio, timing, startAt, onChapter, className }: CodeExplainerPlayerProps) {
	const dark = useSyncExternalStore(watchDark, isDark, () => false);
	const animated = useMotionAllowed();
	// A page often builds its spec again on each render. Only different content is a different film.
	const content = JSON.stringify([spec, timing]);
	const film = useMemo(() => {
		const recorded = timing !== undefined && timingMatches(spec, timing);
		const planned = recorded ? timing : planTiming(spec);
		return { id: ++films, spec, recorded, timing: planned, chapters: explainerChapters(spec, planned) };
	}, [content]);
	const html = useMemo(
		() => compileExplainer({ ...film.spec, theme: film.spec.theme ?? (dark ? "terminal" : "paper") }, film.timing, { motion: animated ? "full" : "reduced" }),
		[film, dark, animated],
	);
	return <Stage key={film.id} film={film} html={html} audio={film.recorded ? audio : undefined} startAt={startAt} onChapter={onChapter} className={className} />;
}

function Stage({ film: { spec, timing, chapters }, html, audio, startAt, onChapter, className }: {
	film: Pick<CodeExplainerPlayerProps, "spec"> & { timing: ReturnType<typeof planTiming>; chapters: ExplainerChapter[] };
	html: string; audio?: string; startAt?: string; onChapter: CodeExplainerPlayerProps["onChapter"]; className?: string;
}) {
	const root = useRef<HTMLElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const frame = useRef<HyperframesHandle>(null);
	const sound = useRef<HTMLAudioElement>(null);
	const id = useId();
	/** A still chapter is best seen when it has faded in and its first word is about to be said. */
	const settled = (position: number) => timing.scenes[position]!.voStart - 0.04;
	const [film] = useState(() => {
		const made = new Film(timing.total, {
			show: (command, seconds, resume) => frame.current?.send({ type: "keating-hyperframes-command", action: "seek", progress: seconds / timing.total, resume, id: command } satisfies HyperframesCommand),
		});
		const from = chapters.findIndex((chapter) => chapter.id === startAt);
		if (from > 0) made.seek(settled(from));
		return made;
	});
	const { at, playing } = useSyncExternalStore(film.subscribe, film.snapshot, film.snapshot);
	const [opened, setOpened] = useState(false);
	if (!opened && (playing || at > 0)) setOpened(true);
	const [captions, setCaptions] = useState(true);
	const [narrow, setNarrow] = useState(false);
	const [muted, setMuted] = useState(false);
	const [aloud, setAloud] = useState(readAloud);
	const voice = useVoice(audio ? undefined : spec.language ?? "en");
	const [notice, setNotice] = useState("");
	const [tab, setTab] = useState(`${id}-chapters`);
	const [whole, setWhole] = useState(false);
	const index = chapterAt(chapters, at);

	useEffect(() => () => film.close(), [film]);
	useEffect(() => {
		if (!audio || !sound.current) return;
		film.speakWith(new Recording(sound.current, {
			stopped: () => film.pause(),
			started: () => film.play(),
			failed: () => setNotice("The narration could not be played. The captions have all of its words."),
		}));
		return () => film.speakWith(undefined);
	}, [film, audio]);
	useEffect(() => {
		if (!voice || !aloud) return;
		film.speakWith(new Reader(timing, voice, {
			stopped: () => film.pause(),
			failed: () => {
				readAloud = false;
				setAloud(false);
				setNotice("Your browser could not read aloud. The captions have all of the words.");
			},
		}));
		return () => film.speakWith(undefined);
	}, [film, timing, voice, aloud]);

	useEffect(() => {
		const observer = new ResizeObserver(([entry]) => setNarrow(entry!.contentRect.width < READABLE));
		observer.observe(stage.current!);
		const settle = () => setWhole(document.fullscreenElement === root.current);
		document.addEventListener("fullscreenchange", settle);
		return () => { observer.disconnect(); document.removeEventListener("fullscreenchange", settle); };
	}, []);

	const inPicture = captions && !narrow;
	const sendCaptions = () => frame.current?.send({ type: EXPLAINER_CAPTIONS_MESSAGE, visible: inPicture });
	useEffect(sendCaptions, [inPicture]);
	const written = useMemo(() => captions && narrow ? explainerCaptions(spec, timing) : undefined, [captions, narrow, spec, timing]);
	const caption = written?.find((entry) => at >= entry.start && at < entry.end)?.lines.join(" ");

	const listener = useRef(onChapter);
	useEffect(() => { listener.current = onChapter; });
	const told = useRef(-1);
	const tell = useCallback((position: number) => {
		told.current = position;
		const { id, title, path, startLine, endLine, revision } = chapters[position]!;
		listener.current?.({ index: position, id, title, ...(path ? { path, startLine, endLine } : {}), ...(revision ? { revision } : {}) });
	}, [chapters]);
	useEffect(() => {
		if (!opened || told.current === index) return;
		const timer = setTimeout(() => tell(index), DWELL);
		return () => clearTimeout(timer);
	}, [opened, index, tell]);

	/** Plays from a chapter the learner picked. The page hears of it even when it was already on screen. */
	const pick = useCallback((position: number) => {
		film.seek(chapters[position]!.start);
		film.play();
		tell(position);
	}, [film, chapters, tell]);
	const turn = (position: number) => {
		const next = Math.max(0, Math.min(chapters.length - 1, position));
		film.seek(playing ? chapters[next]!.start : settled(next));
	};
	const back = () => turn(at - chapters[index]!.start > REWIND ? index : index - 1);
	const toggle = () => playing ? film.pause() : film.play();
	const heard = audio ? !muted : aloud;
	const hear = () => {
		if (audio) return setMuted(!muted);
		readAloud = !aloud;
		setAloud(!aloud);
		setNotice("");
	};
	const canFill = typeof document !== "undefined" && document.fullscreenEnabled;
	const fill = () => { void (whole ? document.exitFullscreen() : root.current!.requestFullscreen()).catch(() => setNotice("Full screen is unavailable.")); };

	const keys: Record<string, () => void> = {
		" ": toggle, k: toggle,
		ArrowLeft: () => film.seek(at - 5), ArrowRight: () => film.seek(at + 5), j: () => film.seek(at - 10), l: () => film.seek(at + 10),
		Home: () => film.seek(0), End: () => film.seek(timing.total), p: back, n: () => turn(index + 1),
		c: () => setCaptions(!captions), ...(audio || voice ? { m: hear } : {}), ...(canFill ? { f: fill } : {}),
	};
	/** The keys work while the focus is inside the player, and leave alone whatever a control does with them itself. */
	const press = (event: KeyboardEvent) => {
		if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.key === " " && (event.target as HTMLElement).closest("button"))) return;
		const act = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
		if (!act) return;
		event.preventDefault();
		act();
	};

	const played = playing ? "Pause" : "Play";
	return <section ref={root} className={["cx", className].filter(Boolean).join(" ")} aria-label={spec.title} data-narrow={narrow || undefined} tabIndex={-1} onKeyDown={press}>
		<div className="cx-film">
			<div ref={stage} className="cx-stage" onClick={toggle}>
				<HyperframesPlayer ref={frame} html={html} title={`${spec.title}, the film`} controls={false} onLoad={sendCaptions}
					onState={(state) => { if (state.seekable) film.report({ at: state.progress * timing.total, moving: state.playing, answers: state.answers }); }} />
				{!opened && <span className="cx-start" aria-hidden="true"><KeatingGlyph name="play" size={18} />Play <time>{clock(timing.total)}</time></span>}
			</div>
			{written && <p className="cx-caption" lang={spec.language}>{caption}</p>}
			<div className="cx-controls" role="group" aria-label="Playback">
				<IconButton bordered label={played} glyph={playing ? "pause" : "play"} aria-keyshortcuts="k" onClick={toggle} />
				<IconButton label="Previous chapter" glyph="chevl" aria-keyshortcuts="p" onClick={back} />
				<IconButton label="Next chapter" glyph="chevr" aria-keyshortcuts="n" disabled={index === chapters.length - 1} onClick={() => turn(index + 1)} />
				<div className="cx-seek">
					<PlaybackPosition label="Position in the film" value={at} max={timing.total} onSeek={(seconds) => film.seek(seconds)} />
					<span className="cx-ticks" aria-hidden="true">{chapters.slice(1).map((chapter) => <i key={chapter.id} style={{ left: `${chapter.start / timing.total * 100}%` }} />)}</span>
				</div>
				<button type="button" className="k-icon cx-cc" aria-label="Captions" title="Captions" aria-keyshortcuts="c" aria-pressed={captions} onClick={() => setCaptions(!captions)}>CC</button>
				{(audio || voice) && <IconButton label={audio ? "Narration" : "Read aloud"} glyph={heard ? "speaker" : "mute"} aria-keyshortcuts="m" pressed={heard} onClick={hear} />}
				{canFill && <IconButton label={whole ? "Leave full screen" : "Full screen"} glyph={whole ? "collapse" : "expand"} aria-keyshortcuts="f" onClick={fill} />}
			</div>
			{notice && <p className="cx-notice" role="status">{notice}</p>}
			{audio && <audio ref={sound} src={audio} preload="metadata" muted={muted} />}
		</div>
		<div className="cx-side">
			<Tabs label="About this film" value={tab} onChange={setTab} items={[{ id: `${id}-chapters`, label: "Chapters", count: chapters.length }, { id: `${id}-transcript`, label: "Transcript" }]} />
			<TabPanel id={`${id}-chapters`} active={tab === `${id}-chapters`} className="cx-panel"><Chapters chapters={chapters} language={spec.language} current={index} pick={pick} fill={canFill} /></TabPanel>
			<TabPanel id={`${id}-transcript`} active={tab === `${id}-transcript`} className="cx-panel"><Transcript chapters={chapters} language={spec.language} current={index} pick={pick} /></TabPanel>
		</div>
	</section>;
}

interface ListProps { chapters: readonly ExplainerChapter[]; language?: string; current: number; pick(index: number): void }

/** Keeps the current entry in view inside its own panel. The page never moves, nor does a list someone is using. */
function useInView<T extends HTMLElement>(current: number): RefObject<T | null> {
	const list = useRef<T>(null);
	useEffect(() => {
		const panel = list.current?.closest<HTMLElement>(".cx-panel");
		const entry = list.current?.querySelector<HTMLElement>("[aria-current]");
		if (!panel || !entry || panel.matches(":hover, :focus-within")) return;
		const above = entry.getBoundingClientRect().top - panel.getBoundingClientRect().top;
		const below = entry.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom;
		if (above < 0) panel.scrollTop += above;
		else if (below > 0) panel.scrollTop += Math.min(below, above);
	}, [current]);
	return list;
}

const Chapters = memo(function Chapters({ chapters, language, current, pick, fill }: ListProps & { fill: boolean }) {
	const list = useInView<HTMLOListElement>(current);
	return <>
		<ol ref={list} className="cx-chapters">{chapters.map((chapter, index) => <li key={chapter.id}>
			<button type="button" aria-current={index === current ? "step" : undefined} onClick={() => pick(index)}>
				<span className="cx-n">{index + 1}</span>
				<span className="cx-name"><b lang={language}><CodeSpans text={chapter.title} /></b>
					{chapter.path && <small title={chapter.path}><bdi>{chapter.path.slice(chapter.path.lastIndexOf("/") + 1)}</bdi>, {chapter.startLine === chapter.endLine ? `line ${chapter.startLine}` : `lines ${chapter.startLine} to ${chapter.endLine}`}{chapter.revision && ", before the change"}</small>}</span>
				<time>{clock(chapter.start)}</time>
			</button>
		</li>)}</ol>
		<p className="cx-keys"><Kbd>Space</Kbd> plays, <Kbd>←</Kbd> <Kbd>→</Kbd> move 5 seconds, <Kbd>P</Kbd> <Kbd>N</Kbd> change chapter, <Kbd>C</Kbd> shows captions{fill && <>, <Kbd>F</Kbd> fills the screen</>}.</p>
	</>;
});

const Transcript = memo(function Transcript({ chapters, language, current, pick }: ListProps) {
	const list = useInView<HTMLDivElement>(current);
	return <div ref={list} className="cx-transcript" lang={language}>{chapters.map((chapter, index) => <section key={chapter.id} aria-current={index === current ? "step" : undefined}>
		<h4><button type="button" onClick={() => pick(index)}><CodeSpans text={chapter.title} /> <time>{clock(chapter.start)}</time></button></h4>
		<p><CodeSpans text={chapter.narration} /></p>
	</section>)}</div>;
});
