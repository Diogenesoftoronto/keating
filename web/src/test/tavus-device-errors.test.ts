import { describe, expect, it } from "bun:test";
import type { DailyEventObjectCameraError } from "@daily-co/daily-js";
import { deviceLoss, deviceNotice } from "../components/live/TavusConversationSurface";

/**
 * Payloads typed against Daily's own `camera-error` contract. This checks what
 * Keating says about each; it does not show what Daily actually emits.
 */
function event(error: DailyEventObjectCameraError["error"], flags: { audioOk?: boolean; videoOk?: boolean } = {}): DailyEventObjectCameraError {
	return { action: "camera-error", callClientId: "c", errorMsg: { errorMsg: error.msg, ...flags }, error };
}

const say = (payload: DailyEventObjectCameraError) => {
	const lost = deviceLoss(payload);
	return deviceNotice(lost.audio, lost.video, payload.error.type);
};

describe("Daily device errors", () => {
	it("a refused camera says voice continues", () => {
		const payload = event({ type: "permissions", msg: "denied", blockedBy: "user", blockedMedia: ["video"] });
		expect(deviceLoss(payload)).toEqual({ audio: false, video: true });
		expect(say(payload)).toContain("Voice and captions continue");
	});

	it("both refused is reported even without the optional flags", () => {
		const payload = event({ type: "permissions", msg: "denied", blockedBy: "browser", blockedMedia: ["video", "audio"] });
		expect(deviceLoss(payload)).toEqual({ audio: true, video: true });
		expect(say(payload)).toContain("microphone or camera");
		expect(say(payload)).not.toContain("Voice and captions continue");
	});

	it("a refused microphone alone never claims voice works", () => {
		const payload = event({ type: "permissions", msg: "denied", blockedBy: "user", blockedMedia: ["audio"] });
		expect(deviceLoss(payload)).toEqual({ audio: true, video: false });
		expect(say(payload)).toContain("could not use your microphone");
	});

	it("reads the device from in-use and not-found errors", () => {
		expect(deviceLoss(event({ type: "mic-in-use", msg: "busy" }))).toEqual({ audio: true, video: false });
		expect(deviceLoss(event({ type: "cam-mic-in-use", msg: "busy" }))).toEqual({ audio: true, video: true });
		expect(say(event({ type: "cam-in-use", msg: "busy" }))).toContain("in use by another app");
		expect(say(event({ type: "not-found", msg: "none", missingMedia: ["video"] }))).toContain("No camera was found");
	});

	it("promises nothing when Daily does not say which device failed", () => {
		const payload = event({ type: "unknown", msg: "?" });
		expect(deviceLoss(payload)).toEqual({ audio: false, video: false });
		expect(say(payload)).not.toContain("continue");
	});

	it("still honours the flags when the type says nothing", () => {
		expect(deviceLoss(event({ type: "unknown", msg: "?" }, { audioOk: false, videoOk: true }))).toEqual({ audio: true, video: false });
	});
});
