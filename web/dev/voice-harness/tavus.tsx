/**
 * Mounts the production Tavus surface against the local Daily stand-in, so the
 * remote audio element, camera permission handling and mute can be measured in
 * a real browser. Development only; see fake-daily.ts.
 */
import { useCallback, useState } from "react";
import ReactDOM from "react-dom/client";
import "../../src/base.css";
import "../../styled-system/styles.css";
import "../../src/components/keating-kit.css";
import "../../src/learner-accessibility.css";
import "../../src/keating-type.css";
import { initThemeSync } from "../../src/theme-sync";
import TavusConversationSurface, { type TavusConversationControls } from "../../src/components/live/TavusConversationSurface";
import { enableSpeechOutput, getSpeechOutputState, subscribeSpeechOutput } from "../../src/keating/speech";
import { useSyncExternalStore } from "react";

if (!import.meta.env.VOICE_HARNESS) {
	document.body.textContent = "Open this page through web/dev/voice-harness/run.sh.";
	throw new Error("The voice harness refuses to run outside its own dev server.");
}

initThemeSync();
declare global { interface Window { __voiceTavus?: TavusConversationControls | null; __voiceEvents?: unknown[] } }

function Harness() {
	const [started, setStarted] = useState(false);
	const output = useSyncExternalStore(subscribeSpeechOutput, getSpeechOutputState, getSpeechOutputState);
	const onControls = useCallback((controls: TavusConversationControls | null) => { window.__voiceTavus = controls; }, []);
	return <main className="lv-session" style={{ padding: "1rem", height: "100vh" }}>
		{!started
			? <button type="button" onClick={() => setStarted(true)}>Join</button>
			: <>
				{output.blocked && <div role="alert" className="lv-sound"><p>Keating's voice is blocked.</p>
					<button type="button" onClick={() => void enableSpeechOutput()}>Tap to enable sound</button></div>}
				<div style={{ height: "24rem", position: "relative" }}>
					<TavusConversationSurface url="https://voice.invalid/room" title="Tavus harness" connect
						onEvent={(event) => { (window.__voiceEvents ??= []).push(event); }} onControlsChange={onControls} />
				</div>
			</>}
	</main>;
}
ReactDOM.createRoot(document.getElementById("root")!).render(<Harness />);
