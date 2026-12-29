import { describe, expect, test } from "bun:test";
import { galleryFolder, galleryRepo, isGalleryCatalogue, type GalleryCatalogue, type GalleryPick } from "../shared/codebase/gallery.js";

const catalogue = (): GalleryCatalogue => ({
  schemaVersion: 1, builtAt: "2026-12-25T18:00:00.000Z",
  repositories: [{
    owner: "karpathy", name: "micrograd", description: "A tiny autograd engine", reason: "Backpropagation in a hundred lines.", teaches: ["Reverse-mode autodiff", "Operator overloading"],
    license: "MIT", sha: "7bc720e951fe422b8f8814aa5aa1b64121d26b4c", committedAt: "2026-08-03T04:04:01Z", defaultBranch: "master",
    languages: [{ language: "python", files: 5, lines: 240 }], files: 8, lines: 240, modules: 2, stops: 8, questions: 30,
  }],
});

type Entry = GalleryCatalogue["repositories"][number];
const TANGLED = { kind: "tangled", id: "did:plc:fpp3tb3sxtikwyfxt3pi7gdl", owner: "bomb.sh", name: "args" } as const;
const RADICLE = { kind: "radicle", id: "rad:z3wj3YmZmrYJkLY9GwgdpiMD7YUQ", owner: null, name: "koan" } as const;

describe("isGalleryCatalogue", () => {
  test("accepts the published shape", () => expect(isGalleryCatalogue(JSON.parse(JSON.stringify(catalogue())))).toBe(true));
  const broken: Array<[string, (value: GalleryCatalogue) => void]> = [
    ["an unknown version", (value) => { (value as { schemaVersion: number }).schemaVersion = 2; }],
    ["an unknown field", (value) => { (value.repositories[0] as unknown as Record<string, unknown>).html = "<b>"; }],
    ["a missing field", (value) => { delete (value.repositories[0] as Partial<GalleryCatalogue["repositories"][0]>).reason; }],
    ["an owner that is not a GitHub name", (value) => { value.repositories[0]!.owner = "../x"; }],
    ["a short commit id", (value) => { value.repositories[0]!.sha = "7bc720e"; }],
    ["one concept", (value) => { value.repositories[0]!.teaches = ["One"]; }],
    ["five languages", (value) => { value.repositories[0]!.languages = Array.from({ length: 5 }, () => ({ language: "python", files: 1, lines: 1 })); }],
    ["a negative count", (value) => { value.repositories[0]!.files = -1; }],
    ["control characters", (value) => { value.repositories[0]!.description = "a\u0007"; }],
    ["the same repository twice", (value) => { value.repositories.push({ ...value.repositories[0]!, owner: "Karpathy" }); }],
    ["a build time that is not a time", (value) => { value.builtAt = "yesterday"; }],
    ["GitHub named as another forge would be", (value) => { (value.repositories[0] as { kind?: string }).kind = "github"; }],
    ["a repository on Tangled without its id", (value) => { Object.assign(value.repositories[0]!, TANGLED, { id: undefined }); delete value.repositories[0]!.id; }],
    ["a repository on Radicle with an owner", (value) => { Object.assign(value.repositories[0]!, RADICLE, { owner: "karpathy" }); }],
    ["an id where the name is enough", (value) => { value.repositories[0]!.id = TANGLED.id; }],
    ["a forge nobody knows", (value) => { Object.assign(value.repositories[0]!, TANGLED, { kind: "gitlab" }); }],
    ["one repository under two names", (value) => { value.repositories.push({ ...value.repositories[0]!, ...TANGLED }, { ...value.repositories[0]!, ...TANGLED, name: "arguments" }); }],
  ];
  test("accepts repositories from every forge side by side, even with one name", () => {
    const value = catalogue();
    const [first] = value.repositories as [Entry];
    value.repositories.push({ ...first, ...TANGLED, name: first.name }, { ...first, ...RADICLE, name: first.name });
    expect(isGalleryCatalogue(JSON.parse(JSON.stringify(value)))).toBe(true);
  });
  for (const [what, change] of broken) test(`rejects ${what}`, () => { const value = catalogue(); change(value); expect(isGalleryCatalogue(value)).toBe(false); });
  test("rejects other values", () => { for (const value of [null, undefined, [], "x", 1, {}]) expect(isGalleryCatalogue(value)).toBe(false); });
});

test("each forge has folders of its own, and those of GitHub are where they were", () => {
  const pick: GalleryPick = { owner: "karpathy", name: "micrograd", reason: "", teaches: [], license: "MIT" };
  expect([pick, { ...pick, ...TANGLED }, { ...pick, ...RADICLE }].map(galleryFolder)).toEqual(["karpathy/micrograd", "tangled.org/bomb.sh/args", "radicle.network/z3wj3YmZmrYJkLY9GwgdpiMD7YUQ"]);
  expect(galleryRepo(pick)).toEqual({ kind: "github", owner: "karpathy", name: "micrograd" });
  expect(galleryRepo({ ...pick, ...RADICLE })).toEqual({ ...RADICLE });
});
