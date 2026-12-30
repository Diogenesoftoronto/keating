/**
 * Keating's own page around one that a tutor wrote, for an app that draws no HTML itself: it opens in the learner's
 * browser, and can be kept as a file. What the tutor wrote runs in it as it does in the web app, in a frame without an
 * origin, and the same code builds and watches it.
 *
 * The policy of this page (see page.html) also holds in the frame, whose document is made here. It lets no address into
 * the frame, so what the tutor wrote cannot carry away what the learner types by leaving. The web app sees that only
 * when it has happened.
 */
import { buildHyperframesHtml } from "../../../web/src/components/animation-host.js";
import { withHyperframesBridge } from "../../../web/src/components/hyperframes-bridge.js";
import { buildInteractivePageDocument } from "../../../web/src/keating/interactive-page/document.js";
import { createGestureGate, createInteractivePageHost, randomChannelId } from "../../../web/src/keating/interactive-page/host.js";
import { INTERACTIVE_PAGE_LIMITS as LIMITS } from "../../../web/src/keating/interactive-page/protocol.js";
import { createInteractivePageStateStore } from "../../../web/src/keating/interactive-page/state-store.js";
import { readInteractivePageContext } from "../../../web/src/keating/interactive-page/theme.js";
import { interactiveShareText, type TutorPagePayload } from "../../../web/src/keating/interactive-page/tutor-page.js";

interface Animation {
	topic: string;
	summary?: string;
	body: string;
}

/** What the app writes into the page: one of the two, and how the learner likes it. */
interface Given {
	page?: TutorPagePayload;
	animation?: Animation;
	dark: boolean;
	/** Nothing should move by itself. */
	still: boolean;
}

const part = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const given = JSON.parse(part("page").textContent ?? "") as Given;

const context = readInteractivePageContext({
	isDark: () => given.dark,
	reducedMotion: () => given.still || matchMedia("(prefers-reduced-motion: reduce)").matches,
	readVariable: () => "",
});
document.documentElement.style.colorScheme = context.appearance;
for (const [name, value] of Object.entries(context.variables)) document.documentElement.style.setProperty(name, value);

let frame: HTMLIFrameElement | undefined;
let listen: (event: MessageEvent) => void = () => {};
let waiting: number | undefined;

const post = (message: object) => frame?.contentWindow?.postMessage(message, "*");

function trouble(what: string, description = "") {
	part("what").textContent = what;
	part("description").textContent = description;
	part("trouble").hidden = false;
}

/** The same, and what the tutor wrote is taken away. */
function stop(what: string, description?: string) {
	clearTimeout(waiting);
	frame = undefined;
	part("stage").replaceChildren();
	part("controls").hidden = true;
	trouble(what, description);
}

function show(source: string, title: string, description = "") {
	const address = URL.createObjectURL(new Blob([source], { type: "text/html;charset=utf-8" }));
	const shown = document.createElement("iframe");
	shown.title = title;
	shown.setAttribute("aria-description", description);
	shown.setAttribute("sandbox", "allow-scripts");
	shown.referrerPolicy = "no-referrer";
	shown.allow = "camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; payment 'none'; usb 'none'; serial 'none'; bluetooth 'none'";
	let isLoaded = false;
	shown.addEventListener("load", () => {
		if (isLoaded && shown === frame) stop("This page tried to leave its frame, so Keating stopped it.", description);
		isLoaded = true;
		URL.revokeObjectURL(address);
	});
	shown.src = address;
	frame = shown;
	part("stage").replaceChildren(shown);
}

/** What the learner did is kept for as long as the tab. A lasting store would show it to the next program on this port. */
const store = (() => {
	try {
		return createInteractivePageStateStore(sessionStorage);
	} catch {
		return createInteractivePageStateStore(null);
	}
})();

