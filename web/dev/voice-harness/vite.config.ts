// Dev-only Vite config for the live voice harness. Reuses the app config and
// swaps the Daily SDK for a local stand-in so the Tavus surface can be driven
// with real media APIs and no Tavus conversation (which is paid).
import { mergeConfig } from "vite";
import { fileURLToPath } from "node:url";
import base from "../../vite.config";
import { fakeLiveGateway } from "./gateway";

export default mergeConfig(base, {
	plugins: [fakeLiveGateway()],
	resolve: { alias: { "@daily-co/daily-js": fileURLToPath(new URL("./fake-daily.ts", import.meta.url)) } },
	server: { port: Number(process.env.VOICE_PORT ?? 5199), strictPort: true, hmr: false },
});
