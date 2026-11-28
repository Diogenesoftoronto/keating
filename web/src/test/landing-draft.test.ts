import { afterEach, expect, it } from "bun:test";
import { applyLandingDraft, captureLandingDraft, continueLandingDraft, hasLandingDraft, MAX_LANDING_DRAFT_LENGTH } from "../lib/landing-draft";

const originalWindow = globalThis.window;

function browserAt(href: string) {
  const address = new URL(href);
  const routerState = { __TSR_index: 1 };
  const location = {
    get hostname() { return address.hostname; },
    get pathname() { return address.pathname; },
    get search() { return address.search; },
    get hash() { return address.hash; },
    assign(next: string) { address.href = new URL(next, address).href; },
  };
  globalThis.window = {
    location,
    history: {
      state: routerState,
      replaceState(state: unknown, _title: string, next: string) {
        expect(state).toBe(routerState);
        location.assign(next);
      },
    },
  } as unknown as Window & typeof globalThis;
  return address;
}

function composerWith(text = "") {
  return { getState: () => ({ text }), setText: (value: string) => { text = value; } };
}

afterEach(() => {
  applyLandingDraft(composerWith());
  globalThis.window = originalWindow;
});

it.each([
  ["https://keating.help/", "https://chat.keating.help/"],
  ["http://localhost:4199/", "http://localhost:4199/chat"],
])("carries an exercise from %s only in the fragment", (from, root) => {
  const text = "I think 鳥 means bird.\nWhat about #, &, +, and %?";
  const address = browserAt(from);
  continueLandingDraft(text);
  expect(address.origin + address.pathname + address.search).toBe(root);
  expect(new URLSearchParams(address.hash.slice(1)).get("keating-practice")).toBe(text);
  captureLandingDraft();
  expect(address.href).toBe(root);
  const composer = composerWith();
  expect(applyLandingDraft(composer)).toBe("added");
  expect(composer.getState().text).toBe(text);
  expect(applyLandingDraft(composer)).toBe("none");
});

it("keeps an existing draft until the learner explicitly adds the exercise to their latest edit", () => {
  browserAt("http://localhost/chat#keating-practice=Try+this");
  captureLandingDraft();
  const composer = composerWith("Previous draft");
  expect(applyLandingDraft(composer)).toBe("occupied");
  expect(hasLandingDraft()).toBe(true);
  expect(composer.getState().text).toBe("Previous draft");
  composer.setText("An edit I made while deciding.");
  expect(applyLandingDraft(composer, "append")).toBe("added");
  expect(composer.getState().text).toBe("An edit I made while deciding.\n\nTry this");
  expect(hasLandingDraft()).toBe(false);
});

it("keeps other route parameters and fragments, including ordinary document anchors", () => {
  const address = browserAt("http://localhost/chat/?settings=profile#keating-practice=Hi&panel=materials");
  captureLandingDraft();
  expect(address.href).toBe("http://localhost/chat/?settings=profile#panel=materials");
  expect(hasLandingDraft()).toBe(true);
  applyLandingDraft(composerWith());
  const other = browserAt("http://localhost/chat#account");
  captureLandingDraft();
  expect(other.hash).toBe("#account");
  expect(hasLandingDraft()).toBe(false);
});

it("accepts the longest valid Unicode draft and avoids silent truncation", () => {
  const text = "鳥".repeat(MAX_LANDING_DRAFT_LENGTH);
  const address = browserAt("http://localhost/");
  continueLandingDraft("   ");
  continueLandingDraft(text + "a");
  expect(address.href).toBe("http://localhost/");
  continueLandingDraft(text);
  captureLandingDraft();
  const composer = composerWith();
  expect(applyLandingDraft(composer)).toBe("added");
  expect(composer.getState().text).toBe(text);
});

it("scrubs unusable incoming text and does not import an exercise on a public page", () => {
  for (const href of [
    "http://localhost/chat#keating-practice=%20%20",
    "http://localhost/chat#keating-practice=" + "x".repeat(MAX_LANDING_DRAFT_LENGTH + 1),
    "https://keating.help/#keating-practice=Hi",
  ]) {
    const address = browserAt(href);
    captureLandingDraft();
    expect(address.hash).toBe("");
    expect(hasLandingDraft()).toBe(false);
  }
});
