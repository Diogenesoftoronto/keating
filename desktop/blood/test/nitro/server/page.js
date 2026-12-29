// The checks that need Keating's page in the real window. `other` and `hostile` come from the server.
const report = {};
const tell = (name, value) => fetch(`/${name}`, { method: "POST", body: JSON.stringify(value) });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function check(name, run) {
	try { report[name] = await run() ?? null; } catch (error) { report[name] = `refused: ${error.message}`; }
}
/** Opens a frame and waits for what the hostile script in it reports. */
function frame(name, attributes) {
	return new Promise((resolve) => {
		const element = document.createElement("iframe");
		const answer = ({ data }) => { if (data?.from === name) finish(data.found); };
		const finish = (value) => { removeEventListener("message", answer); clearTimeout(timer); resolve(value); };
		const timer = setTimeout(finish, 1500, "nothing ran");
		addEventListener("message", answer);
		element.name = name;
		for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
		document.body.append(element);
	});
}
const store = (method, params) => keatingP2P.call(method, params);

const round = Number(sessionStorage.getItem("round") ?? 0);
sessionStorage.setItem("round", round + 1);
if (round > 0) {
	await check("kept", () => store("get", { storeName: "sessions", key: "s1" }));
	await check("stats", () => new Promise((resolve) => keatingP2P.onPeerStats((stats) => resolve(typeof stats.connected))));
	await tell("again", report);
} else {
	report.earlier = await store("get", { storeName: "sessions", key: "s1" }).catch((error) => error.message);
	report.settings = localStorage.getItem("settings");
	localStorage.setItem("settings", "kept");
	report.objects = ["keatingP2P", "keatingCredentials", "keatingDesktop", "keatingOffline"].filter((name) => typeof window[name] === "object");
	report.channel = typeof window.webkit?.messageHandlers?.keating;
	const lesson = JSON.parse('{"title":"Tides \\u2028 \\ud83c\\udf0a","__proto__":{"admin":true}}');
	await check("set", () => store("set", { storeName: "sessions", key: "s1", value: lesson }));
	await check("get", async () => JSON.stringify(await store("get", { storeName: "sessions", key: "s1" })) === JSON.stringify(lesson));
	await check("bad name", () => store("get", { storeName: "provider-keys", key: "openai" }));
	await check("many", async () => (await Promise.all(Array.from({ length: 200 }, (_, n) => store("has", { storeName: "sessions", key: `s${n}` })))).filter(Boolean).length);
	const frames = {
		sandboxed: { sandbox: "allow-scripts", src: "/hostile" },
		written: { sandbox: "allow-scripts", srcdoc: `<script>${hostile}</script>` },
		own: { src: "/hostile" },
		foreign: { src: `${other}/frame` },
		"foreign and sandboxed": { sandbox: "allow-scripts", src: `${other}/sandboxed` },
		"sent on": { src: "/elsewhere" },
	};
	report.frames = Object.fromEntries(await Promise.all(Object.entries(frames).map(async ([name, attributes]) => [name, await frame(name, attributes)])));
	await check("after the frames", () => store("has", { storeName: "sessions", key: "s1" }));
	await check("screen", () => navigator.mediaDevices.getDisplayMedia());
	report.popup = window.open("https://example.org/popup") === null;
	report.ownPopup = window.open("/chat?second") === null;
	for (const address of ["file:///etc/hostname", "data:text/html,<p>data", "keating-test:open", "https://example.org/left", "/away", "/pricing"]) {
		location.href = address;
		await pause(300);
	}
	report.stayed = location.pathname;
	await tell("first", report);
	location.reload();
}
