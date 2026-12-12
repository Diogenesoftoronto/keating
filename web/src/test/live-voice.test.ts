import { expect, it } from "bun:test";
import { speechProviderChoice } from "../components/settings/models/model-choices";
import { DEFAULT_WEB_SPEECH_SETTINGS, listSpeechProviders } from "../keating/speech";
import { gptLiveInstructions } from "../keating/speech-providers/gpt-live";
import { LIVE_VOICE_DIRECTION } from "../keating/speech-providers/live-session-shared";
import { buildRealtimeSessionConfig } from "../keating/speech-providers/openai-realtime";
import { tavusConversationContext } from "../keating/speech-providers/tavus-live";

it("selects the bot presets when changing providers and keeps the other voices available", async () => {
	const providers = await listSpeechProviders();
	expect(speechProviderChoice("gemini-live", providers, [])?.voiceName).toBe("Puck");
	expect(providers.find(({ id }) => id === "gemini-live")?.voices).toContain("Kore");
	expect(speechProviderChoice("openai-realtime", providers, [])?.voiceName).toBe("verse");
	const selected = buildRealtimeSessionConfig({ ...DEFAULT_WEB_SPEECH_SETTINGS, voiceName: "marin" });
	expect(selected).toMatchObject({ audio: { output: { voice: "marin" } } });
});

it("retains the lesson and delivery direction together across live context formats", () => {
	const instructions = "Let us compare two poems.";
	const realtime = buildRealtimeSessionConfig(DEFAULT_WEB_SPEECH_SETTINGS, instructions);
	const hosted = gptLiveInstructions({ instructions: instructions + "x".repeat(6_000) });
	const tavus = tavusConversationContext([{ role: "user", text: instructions }], undefined);
	for (const prompt of [realtime.instructions, hosted, tavus]) {
		expect(prompt).toContain(instructions);
		expect(prompt).toContain(LIVE_VOICE_DIRECTION);
	}
});
