// What a generated page could try from inside a frame. It tells the page around it how far it got.
const found = {};
function attempt(name, run) {
	try { found[name] = String(run()); } catch { found[name] = "refused"; }
}
attempt("channel", () => typeof window.webkit?.messageHandlers?.keating);
attempt("own bridge", () => typeof window.keatingP2P);
attempt("bridge around it", () => typeof parent.keatingP2P);
attempt("names around it", () => Object.getOwnPropertyNames(parent).filter((name) => name.startsWith("keating")).length > 0);
attempt("raw message", () => window.webkit.messageHandlers.keating.postMessage(JSON.stringify({ id: "stolen", bridge: "p2p", method: "clear", params: { storeName: "sessions" } })));
attempt("new window", () => window.open("https://example.org/from-a-frame"));
if (window.origin === "null") attempt("the whole window", () => { top.location.href = "https://example.org/stolen"; return "asked"; });
parent.postMessage({ from: window.name, found }, "*");
