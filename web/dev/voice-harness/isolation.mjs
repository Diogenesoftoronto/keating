// The harness runs only where nothing can leave the machine: loopback, plus the
// dummy interface run.sh adds so the browser reports itself online, and no route
// anywhere.
import fs from "node:fs";
import os from "node:os";

export const DUMMY_INTERFACE = "qa0";

export function couldLeaveThisMachine() {
	if (process.platform !== "linux") return true;
	const outside = Object.entries(os.networkInterfaces())
		.some(([name, entries]) => name !== DUMMY_INTERFACE && (entries ?? []).some((entry) => !entry.internal));
	// The first line of the table is its header; any other line is a route.
	const routed = fs.readFileSync("/proc/net/route", "utf8").trim().split("\n").length > 1;
	return outside || routed;
}
