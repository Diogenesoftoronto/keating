import { useEffect, useRef, useState, type CSSProperties } from "react";
import { currentBotLook, isStockLook, type CurrentBotLook } from "../keating/habits/bot-look";
import { companionTiming, type CompanionSprite } from "./companion/timing";
import { PixelScreen, type FaceProgram } from "./companion/PixelScreen";
import { loadSprite, openWardrobe, readySprite, type Sprite } from "./companion/sprites";
import { useBotLook } from "./companion/use-bot-look";
import "./keating-bot.css";

export const KEATING_BOT_CHAT_STATES = ["idle", "listening", "thinking", "speaking", "success", "waving", "loading"] as const;
export const KEATING_BOT_ACTIVITY_STATES = ["walking", "sitting", "flipping", "reading", "music", "science", "maths", "coding", "chemistry", "biology", "physics", "astronomy", "palaeontology", "electronics", "mycology", "lotus", "connecting", "understanding"] as const;
/** Scenes that narrate first contact: meeting, being heard, bringing things in, and settling. */
export const KEATING_BOT_ONBOARDING_STATES = ["greeting", "listening-voice", "importing", "sorting", "settled"] as const;
export const KEATING_BOT_COMPANION_STATES = Object.keys(companionTiming) as CompanionSprite[];
export type KeatingBotState = typeof KEATING_BOT_CHAT_STATES[number] | typeof KEATING_BOT_ACTIVITY_STATES[number] | typeof KEATING_BOT_ONBOARDING_STATES[number] | CompanionSprite;

// Only opt into a head crop when it exists and preserves the authored gesture.
const HEAD_STATES: ReadonlySet<string> = new Set([
  ...KEATING_BOT_CHAT_STATES, "sitting", "reading", "music", "science", "maths", "coding",
  "chemistry", "biology", "physics", "astronomy", "palaeontology", "electronics", "mycology",
]);

/** Whole-body movement must stay in view even in a compact head placement. */
export function keatingBotSpriteVariant(variant: "head" | "body", state: KeatingBotState): "head" | "body" {
	return HEAD_STATES.has(state) ? variant : "body";
}

export interface KeatingBotProps {
	variant?: "head" | "body";
	state?: KeatingBotState;
	size?: number;
	/** Pass an empty label when nearby text already conveys the state. */
	label?: string;
	animated?: boolean;
	/** Zero-based frame for inspection. Supplying it freezes both sprite and motion. */
	frame?: number;
	screen?: FaceProgram;
	/** What he wears. The learner's own look, unless a surface has a reason to show another. */
	look?: CurrentBotLook;
}

/** Eight row-major authored poses in a four-column, two-row atlas. */
export function keatingBotFramePosition(frame: number): { x: string; y: string } {
	const selected = Math.min(7, Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0));
	return { x: `${selected % 4 / 3 * 100}%`, y: `${Math.floor(selected / 4) * 100}%` };
}
const FALLBACK_URL = "/brand/mascot-head-v2.avif";
export function preloadCompanionDragSprites() {
  for (const name of ["held", "falling", "landing", "wall-climb", "climbing"]) void loadSprite(`body-${name}`, currentBotLook());
}

/** An animated atlas, with no React work between animation frames. */
export function KeatingBot({ variant = "head", state = "idle", size = 64, label = `Keatingbot · ${state}`, animated = true, frame, screen, look: outfit }: KeatingBotProps) {
	const host = useRef<HTMLSpanElement>(null);
	const own = useBotLook(), look = outfit ?? own;
	const [art, setArt] = useState<{ sheet: string; look: CurrentBotLook; sprite: Sprite | null }>();
	const [visible, setVisible] = useState(false);
	const [pageVisible, setPageVisible] = useState(true);
	const [fallbackFailed, setFallbackFailed] = useState(false);
	const selectedFrame = frame === undefined ? undefined : keatingBotFramePosition(frame);
	const spriteVariant = keatingBotSpriteVariant(variant, state);
	const sheet = `${spriteVariant}-${state}`;
	useEffect(() => {
		let mounted = true;
		void loadSprite(sheet, look).then(sprite => { if (mounted) setArt({ sheet, look, sprite }); });
		return () => { mounted = false; };
	}, [sheet, look]);
	// While a new outfit is made ready the last one goes on moving. Between poses he stands still in one he has already.
	const worn = readySprite(sheet, look) ?? (art?.sheet === sheet ? art.sprite ?? undefined : undefined);
	const standIn = worn ? undefined : openWardrobe()?.standIn(sheet, look), sprite = worn ?? standIn;
	useEffect(() => sprite && openWardrobe()?.holdSheet(sprite), [sprite]);
	const undressed = !sprite && !isStockLook(look) && art?.sheet !== sheet;
	useEffect(() => {
		function updateVisibility() { setPageVisible(document.visibilityState !== "hidden"); }
		updateVisibility();
		document.addEventListener("visibilitychange", updateVisibility);
		const element = host.current;
		const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(entries => {
			setVisible(entries.some(entry => entry.isIntersecting));
		});
		if (element && observer) observer.observe(element);
		else setVisible(true);
		return () => { observer?.disconnect(); document.removeEventListener("visibilitychange", updateVisibility); };
	}, []);
	const cadence = Object.hasOwn(companionTiming, state) ? companionTiming[state as CompanionSprite] : undefined;
	const face = screen && (state === "blank-idle" || state === "blank-sitting");
	const dimension = Number.isFinite(size) && size > 0 ? size : 64;
	return <span
		ref={host}
		className="keating-bot"
		role={label ? "img" : undefined}
		aria-label={label || undefined}
		aria-hidden={label ? undefined : true}
		data-state={state}
		data-cadence={Boolean(cadence)}
		data-screen={Boolean(face)}
		data-variant={variant}
		data-frozen={selectedFrame !== undefined}
		data-animated={animated}
		data-paused={!visible || !pageVisible}
		data-changing={Boolean(standIn)}
		style={{ "--bot-period": cadence && `${8 / cadence[0]}s`, "--bot-repeat": cadence && (cadence[1] || "infinite"), "--keating-bot-size": `${dimension}px`, "--keating-bot-frame-x": selectedFrame?.x, "--keating-bot-frame-y": selectedFrame?.y } as CSSProperties}
	>
		{sprite ? <span key={`${variant}:${state}`} className="keating-bot__motion" aria-hidden="true"><span className="keating-bot__sprite" style={{ backgroundImage: `url("${sprite.url}")`, "--keating-bot-headroom": sprite.headroom || undefined } as CSSProperties} />{face && !standIn && <PixelScreen state={state} program={screen} active={animated && visible && pageVisible && frame === undefined} frame={frame} live={look.face === "face:classic" ? undefined : openWardrobe()?.liveFace(look.face)} />}</span>
			: !undressed && !fallbackFailed && <img className="keating-bot__fallback" src={state === "lotus" ? "/brand/mascot-lotus.avif" : spriteVariant === "body" ? "/brand/mascot-full.avif" : FALLBACK_URL} alt="" aria-hidden="true" draggable={false} onError={() => setFallbackFailed(true)} />}
	</span>;
}
