// Drive the live voice harness in real Chromium and assert what a learner would
// see and what reaches the speaker. No network leaves localhost, no credits.
//
//   dev/voice-harness/run.sh [scenario ...]
//
// It refuses to start outside a loopback-only network namespace (run.sh makes
// one) or against a VOICE_BASE that is not this machine.
//
// Scenarios: click, autostart (no user gesture at all), autostart-held (a browser
// that holds the playback context until a tap), slow-mic (the permission answer
// takes 3 s), captions-only, provider-closes and network-drops (mid-sentence), and
// for the video surface (local Daily stand-in):
// tavus-grant, tavus-deny-camera.
//
// The page records its own samples: every Playwright evaluate counts as a user
// gesture, which would unlock audio and hide exactly the failures looked for.
//
// VOICE_BASE, VOICE_OUT, VOICE_CHROME (browser binary), VOICE_PLAYWRIGHT (a directory whose
// node_modules has playwright), VOICE_AUTOPLAY (--autoplay-policy value),
// VOICE_REPORT=1 records without asserting (for a "before" run).
// VOICE_CAPTURE=script-processor hides AudioWorklet so microphone capture takes
// the app's ScriptProcessor fallback, for a browser whose worklets never load.
// The worklet path is then NOT exercised, and the output says so.
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { couldLeaveThisMachine } from "./isolation.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const BASE = process.env.VOICE_BASE ?? "http://127.0.0.1:5199";
const OUT = process.env.VOICE_OUT ?? "/tmp/voice-evidence";
const scenarios = process.argv.slice(2).length ? process.argv.slice(2) : ["click", "autostart", "autostart-held", "slow-mic", "captions-only", "provider-closes", "network-drops", "tavus-grant", "tavus-deny-camera"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const refuse = (why) => { console.error(`refusing to run: ${why}`); process.exit(2); };
const target = new URL(BASE);
if (target.protocol !== "http:" || !LOOPBACK.includes(target.hostname) || target.username || target.password) refuse(`VOICE_BASE must be a loopback http address, not ${BASE}`);
if (couldLeaveThisMachine()) refuse("this network can reach further than this machine; use dev/voice-harness/run.sh");
// Loaded only once the guards have passed.
const { chromium } = createRequire(path.join(process.env.VOICE_PLAYWRIGHT ?? path.resolve(here, "../../../spikes/flue-host"), "package.json"))("playwright");
const SCRIPT_PROCESSOR = process.env.VOICE_CAPTURE === "script-processor";
// Fail closed in the browser too: no proxy, and no name but loopback resolves.
const CAPTURE_GRACE_MS = SCRIPT_PROCESSOR ? 0 : 6000;
const BROWSER_ARGS = ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"];
const local = (path) => fetch(`${BASE}${path}`, { redirect: "error" });
fs.mkdirSync(OUT, { recursive: true });

/** Runs in the page before the app: instruments only. main.tsx seeds the fixture account. */
function instrument({ holdPlayback, scriptProcessor, micDelayMs }) {
	if (scriptProcessor) Object.defineProperty(BaseAudioContext.prototype, "audioWorklet", { configurable: true, get: () => undefined });

	const start = performance.now();
	const getUserMedia = [];
	const media = navigator.mediaDevices;
	const original = media.getUserMedia.bind(media);
	media.getUserMedia = async (constraints) => {
		getUserMedia.push(JSON.parse(JSON.stringify(constraints ?? {})));
		if (micDelayMs) await new Promise((resolve) => setTimeout(resolve, micDelayMs));
		const stream = await original(constraints);
		window.__micGrantedMs ??= Math.round(performance.now() - start);
		return stream;
	};
	// Which capture path really ran, rather than which one was meant to.
	const scriptNode = BaseAudioContext.prototype.createScriptProcessor;
	const capturing = (path) => { window.__capturePath = path; window.__captureStartedMs ??= Math.round(performance.now() - start); };
	BaseAudioContext.prototype.createScriptProcessor = function (...args) { capturing("ScriptProcessor"); return scriptNode.apply(this, args); };
	const Worklet = window.AudioWorkletNode;
	window.AudioWorkletNode = class extends Worklet { constructor(...args) { super(...args); capturing("AudioWorklet"); } };

	if (holdPlayback) {
		// Only the default-rate output context is held; 24 kHz capture is left alone.
		const Native = window.AudioContext;
		window.AudioContext = class extends Native {
			constructor(options) {
				super(options);
				if (!options?.sampleRate) { this.held = true; void this.suspend(); }
			}
			resume() {
				if (this.held && !navigator.userActivation.isActive) return new Promise(() => {});
				this.held = false;
				return super.resume();
			}
		};
	}

	// Tap everything that reaches a destination, to see whether it is silent.
	const taps = [];
	const connect = AudioNode.prototype.connect;
	AudioNode.prototype.connect = function (destination, ...rest) {
		const result = connect.call(this, destination, ...rest);
		if (destination instanceof AudioDestinationNode) {
			const context = this.context;
			let tap = taps.find((entry) => entry.context === context);
			if (!tap) { tap = { context, analyser: context.createAnalyser(), signal: false }; taps.push(tap); }
			connect.call(this, tap.analyser);
		}
		return result;
	};

	const buffer = new Float32Array(2048);
	window.__samples = [];
	window.__getUserMedia = getUserMedia;
	setInterval(() => {
		for (const tap of taps) {
			tap.analyser.getFloatTimeDomainData(buffer);
			tap.now = tap.context.state === "running" && buffer.some((v) => Math.abs(v) > 0.01);
			tap.signal ||= tap.now;
		}
		const query = (selector) => document.querySelector(selector);
		if (!query(".lv-stage")) return;
		window.__samples.push({
			ms: Math.round(performance.now() - start),
			label: query(".lv-speaker")?.textContent?.replace("Keating · ", "") ?? null,
			banner: Boolean(query(".lv-sound")),
			notice: query(".lv-failure strong")?.textContent ?? null,
			contexts: taps.map((tap) => tap.context.state),
			signal: taps.some((tap) => tap.signal),
			signalNow: taps.some((tap) => tap.now),
			bot: query(".lv-visualizer .keating-bot")?.getAttribute("data-state") ?? null,
			activated: navigator.userActivation.hasBeenActive,
			captions: [...document.querySelectorAll(".lv-utterance")].map((node) => node.textContent),
		});
	}, 100);
}

async function run(scenario) {
	const drops = scenario === "provider-closes" || scenario === "network-drops";
	await local(`/__voice/scenario?name=${scenario === "captions-only" || drops ? scenario : "reply"}`);
	const autostart = scenario.startsWith("autostart");
	const policy = process.env.VOICE_AUTOPLAY;
	const browser = await chromium.launch({
		executablePath: process.env.VOICE_CHROME || undefined,
		args: [...BROWSER_ARGS, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", ...(policy ? [`--autoplay-policy=${policy}`] : [])],
	});
	try {
		const context = await browser.newContext({ viewport: { width: 900, height: 900 }, colorScheme: process.env.VOICE_SCHEME ?? "light" });
		await context.addInitScript(instrument, { holdPlayback: scenario === "autostart-held", scriptProcessor: SCRIPT_PROCESSOR, micDelayMs: scenario === "slow-mic" ? 3000 : 0 });
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.route((url) => url.protocol.startsWith("http") && !LOOPBACK.includes(url.hostname), (route) => route.abort());
		await page.goto(`${BASE}/dev/voice-harness/index.html${autostart ? "?autostart=1" : ""}`, { timeout: 120_000 });
		if (!autostart) await page.getByRole("button", { name: "Start a live conversation" }).click({ timeout: 120_000 });
		const shot = (name) => page.screenshot({ path: `${OUT}/${scenario}-${name}.png` });
		// Without a click, nothing may touch the page until the reply has arrived:
		// screenshots and locator queries count as user gestures too.
		const pictured = async (ms, name) => { await sleep(ms); if (!autostart) await shot(name); };
		// Where the worklet never loads, capture waits out its 5 s fallback first.
		await sleep(CAPTURE_GRACE_MS + (scenario === "slow-mic" ? 3000 : 0));
		await pictured(2000, "1-listening");
		await pictured(2500, "2-thinking");
		await pictured(1600, "3-speaking");
		if (autostart) await sleep(1500);
		let tapped = false;
		if (scenario === "autostart-held") {
			const button = page.getByRole("button", { name: "Tap to enable sound" });
			if (await button.isVisible()) { await shot("4-blocked"); await button.click(); tapped = true; await sleep(700); await shot("5-after-tap"); }
		}
		await sleep(3500);
		let afterEnd = null;
		if (drops) {
			await shot("4-disconnected");
			const read = () => page.evaluate(() => ({
				label: document.querySelector(".lv-speaker")?.textContent?.replace("Keating · ", "") ?? null,
				clock: document.querySelector(".lv-clock")?.textContent ?? null,
				mic: document.querySelector('[aria-label="Mute your microphone"]')?.disabled ?? null,
				captions: [...document.querySelectorAll(".lv-utterance")].map((node) => node.textContent),
			}));
			const first = await read();
			await sleep(2500);
			const second = await read();
			await page.getByRole("button", { name: "End" }).click();
			await sleep(1500);
			afterEnd = { first, second, saved: await page.evaluate(() => window.__voiceEnded ?? null) };
		}
		const samples = await page.evaluate(() => window.__samples);
		const getUserMedia = await page.evaluate(() => window.__getUserMedia);
		const mic = await page.evaluate(() => ({ grantedMs: window.__micGrantedMs ?? null, startedMs: window.__captureStartedMs ?? null, path: window.__capturePath ?? "none" }));
		const trace = await (await local("/__voice/trace")).json();
		return { samples, getUserMedia, mic, trace, tapped, errors, afterEnd };
	} finally {
		await browser.close();
	}
}

/** The video surface: is the replica audible, and does a refused camera leave the call usable? */
async function runTavus(scenario) {
	const deny = scenario === "tavus-deny-camera";
	const browser = await chromium.launch({
		executablePath: process.env.VOICE_CHROME || undefined,
		// With no auto-accept UI, only the permissions granted below succeed.
		args: [...BROWSER_ARGS, "--use-fake-device-for-media-stream"],
	});
	try {
		const context = await browser.newContext({ viewport: { width: 900, height: 700 }, permissions: deny ? ["microphone"] : ["microphone", "camera"] });
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await page.route((url) => url.protocol.startsWith("http") && !LOOPBACK.includes(url.hostname), (route) => route.abort());
		await page.goto(`${BASE}/dev/voice-harness/tavus.html`, { timeout: 120_000 });
		await page.getByRole("button", { name: "Join" }).click({ timeout: 120_000 });
		await sleep(4000);
		const read = () => page.evaluate(() => ({
			text: document.querySelector("main")?.innerText ?? "",
			cameraOn: window.__voiceTavus?.cameraOn ?? null,
			microphoneOn: window.__voiceTavus?.microphoneOn ?? null,
			blocked: Boolean(document.querySelector(".lv-sound")),
			audio: [...document.querySelectorAll("audio")].map((el) => ({ paused: el.paused, muted: el.muted, volume: el.volume, time: el.currentTime })),
			events: window.__voiceEvents ?? [],
			daily: window.__voiceDaily?.events ?? [],
		}));
		const first = await read();
		await sleep(1000);
		const second = await read();
		await page.screenshot({ path: `${OUT}/${scenario}.png` });
		const checks = {
			"no page errors": errors.length === 0,
			"replica audio element is playing, unmuted": second.audio.some((a) => !a.paused && !a.muted && a.volume > 0) && second.audio[0].time > first.audio[0]?.time,
			"call was not marked failed": !second.events.some((event) => event?.event_type === "keating.embed_error"),
			"microphone stayed on": second.microphoneOn === true,
			"no sound-blocked button": !second.blocked,
			...(deny ? {
				"the stand-in reported a camera error": second.daily.includes("camera-error:permissions"),
				"camera reported off": second.cameraOn === false,
				"the learner is told the camera is off": /camera is off/i.test(second.text),
			} : { "camera on": second.cameraOn === true }),
		};
		return { first, second, errors, checks };
	} finally {
		await browser.close();
	}
}

/** The label sequence with repeats removed. */
const sequence = (samples) => samples.map((s) => s.label).filter((label, i, all) => label && label !== all[i - 1]);

const autostart = (scenario) => scenario.startsWith("autostart");

function expectations(scenario, { samples, getUserMedia, mic, trace, tapped, errors, afterEnd }) {
	const labels = sequence(samples);
	const last = samples.at(-1);
	const checks = {
		"the session started": trace.includes("in:session.start"),
		"microphone audio reached the gateway": trace.includes("in:session.input_audio.append"),
		"never said listening before capture started": mic.startedMs !== null && !samples.some((s) => s.label === "listening" && s.ms < mic.startedMs),
		"no page errors": errors.length === 0,
		"only the microphone was requested": getUserMedia.length > 0 && getUserMedia.every((c) => !c.video),
	};
	if (afterEnd) {
		return Object.assign(checks, {
			"says not connected": afterEnd.second.label === "not connected" && /Disconnected/.test(afterEnd.second.clock),
			"the clock stopped": afterEnd.first.clock === afterEnd.second.clock,
			"the microphone button is disabled": afterEnd.second.mic === true,
			"the unfinished caption stayed": afterEnd.second.captions.length === 1 && afterEnd.second.captions[0].includes("What is a"),
			"End saved it": JSON.stringify(afterEnd.saved ?? "").includes("What is a"),
		});
	}
	checks["exactly one learner caption and one Keating caption"] = last?.captions.length === 2;
	checks["thinking was shown between listening and the reply"] = labels.includes("thinking") && labels.indexOf("thinking") > labels.indexOf("listening");
	if (scenario === "slow-mic") checks["said connecting while the permission answer was pending"] = samples.some((s) => s.label === "connecting" && s.ms > 1000 && s.ms < mic.grantedMs);
	if (autostart(scenario)) checks["no user gesture while the reply arrived"] = !samples.some((s) => s.activated && s.captions.length < 2);
	if (scenario === "captions-only") {
		checks["the missing voice is reported"] = samples.some((s) => s.notice === "Keating's voice did not arrive");
		checks["never claims to be speaking"] = !labels.includes("speaking");
		return checks;
	}
	checks["sound reached the speaker"] = Boolean(last?.signal);
	checks["never says speaking while the context is not running"] = !samples.some((s) => s.label === "speaking" && s.contexts.some((c) => c !== "running"));
	if (scenario === "autostart-held") {
		checks["offered tap to enable sound, and it was tapped"] = tapped;
		checks["said sound is off"] = labels.includes("sound is off");
		checks["the button went away"] = last?.banner === false;
	} else {
		checks["showed speaking"] = labels.includes("speaking");
		checks["no sound-blocked button"] = !samples.some((s) => s.banner);
	}
	return checks;
}

let failed = 0;
console.log(SCRIPT_PROCESSOR
	? "capture: ScriptProcessor fallback (AudioWorklet hidden). The worklet path is NOT exercised."
	: "capture: as shipped (AudioWorklet, with the app's own fallback); the path used is printed per scenario");
// A browser that thinks it is offline takes the app's offline paths, so say which it is.
{
	const probe = await chromium.launch({ executablePath: process.env.VOICE_CHROME || undefined, args: BROWSER_ARGS });
	const online = await (await probe.newPage()).evaluate(() => navigator.onLine);
	await probe.close();
	console.log(`navigator.onLine ${online}`);
	if (!online) refuse("the browser reports itself offline; run.sh adds the interface that prevents this");
}
for (const scenario of scenarios) {
	if (scenario.startsWith("tavus")) {
		const result = await runTavus(scenario);
		fs.writeFileSync(`${OUT}/${scenario}.json`, JSON.stringify(result, null, 1));
		console.log(`\n== ${scenario}\n  ${JSON.stringify(result.second).slice(0, 500)}`);
		for (const [name, passed] of Object.entries(result.checks)) {
			console.log(`  ${passed ? "ok  " : "FAIL"} ${name}`);
			if (!passed) failed += 1;
		}
		continue;
	}
	const result = await run(scenario);
	const checks = expectations(scenario, result);
	fs.writeFileSync(`${OUT}/${scenario}.json`, JSON.stringify({ ...result, checks }, null, 1));
	let previous = "";
	console.log(`\n== ${scenario}${process.env.VOICE_AUTOPLAY ? ` (${process.env.VOICE_AUTOPLAY})` : ""}`);
	console.log(`  microphone granted at ${result.mic.grantedMs} ms, capture started at ${result.mic.startedMs} ms; capture path used: ${result.mic.path}`);
	for (const s of result.samples) {
		const state = `${s.label} | button=${s.banner} | context=${s.contexts.join(",") || "none"} | heard=${s.signal} | gesture=${s.activated}`;
		if (state !== previous) { console.log(`  ${String(s.ms).padStart(6)} ${state}`); previous = state; }
	}
	for (const [name, passed] of Object.entries(checks)) {
		console.log(`  ${passed ? "ok  " : "FAIL"} ${name}`);
		if (!passed) failed += 1;
	}
}
process.exit(failed && !process.env.VOICE_REPORT ? 1 : 0);
