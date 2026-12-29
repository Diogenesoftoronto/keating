import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SoundSettings } from "../components/settings/interface/SoundSettings";
import { searchSettings } from "../components/settings/search";
import { SOUND_CATEGORIES } from "../keating/sound/settings";
import { DEFAULT_UI_SETTINGS } from "../keating/ui-settings";

const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
/** Renders the section for a learner who stored these choices. */
function render(sound: object = {}): string {
	const stored = JSON.stringify({ ...DEFAULT_UI_SETTINGS, sound: { ...DEFAULT_UI_SETTINGS.sound, ...sound } });
	Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => stored } });
	return renderToStaticMarkup(<SoundSettings />);
}
afterEach(() => {
	if (storage) Object.defineProperty(globalThis, "localStorage", storage);
	else delete (globalThis as { localStorage?: Storage }).localStorage;
});

test("every category has its own volume and a button to hear it", () => {
	const html = render({ volume: 55, levels: { interface: 5, learning: 15, companion: 25, games: 35, music: 45 } });
	expect(html.match(/<output>\d+%<\/output>/g)).toEqual([55, 5, 15, 25, 35, 45].map((percent) => `<output>${percent}%</output>`));
	for (const category of SOUND_CATEGORIES) expect(html).toContain(`aria-labelledby="sound-${category}-label"`);
	expect(html.match(/aria-label="Preview [^"]+"/g)).toHaveLength(SOUND_CATEGORIES.length);
	expect(html).not.toContain("disabled");
});
test("one switch silences everything: with it off, nothing under it can be changed", () => {
	const html = render({ muted: true });
	const [aboveTheRows, rows] = html.split("<fieldset");
	expect(aboveTheRows).toContain('aria-checked="false"');
	expect(aboveTheRows).toContain("Turn sound on to choose what plays and how loud.");
	expect(rows).toMatch(/^[^>]* disabled=""/);
});
test("search finds sound by the words people use for it, including the old flashcard switch", () => {
	for (const words of ["sound", "mute", "volume", "flashcard sounds", "music"]) expect(searchSettings(words).map((row) => row.section)).toContain("sound");
	expect(searchSettings("mute")[0].id).toBe("sound");
	expect(searchSettings("flashcard sounds")[0].id).toBe("sound");
});
