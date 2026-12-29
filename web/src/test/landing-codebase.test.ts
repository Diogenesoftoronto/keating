import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CODEBASE_FILE, codebaseChoices, codebaseQuestion, codebaseReply, courseUnits, FLASK, leaningOn, lineAddress, type LandingCodebase } from "../components/landing-codebase";
import { codebaseMap } from "../keating/codebase/map";
import { readerPath } from "../lib/address-reader";

const { index, proof, course }: LandingCodebase = JSON.parse(readFileSync(resolve(import.meta.dir, "../../public", CODEBASE_FILE.slice(1)), "utf8"));
const map = codebaseMap(index);
const plate = map.plate(FLASK.level);
const boxes = plate.rows.flat();
const users = (id: string) => leaningOn(plate, id).length;

it("draws the commit and the number of files the page names", () => {
  expect(index.repo).toMatchObject({ owner: "pallets", name: "flask", sha: FLASK.commit });
  expect(index.files).toHaveLength(FLASK.files);
});

it("asks about eight parts, and only one short file is the answer", () => {
  expect(codebaseQuestion).toContain("Eight of these");
  expect(users(FLASK.answer)).toBe(8);
  expect(boxes.filter(box => box.kind === "file" && box.lines < FLASK.short && users(box.id) >= 8).map(box => box.id)).toEqual([FLASK.answer]);
  expect(codebaseChoices.map(choice => choice.id)).toContain(FLASK.answer);
  for (const { id } of codebaseChoices) expect(boxes.map(box => box.id)).toContain(id);
});

it("proves the answer with one real import from each of the eight", () => {
  expect(proof.map(line => map.atlas.nodes.get(line.path)!.id)).toHaveLength(8);
  const covered = proof.map(({ path }) => boxes.find(box => box.files.some(position => index.files[position]!.path === path))!.id);
  expect(covered.sort()).toEqual(leaningOn(plate, FLASK.answer).sort());
  for (const { text } of proof) expect(text).toMatch(/^from \.+globals import /);
});

it("answers a wrong choice with what the map says about that file", () => {
  expect(codebaseReply(map, "src/flask/wrappers.py")).toBe("Just as many lean on `wrappers.py`, but it has 255 lines. Look for a short one.");
  expect(codebaseReply(map, "src/flask/app.py")).toBe("`app.py` has 1,686 lines. Look for a short one.");
  expect(codebaseReply(map, "src/flask/__init__.py")).toBe("`__init__.py` is short, but only `cli.py` leans on it.");
  for (const box of map.atlas.nodes.values()) if (box.kind === "file" && box.id !== FLASK.answer) expect(codebaseReply(map, box.id)).toContain(`\`${box.name}\``);
});

it("names the course as Keating builds it from the whole repository", () => {
  expect(course.units).toEqual(courseUnits);
  expect(courseUnits).toHaveLength(7);
  expect(Math.abs(course.minutes - 150)).toBeLessThanOrEqual(12);
});

it("links to places the codebase reader opens", () => {
  expect(readerPath("repository", "https://github.com/pallets/flask")).toEqual({ path: FLASK.address });
  expect(readerPath("repository", `https://github.com/pallets/flask/blob/${FLASK.commit}/src/flask/app.py#L33`)).toEqual({ path: lineAddress("src/flask/app.py", 33) });
});
