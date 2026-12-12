/**
 * The frame the live call opens in.
 *
 * It covers the app, opens out of the button that started the call and closes
 * back into it. The call inside decides when it has ended; this waits for the
 * bot's goodbye, plays the closing, then tells its owner it is gone. Kept apart
 * from the session so the transition can be shown and tested without a call.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { motionAllowed } from "../../design-system/motion";
import { LIVE_MOMENT_MS } from "../../keating/live-character";

/** How long the room takes to close, in milliseconds. Matches `lv-close` in live.css. */
export const LIVE_ROOM_CLOSE_MS = 360;

export interface LiveRoomOrigin { x: number; y: number }

export interface LiveRoomProps {
	/** The point on screen the room opens out of and closes back into. Omitted: the middle of the bottom edge. */
	origin?: LiveRoomOrigin | null;
	/** The call is over. The room stays for the goodbye, then closes. */
	ended: boolean;
	/** Called once, when the room has finished closing. */
	onClosed: () => void;
	children: ReactNode;
}

/**
 * How far the opening circle has to grow to cover a window from a point in it:
 * the distance to the farthest corner. Growing exactly that far, and no
 * further, is what keeps the opening visible for its whole length.
 */
export function liveRoomReach(origin: LiveRoomOrigin, width: number, height: number): number {
	return Math.ceil(Math.hypot(Math.max(origin.x, width - origin.x), Math.max(origin.y, height - origin.y)));
}

export default function LiveRoom({ origin, ended, onClosed, children }: LiveRoomProps) {
	const [closing, setClosing] = useState(false);
	const roomRef = useRef<HTMLDivElement>(null);
	const closedRef = useRef(onClosed);
	closedRef.current = onClosed;

	// The room is a dialog: the keyboard comes in with it and goes back to the
	// button afterwards, so a second press of Enter cannot start a second call.
	useEffect(() => {
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		roomRef.current?.focus({ preventScroll: true });
		return () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); };
	}, []);

	useEffect(() => {
		if (!ended) return;
		// Without motion there is no goodbye to wait for.
		if (!motionAllowed()) { closedRef.current(); return; }
		const shut = window.setTimeout(() => setClosing(true), LIVE_MOMENT_MS.leaving - LIVE_ROOM_CLOSE_MS);
		const done = window.setTimeout(() => closedRef.current(), LIVE_MOMENT_MS.leaving);
		return () => { window.clearTimeout(shut); window.clearTimeout(done); };
	}, [ended]);

	// Measured on every render, so a window resized during the call still closes cleanly.
	const style = origin && typeof window !== "undefined" ? {
		"--lv-ox": `${origin.x}px`,
		"--lv-oy": `${origin.y}px`,
		"--lv-or": `${liveRoomReach(origin, window.innerWidth, window.innerHeight)}px`,
	} as CSSProperties : undefined;

	return (
		<div
			ref={roomRef}
			role="dialog"
			aria-modal="true"
			aria-label="Live voice conversation"
			tabIndex={-1}
			className="lv-overlay"
			data-closing={closing ? "true" : undefined}
			style={style}
		>
			{children}
		</div>
	);
}
