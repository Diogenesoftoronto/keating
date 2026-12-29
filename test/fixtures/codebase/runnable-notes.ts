import { NOTES } from "./notes-repository.js";

/** The notes project with a function that runs on its own, so that a course about it has every kind of activity. */
export const RUNNABLE_NOTES: Readonly<Record<string, string>> = {
  ...NOTES,
  "src/search/shorten.ts": `/** Cut a text to a width, with three dots where something is missing. */
export function shorten(text: string, width: number): string {
  if (width <= 3) return text.slice(0, width);
  if (text.length <= width) return text;
  return text.slice(0, width - 3) + "...";
}
`,
  "test/shorten.test.ts": `import { shorten } from "../src/search/shorten.js";

test("leaves short text alone and cuts long text", () => {
  expect(shorten("apple", 10)).toBe("apple");
  expect(shorten("red apple pie", 8)).toBe("red a...");
  expect(shorten("apple", 2)).toBe("ap");
  expect(shorten("apple pie", 9)).toBe("apple pie");
});
`,
};
