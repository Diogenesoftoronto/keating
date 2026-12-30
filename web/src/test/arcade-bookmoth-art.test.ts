import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Moth, wornWords, type MothPose } from "../components/arcade/bookmoth/Moth";

const scene = (mood: number, pose: MothPose, words: string[] = []) => renderToStaticMarkup(createElement(Moth, {
  mood, pose, words, shed: 3, combo: 2,
}));

test("the moth grows hungrier, then returns to nibbling once it is full", () => {
  for (const [mood, face] of ["nibble", "hungry", "frantic"].entries()) {
    const active = scene(mood, "flutter").match(/<img [^>]*class="moth-face"[^>]*>/g);
    expect(active).toHaveLength(1);
    expect(active![0]).toContain(`/games/bookmoth/${face}-1.webp`);
  }
  expect(scene(2, "feast")).toMatch(/<img [^>]*class="moth-face"[^>]*nibble-1.webp/);
});

test("the last six distinct answers are real text on the wings, even before the pictures arrive", () => {
  const html = scene(1, "swoop", ["first", "twice", "two", "three", "four", "five", "twice", "<six>"]);
  expect(html).not.toContain("first");
  expect(html.match(/twice/g)).toHaveLength(1);
  expect(html).toContain("&lt;six&gt;");
  expect(html.match(/dir="auto"/g)).toHaveLength(6);
  expect(html).toContain('aria-hidden="true"');
});

test("a wing holds whole words: the newest that fit, set smaller when they are long, and no sentence", () => {
  expect(wornWords(["osmosis", "Because about 3 solar masses left as gravitational waves", "electroencephalography", "crossing over"])).toEqual([["osmosis"], ["crossing over"]]);
  expect(wornWords(["old", "one two three", "four five six", "seven eight nine", "ten"])).toEqual([["seven eight nine", "old"], ["ten", "four five six"]]);
  expect(scene(0, "flutter", ["nationalism"])).toContain("--long:11");
});
