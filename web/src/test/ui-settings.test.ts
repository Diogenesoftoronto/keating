import { describe, expect, it, beforeEach } from "bun:test";
import {
	loadKeatingUiSettings,
	saveKeatingUiSettings,
	subscribeKeatingUiSettings,
	DEFAULT_UI_SETTINGS,
	shareModeExposesDataPublicly,
	type KeatingUiSettings,
} from "../keating/ui-settings";
import { DEFAULT_SOUND_SETTINGS } from "../keating/sound/settings";

const LEGACY_GOOGLE_GROUNDING_KEY = "google" + "Grounding";

function createMockStorage() {
	const store = new Map<string, string>();
	return {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
		clear: () => store.clear(),
	} as unknown as Storage;
}

const mockStorage = createMockStorage();
(globalThis as any).localStorage = mockStorage;

// Minimal window mock for dispatchEvent and addEventListener used by ui-settings
const eventListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
(globalThis as any).window = {
	dispatchEvent: (event: Event) => {
		const listeners = eventListeners.get(event.type);
		if (listeners) {
			for (const listener of listeners) {
				if (typeof listener === "function") listener(event);
				else listener.handleEvent(event);
			}
		}
		return true;
	},
	addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
		if (!eventListeners.has(type)) eventListeners.set(type, new Set());
		eventListeners.get(type)!.add(listener);
	},
	removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
		eventListeners.get(type)?.delete(listener);
	},
};

