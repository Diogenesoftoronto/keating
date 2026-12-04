// Dev-only Vite config for the live voice harness. Deliberately NOT merged with
// the app config: that brings a chat proxy, a service worker and analytics that
// a test page must not be able to reach. It reads no .env file, drops every
// VITE_ variable from the shell and pins fixture values that resolve nowhere.
//
// The Daily SDK is swapped for a local stand-in so the Tavus surface can be
// driven with real media APIs and no Tavus conversation (which is paid).
import react from "@vitejs/plugin-react";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { fakeLiveGateway } from "./gateway";

// The pages drive the real provider code, so they are only ever served where a
// mistake cannot leave this machine: run.sh makes that network namespace.
if (Object.values(os.networkInterfaces()).flat().some((entry) => !entry!.internal)) {
	throw new Error("The voice harness only runs without a network. Use dev/voice-harness/run.sh (or run.sh --manual).");
}

for (const name of Object.keys(process.env)) if (name.startsWith("VITE_")) delete process.env[name];
process.env.VITE_NOTORGANIC_ENABLED = "true";
process.env.VITE_NOTORGANIC_PUBLIC_ISSUER = "https://notorganic.invalid";
process.env.VITE_NOTORGANIC_AUTHORIZATION_URL = "https://notorganic.invalid/authorize";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	root: here("../.."),
	// This directory holds no .env file, so none is read.
	envDir: here("."),
	cacheDir: here("../../node_modules/.vite-voice-harness"),
	// VOICE_HARNESS is how the pages know they are not on the app's own dev server.
	define: { "import.meta.env.APP_VERSION": JSON.stringify("voice-harness"), "import.meta.env.VOICE_HARNESS": "true" },
	plugins: [react(), fakeLiveGateway()],
	resolve: { alias: { "@": here("../../src"), "@daily-co/daily-js": here("./fake-daily.ts") } },
	optimizeDeps: { entries: ["dev/voice-harness/index.html", "dev/voice-harness/tavus.html"] },
	server: { host: "127.0.0.1", port: Number(process.env.VOICE_PORT ?? 5199), strictPort: true, hmr: false },
});
