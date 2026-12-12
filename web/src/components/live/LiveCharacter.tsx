import { lazy, Suspense, useEffect, useState } from "react";

import { useMotionAllowed } from "../../design-system/motion";
import type { LiveBoardKind } from "../../keating/live-board";
import {
	liveSpriteFor,
	parseRigManifest,
	rigManifestIsPlaceholder,
	type KeatingBotRigManifest,
	type LiveAttention,
	type LiveCharacterState,
	type LiveLevels,
} from "../../keating/live-character";
import { KeatingBot } from "../KeatingBot";

const LiveBotRig = lazy(() => import("./LiveBotRig"));

/** Where a rigged Keating Bot is looked for. Replace the placeholder `manifest.json` here, add its GLB, and the stage uses them. */
export const KEATING_BOT_RIG_MANIFEST = "/models/keating-bot/manifest.json";
/** The stand-in rig built by `web/scripts/build-keating-bot-blockout.mjs`, for trying the 3D stage before the model exists. */
export const KEATING_BOT_BLOCKOUT_MANIFEST = "/models/keating-bot/blockout.manifest.json";
/**
 * A first generated model, to see the real character in the room: the mascot through Meshy 7.5, rigged by
 * Meshy Rigging, with a blank screen added for the face. A trial, not the final model: docs/live-stage/3d-trial.md.
 */
export const KEATING_BOT_TRIAL_MANIFEST = "/models/keating-bot/meshy-trial.manifest.json";
/** `localStorage` key: "sprite" keeps the stop-motion bot, "blockout" tries the stand-in rig, "trial" the generated model. */
export const LIVE_BOT_PREFERENCE_KEY = "keating:live-bot";

/** "auto" uses the rigged model when one is installed; "sprite" never loads 3D; a URL names a manifest to use. */
export type LiveCharacterSource = "auto" | "sprite" | { manifestUrl: string };

export interface LiveCharacterProps {
	state: LiveCharacterState;
	attention: LiveAttention;
	/** The kind of card that just went up, so the sprite can hold the right prop. */
	card?: LiveBoardKind;
	source?: LiveCharacterSource;
	readLevels: () => LiveLevels;
}

interface LoadedRig { manifest: KeatingBotRigManifest; baseUrl: string }

const rigs = new Map<string, Promise<LoadedRig | null>>();

/** Fetch and check a manifest once per page. Anything short of a valid manifest means "no model". */
export function loadRigManifest(url: string): Promise<LoadedRig | null> {
	let pending = rigs.get(url);
	if (!pending) {
		pending = (async () => {
			try {
				const response = await fetch(url, { headers: { Accept: "application/json" } });
				if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return null;
				const value: unknown = await response.json();
				if (rigManifestIsPlaceholder(value)) return null;
				const parsed = parseRigManifest(value);
				if ("error" in parsed) {
					console.warn(`[keating:live] ${url} was ignored. ${parsed.error}`);
					return null;
				}
				return { manifest: parsed.manifest, baseUrl: url.slice(0, url.lastIndexOf("/") + 1) };
			} catch {
				return null;
			}
		})();
		rigs.set(url, pending);
	}
	return pending;
}

function webglAvailable(): boolean {
	try {
		const canvas = document.createElement("canvas");
		return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
	} catch {
		return false;
	}
}

function manifestUrlFor(source: LiveCharacterSource): string | null {
	if (source === "sprite") return null;
	if (typeof source === "object") return source.manifestUrl;
	let preference: string | null = null;
	try { preference = window.localStorage.getItem(LIVE_BOT_PREFERENCE_KEY); } catch { /* storage is optional */ }
	if (preference === "sprite") return null;
	if (preference === "blockout") return KEATING_BOT_BLOCKOUT_MANIFEST;
	return preference === "trial" ? KEATING_BOT_TRIAL_MANIFEST : KEATING_BOT_RIG_MANIFEST;
}

/**
 * Keating Bot on the stage.
 *
 * The stop-motion sprite is always there first, so the bot is on screen the
 * moment the call opens. If a rigged model is installed and WebGL works, the
 * model loads behind it and takes over once its first frame is drawn; if
 * anything about the model fails, the sprite simply stays.
 */
export default function LiveCharacter({ state, attention, card, source = "auto", readLevels }: LiveCharacterProps) {
	const motion = useMotionAllowed();
	const [rig, setRig] = useState<LoadedRig | null>(null);
	const [rigReady, setRigReady] = useState(false);

	useEffect(() => {
		let current = true;
		setRig(null);
		setRigReady(false);
		const url = manifestUrlFor(source);
		if (!url || !webglAvailable()) return;
		void loadRigManifest(url).then((loaded) => { if (current) setRig(loaded); });
		return () => { current = false; };
	}, [typeof source === "object" ? source.manifestUrl : source]);

	return <div className="lv-character" data-state={state} data-attention={attention} data-renderer={rig && rigReady ? "rig" : "sprite"}>
		<span className="lv-character-shadow" aria-hidden="true"/>
		<span className="lv-character-sprite" aria-hidden="true">
			<KeatingBot variant="body" state={liveSpriteFor(state, card)} size={256} animated={motion} label=""/>
		</span>
		{rig && <Suspense fallback={null}>
			<LiveBotRig manifest={rig.manifest} baseUrl={rig.baseUrl} card={card} state={state} attention={attention} motion={motion} readLevels={readLevels}
				onReady={() => setRigReady(true)}
				onUnavailable={(reason) => { console.warn(`[keating:live] The rigged Keating Bot could not be shown. ${reason}`); setRig(null); setRigReady(false); }}/>
		</Suspense>}
	</div>;
}
