// Runs in the page's world after bridge.js and before the page's scripts. Gives the bridge its channel.
// Everything it needs later is taken now, while the built-ins are still the browser's own.
const wire = document.createElement("i");
const dispatch = Function.prototype.call.bind(EventTarget.prototype.dispatchEvent);
const Message = CustomEvent;
const early = [];

/** apart.js cancels the event to say that it took the message. */
function post(text) {
	if (dispatch(wire, new Message("message", { detail: text, cancelable: true }))) early.push(text);
}
function link() {
	dispatch(window, new MouseEvent(launch.handover, { relatedTarget: wire }));
	for (const text of early.splice(0)) post(text);
}
// The two scripts start in no promised order. Whichever comes second finds the other.
addEventListener(launch.ready, link, { once: true });
link();
installKeatingBridge(launch, post);
