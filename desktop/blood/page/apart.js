// Runs in a world of its own, before the page's scripts. Only here can a script see the channel to the
// app: the page and the frames in it have no name for it. link.js, in the page's world, hands over a
// node that belongs to no document, and whatever is said on that node goes to the app.
// `launch` holds names made for this launch; the app puts it in front of this file.
const channel = webkit.messageHandlers.keating;
const take = (event) => {
	removeEventListener(launch.handover, take);
	globalThis.wire = event.relatedTarget; // kept, or the listener would go with the node's wrapper
	wire.addEventListener("message", (message) => {
		message.preventDefault();
		channel.postMessage(message.detail);
	});
};
addEventListener(launch.handover, take);
dispatchEvent(new Event(launch.ready));