describe("Keating UI Settings", () => {
	beforeEach(() => {
		mockStorage.clear();
	});

	describe("loadKeatingUiSettings", () => {
		it("returns defaults when localStorage is empty", () => {
			const settings = loadKeatingUiSettings();
			expect(settings.showToolUi).toBe(DEFAULT_UI_SETTINGS.showToolUi);
			expect(settings.replyTypeface).toBe("serif");
            saveKeatingUiSettings({ ...settings, replyTypeface: "mono" });
            expect(loadKeatingUiSettings().replyTypeface).toBe("mono");
            saveKeatingUiSettings({ ...settings, replyTypeface: "sans" });
            expect(loadKeatingUiSettings().replyTypeface).toBe("sans");
            expect(settings.fontFamily).toBe(DEFAULT_UI_SETTINGS.fontFamily);
			expect(settings.shareLinkMode).toBe("portable-short");
			expect(settings.animationRenderer).toBe("hyperframes");
			expect(settings.alternativeResponseChance).toBe(0.01);
			expect(settings.webSearch).toBe("auto");
			expect(settings.showModelPicker).toBe(false);
		});

		it("persists an explicit opt-in to the model picker", () => {
			saveKeatingUiSettings({ ...loadKeatingUiSettings(), showModelPicker: true });
			expect(loadKeatingUiSettings().showModelPicker).toBe(true);
		});

		it("returns defaults where the browser blocks storage", () => {
			Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("Access is denied for this document.", "SecurityError"); } });
			try {
				expect(loadKeatingUiSettings()).toEqual(DEFAULT_UI_SETTINGS);
			} finally {
				Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: mockStorage });
			}
		});

		it("returns defaults when localStorage has invalid JSON", () => {
			localStorage.setItem("keating_ui_settings", "not json");
			const settings = loadKeatingUiSettings();
			expect(settings.reasoningLevel).toBe(DEFAULT_UI_SETTINGS.reasoningLevel);
		});

		it("merges partial stored settings with defaults", () => {
			localStorage.setItem(
				"keating_ui_settings",
				JSON.stringify({ reasoningLevel: "high", fontFamily: "space-mono", shareLinkMode: "compressed-hash" }),
			);
			const settings = loadKeatingUiSettings();
			expect(settings.reasoningLevel).toBe("high");
			expect(settings.fontFamily).toBe("space-mono");
			expect(settings.shareLinkMode).toBe("compressed-hash");
			expect(settings.showToolUi).toBe(DEFAULT_UI_SETTINGS.showToolUi);
		});

		it("preserves the upstream maximum reasoning level", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ reasoningLevel: "max" }));
			expect(loadKeatingUiSettings().reasoningLevel).toBe("max");
		});

		it("disables provider web search only when explicitly off", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ webSearch: "off" }));
			expect(loadKeatingUiSettings().webSearch).toBe("off");
			localStorage.setItem("keating_ui_settings", JSON.stringify({ webSearch: "garbage" }));
			expect(loadKeatingUiSettings().webSearch).toBe("auto");
		});

		it("applies plan changes autonomously unless approval is explicitly chosen", () => {
			expect(DEFAULT_UI_SETTINGS.planChanges).toBe("autonomous");
			localStorage.setItem("keating_ui_settings", JSON.stringify({ planChanges: "approval" }));
			expect(loadKeatingUiSettings().planChanges).toBe("approval");
			localStorage.setItem("keating_ui_settings", JSON.stringify({ planChanges: "garbage" }));
			expect(loadKeatingUiSettings().planChanges).toBe("autonomous");
		});

		it("migrates the legacy grounding key to webSearch off when webSearch is missing", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ [LEGACY_GOOGLE_GROUNDING_KEY]: "off" }));
			expect(loadKeatingUiSettings().webSearch).toBe("off");
		});

		it("keeps explicit webSearch when the legacy grounding key disagrees", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ [LEGACY_GOOGLE_GROUNDING_KEY]: "off", webSearch: "auto" }));
			expect(loadKeatingUiSettings().webSearch).toBe("auto");
		});

		it("starts muted for a learner who had turned flashcard sounds off, and only for them", () => {
			expect(loadKeatingUiSettings().sound).toEqual(DEFAULT_SOUND_SETTINGS);
			localStorage.setItem("keating_ui_settings", JSON.stringify({ schemaVersion: 3, flashcardSoundEnabled: true }));
			expect(loadKeatingUiSettings().sound).toEqual(DEFAULT_SOUND_SETTINGS);
			localStorage.setItem("keating_ui_settings", JSON.stringify({ schemaVersion: 3, flashcardSoundEnabled: false }));
			expect(loadKeatingUiSettings().sound).toEqual({ ...DEFAULT_SOUND_SETTINGS, muted: true });
		});

		it("asks the old flashcard switch only until sound settings are saved", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ schemaVersion: 3, flashcardSoundEnabled: false }));
			const settings = loadKeatingUiSettings();
			saveKeatingUiSettings({ ...settings, sound: { ...settings.sound, muted: false, essentialOnly: true } });
			expect(localStorage.getItem("keating_ui_settings")).not.toContain("flashcardSoundEnabled");
			expect(loadKeatingUiSettings().sound).toEqual({ ...DEFAULT_SOUND_SETTINGS, essentialOnly: true });
			localStorage.setItem("keating_ui_settings", JSON.stringify({ flashcardSoundEnabled: false, sound: { muted: false } }));
			expect(loadKeatingUiSettings().sound.muted).toBe(false);
		});

		it("repairs stored volumes that are out of range or not numbers", () => {
			const sound = { muted: "yes", volume: 900, levels: { games: -4, music: "loud", companion: 33.4, other: 12 } };
			localStorage.setItem("keating_ui_settings", JSON.stringify({ sound }));
			expect(loadKeatingUiSettings().sound).toEqual({
				...DEFAULT_SOUND_SETTINGS, volume: 100, levels: { ...DEFAULT_SOUND_SETTINGS.levels, games: 0, companion: 33 },
			});
			localStorage.setItem("keating_ui_settings", JSON.stringify({ sound: "loud" }));
			expect(loadKeatingUiSettings().sound).toEqual(DEFAULT_SOUND_SETTINGS);
		});

		it("clamps alternative response chance to a probability", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ alternativeResponseChance: 2 }));
			expect(loadKeatingUiSettings().alternativeResponseChance).toBe(1);
			localStorage.setItem("keating_ui_settings", JSON.stringify({ alternativeResponseChance: -1 }));
			expect(loadKeatingUiSettings().alternativeResponseChance).toBe(0);
		});

		it("migrates the old automatic alternative-response default to one percent", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ alternativeResponseChance: 0.05 }));
			expect(loadKeatingUiSettings().alternativeResponseChance).toBe(0.01);
		});

		it("preserves an explicitly enabled alternative-response chance", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ schemaVersion: 3, alternativeResponseChance: 0.05 }));
			expect(loadKeatingUiSettings().alternativeResponseChance).toBe(0.05);
		});

		it("normalizes the animation renderer to Hyperframes", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ animationRenderer: "hyperframes" }));
			const settings = loadKeatingUiSettings();
			expect(settings.animationRenderer).toBe("hyperframes");
		});

		it("rejects invalid share link modes", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ shareLinkMode: "tiny-magic" }));
			const settings = loadKeatingUiSettings();
			expect(settings.shareLinkMode).toBe("portable-short");
		});

		it("defaults the share warning acknowledgement to false", () => {
			expect(loadKeatingUiSettings().shareWarningAcknowledged).toBe(false);
		});

		it("defaults reasoning display to visible", () => {
			const settings = loadKeatingUiSettings();
			expect(settings.showReasoning).toBe(true);
			expect(settings.autoExpandReasoning).toBe(false);
		});

		it("defaults inline artifact previews to one visible preview", () => {
			expect(loadKeatingUiSettings().limitInlineArtifactPreviews).toBe(true);
		});

		it("persists an explicit request to hide reasoning", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ showReasoning: false }));
			expect(loadKeatingUiSettings().showReasoning).toBe(false);
		});

		it("persists an explicit request to open reasoning automatically", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ autoExpandReasoning: true }));
			expect(loadKeatingUiSettings().autoExpandReasoning).toBe(true);
			localStorage.setItem("keating_ui_settings", JSON.stringify({ autoExpandReasoning: "yes" }));
			expect(loadKeatingUiSettings().autoExpandReasoning).toBe(false);
		});

		it("persists an explicit request to stack inline artifact previews", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ limitInlineArtifactPreviews: false }));
			expect(loadKeatingUiSettings().limitInlineArtifactPreviews).toBe(false);
		});

		it("persists an explicit share warning acknowledgement", () => {
			localStorage.setItem("keating_ui_settings", JSON.stringify({ shareWarningAcknowledged: true }));
			let settings = loadKeatingUiSettings();
			expect(settings.shareWarningAcknowledged).toBe(true);
			expect(settings.trajectoryShareWarningAcknowledged).toBe(false);

			localStorage.setItem("keating_ui_settings", JSON.stringify({ trajectoryShareWarningAcknowledged: true }));
			settings = loadKeatingUiSettings();
			expect(settings.trajectoryShareWarningAcknowledged).toBe(true);
			localStorage.setItem("keating_ui_settings", JSON.stringify({ shareWarningAcknowledged: "yes" }));
			expect(loadKeatingUiSettings().shareWarningAcknowledged).toBe(false);
		});
	});

	describe("shareModeExposesDataPublicly", () => {
		it("treats server-backed and snapshot links as public", () => {
			expect(shareModeExposesDataPublicly("portable-short")).toBe(true);
			expect(shareModeExposesDataPublicly("compressed-hash")).toBe(true);
		});

		it("treats local-only links as private", () => {
			expect(shareModeExposesDataPublicly("local-short")).toBe(false);
		});
	});

	describe("saveKeatingUiSettings", () => {
		it("persists settings to localStorage", () => {
			const settings = { ...DEFAULT_UI_SETTINGS, showToolUi: true, fontFamily: "space-mono" as const, shareLinkMode: "local-short" as const };
			saveKeatingUiSettings(settings);
			const stored = JSON.parse(localStorage.getItem("keating_ui_settings")!);
			expect(stored.showToolUi).toBe(true);
			expect(stored.fontFamily).toBe("space-mono");
			expect(stored.shareLinkMode).toBe("local-short");
			expect(stored.schemaVersion).toBe(3);
			expect(LEGACY_GOOGLE_GROUNDING_KEY in stored).toBe(false);
		});

		it("notifies subscribers when settings change", () => {
			const seen: KeatingUiSettings[] = [];
			const unsubscribe = subscribeKeatingUiSettings((settings) => {
				seen.push(settings);
			});
			saveKeatingUiSettings({ ...DEFAULT_UI_SETTINGS, fontFamily: "space-mono" });
			unsubscribe();
			expect(seen.at(-1)?.fontFamily).toBe("space-mono");
		});
	});
});

 it("developer chat details require explicit opt-in and react to preference changes", () => {
  mockStorage.clear();
  expect(loadKeatingUiSettings().showDeveloperDetails).toBe(false);
  mockStorage.setItem("keating_ui_settings", JSON.stringify({ showReasoning: true, showToolUi: true, showDeveloperDetails: "true" }));
  expect(loadKeatingUiSettings().showDeveloperDetails).toBe(false);
  const changes: boolean[] = [];
  const unsubscribe = subscribeKeatingUiSettings(settings => changes.push(settings.showDeveloperDetails));
  saveKeatingUiSettings({ ...loadKeatingUiSettings(), showDeveloperDetails: true });
  expect(loadKeatingUiSettings().showDeveloperDetails).toBe(true);
  saveKeatingUiSettings({ ...loadKeatingUiSettings(), showDeveloperDetails: false });
  expect(changes).toEqual([true, false]);
  unsubscribe();
 });