function startPage(page: TutorPagePayload) {
	const { id, title, description, purpose } = page;
	const channel = randomChannelId();
	const kept = store.load(id);
	const built = buildInteractivePageDocument({
		html: page.html, title, channel, context, libraries: page.libraries,
		state: kept.status === "restored" ? kept.state : null,
	});
	if (!built.ok) return stop(`This page could not be shown. ${built.message}`, description);
	let isReady = false;
	const crashed = (why: string) => {
		if (!isReady) stop(`This page did not start. ${why}`, description);
	};
	const host = createInteractivePageHost({
		channel,
		frameWindow: () => frame?.contentWindow,
		post,
		gate: createGestureGate({
			isFrameFocused: () => document.hasFocus() && document.activeElement === frame,
			hasRecentActivation: () => navigator.userActivation?.isActive === true,
		}),
		canShare: () => true,
		onReady() {
			isReady = true;
			clearTimeout(waiting);
			host.pushContext(context);
		},
		onHeight(height) {
			if (frame) frame.style.height = `${Math.min(LIMITS.maxInlineHeight, Math.max(LIMITS.minHeight, Math.ceil(height)))}px`;
		},
		onState: (state) => host.reportStateSaved(store.save(id, state).ok),
		onShare(result) {
			part<HTMLTextAreaElement>("text").value = interactiveShareText({ pageId: id, title, purpose, result });
			part("copied").textContent = "";
			part("result").hidden = false;
			part("result").scrollIntoView({ block: "nearest" });
			return true;
		},
		onOpenLink: (address) => window.open(address, "_blank", "noopener,noreferrer"),
		onEscape() {},
		onError: crashed,
	});
	listen = (event) => host.handleMessage(event);
	show(built.document, title, description);
	waiting = window.setTimeout(() => crashed("It took too long."), LIMITS.readyTimeoutMs);
}

function startAnimation({ topic, body }: Animation) {
	const send = (command: object) => post({ type: "keating-hyperframes-command", ...command });
	const [play, replay, loop, position] = [part<HTMLButtonElement>("play"), part<HTMLButtonElement>("replay"), part<HTMLButtonElement>("loop"), part<HTMLInputElement>("position")];
	let isPlaying = false;
	let canMove = false;
	const draw = (canSeek: boolean) => {
		play.textContent = isPlaying ? "Pause" : "Play";
		for (const button of [play, replay]) button.disabled = !canMove;
		for (const control of [loop, position]) control.disabled = !canSeek;
	};
	listen = ({ source, data }) => {
		if (!frame || source !== frame.contentWindow || typeof data !== "object" || data === null) return;
		if (data.type === "keating-hyperframes-error" && typeof data.message === "string") {
			trouble(`Something in this animation went wrong: ${data.message.slice(0, LIMITS.maxErrorLength)}`);
		}
		if (data.type !== "keating-hyperframes-state" || !Number.isFinite(data.progress)) return;
		isPlaying = data.playing === true;
		canMove = data.hasTimeline === true;
		if (canMove) clearTimeout(waiting);
		position.value = String(data.progress);
		position.setAttribute("aria-valuetext", `${Math.round(data.progress * 100)}%`);
		draw(data.seekable === true);
		if (isPlaying && data.progress >= 0.995 && loop.getAttribute("aria-pressed") === "true") send({ action: "replay" });
	};
	play.onclick = () => send({ action: isPlaying ? "pause" : "play" });
	replay.onclick = () => send({ action: "replay" });
	position.oninput = () => send({ action: "seek", progress: Number(position.value) });
	loop.onclick = () => loop.setAttribute("aria-pressed", String(loop.getAttribute("aria-pressed") !== "true"));
	part("controls").hidden = false;
	draw(false);
	part("stage").className = "film";
	show(withHyperframesBridge(buildHyperframesHtml(body, topic)), topic);
	waiting = window.setTimeout(() => trouble("This animation does not move. It needs the GSAP library from cdn.jsdelivr.net. Check your internet connection and start again."), 5_000);
}

function start() {
	part("trouble").hidden = true;
	if (given.page) startPage(given.page);
	else if (given.animation) startAnimation(given.animation);
}

const title = given.page?.title ?? given.animation?.topic ?? "";
document.title = title;
part("title").textContent = title;
part("kind").textContent = given.page ? "Interactive page" : "Animation";
part("summary").textContent = given.animation?.summary ?? "";
part("loop").setAttribute("aria-pressed", String(!context.reducedMotion));
part("again").onclick = start;
part("copy").onclick = () => {
	part<HTMLTextAreaElement>("text").select();
	// The newer way to copy asks some learners for a permission first.
	part("copied").textContent = document.execCommand("copy") ? "Copied." : "Your browser did not allow it. The text is selected: copy it yourself.";
};
window.addEventListener("message", (event) => listen(event));
start();
