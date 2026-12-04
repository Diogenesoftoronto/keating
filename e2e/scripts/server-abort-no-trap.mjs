// Test-only preload (node --import) for server-abort-suite.mjs --trap=off: stop Nitro registering its
// process-wide uncaughtException trap, so a socket error nobody handles ends the process as it would
// without that safety net. No application code changes.
const on = process.on.bind(process);
process.on = (event, listener) => (event === "uncaughtException" ? process : on(event, listener));
