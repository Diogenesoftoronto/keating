/**
 * Browser harness for the live voice surface.
 *
 * Mounts the production `useLiveSession` hook and `LiveConversation` surface
 * exactly as the chat composer's overlay does, so Playwright can drive the real
 * provider code with scripted server events and instrumented audio, and no paid
 * session. Development only: nothing imports this file and it is not part of any
 * build entry.
 *
 * Query: `prime=0` skips the user-gesture audio unlock the production click
 * handlers perform; `autostart=1` opens the session on load with no click at
 * all, so the browser's default autoplay policy sees no user activation.
 */
import { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/base.css";
import "../../styled-system/styles.css";
import "../../src/components/keating-kit.css";
import "../../src/learner-accessibility.css";
import "../../src/keating-type.css";
import { initThemeSync } from "../../src/theme-sync";
import LiveConversation from "../../src/components/live/LiveConversation";
import { useLiveSession } from "../../src/components/live/use-live-session";
import { primeSpeechAudio } from "../../src/keating/speech";

// The app's dev server can serve this file too, and there it would overwrite a
// developer's real session and open a real, paid one.
if (!import.meta.env.VOICE_HARNESS) {
	document.body.textContent = "Open this page through web/dev/voice-harness/run.sh.";
	throw new Error("The voice harness refuses to run outside its own dev server.");
}

initThemeSync();

// A fixture account and provider, so a clean browser profile can run this by
// hand. Only on this machine's own addresses; the issuer resolves nowhere.
if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
	localStorage.setItem("keating.notorganic.session", JSON.stringify({
		accessToken: "at-test", expiresAt: Date.now() + 3600e3, scope: "openid realtime:connect", id: "acct-test",
		refreshToken: "rt-test", refreshExpiresAt: Date.now() + 86400e3,
	}));
	localStorage.setItem("keating:web:speech", JSON.stringify({
		enabled: true, providerId: "gpt-live", model: "gpt-live-1", voiceName: "marin", customModels: [],
		microphoneEnabled: true, videoEnabled: false, videoSource: "camera", frameIntervalMs: 1000, reasoningEffort: "medium",
	}));
}

declare global { interface Window { __voice?: ReturnType<typeof useLiveSession>; __voiceEnded?: unknown } }

function Session({ onClose }: { onClose: () => void }) {
	const session = useLiveSession({ onConversationComplete: (turns) => { window.__voiceEnded = turns; } });
	useEffect(() => { window.__voice = session; });
	useEffect(() => { if (session.phase === "ended") onClose(); }, [session.phase, onClose]);
	return <div role="dialog" aria-modal="true" aria-label="Live voice conversation" className="lv-overlay">
		<LiveConversation session={session} onClose={session.end} />
	</div>;
}

function Harness() {
	const params = new URLSearchParams(location.search);
	const [open, setOpen] = useState(params.get("autostart") === "1");
	return open
		? <Session onClose={() => setOpen(false)} />
		: <main style={{ padding: "2rem" }}>
			<button type="button" aria-label="Start a live conversation" onClick={() => {
				// The same unlock the production click handlers perform.
				if (params.get("prime") !== "0") void primeSpeechAudio().catch(() => {});
				setOpen(true);
			}}>Start a live conversation</button>
		</main>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Harness />);
