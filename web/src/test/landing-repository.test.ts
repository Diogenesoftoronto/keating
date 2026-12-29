import { expect, it } from "bun:test";
import { invitationModes, openings } from "../components/landing-first-lessons";
import { isRepositoryAddress } from "../lib/landing-repository";
import { readerPath } from "../lib/repository-address";

it("tells a repository's address from a topic that only looks like one", () => {
  for (const address of [
    "https://github.com/pallets/flask", " github.com/pallets/flask/pull/5898 ", "git@github.com:pallets/flask.git",
    "https://tangled.org/tangled.org/core", "rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5",
  ]) expect(isRepositoryAddress(address)).toBe(true);
  for (const topic of [
    "TCP/IP", "either/or", "pallets/flask", "how does github.com make money", "github.com", "https://en.wikipedia.org/wiki/Moon", "the rad: prefix",
  ]) expect(isRepositoryAddress(topic)).toBe(false);
});

it("opens every address it recognizes, down to the file, the lines or the change", () => {
  expect(readerPath("https://github.com/pallets/flask")).toEqual({ path: "/code/pallets/flask" });
  expect(readerPath("https://github.com/pallets/flask/pull/5898")).toEqual({ path: "/code/pallets/flask/pull/5898" });
  const lines = readerPath("https://github.com/pallets/flask/blob/main/src/flask/globals.py#L10-L20");
  expect("path" in lines && lines.path).toBe("/code/pallets/flask/blob/main/src/flask/globals.py#L10-L20");
});

it("says what is wrong with an address instead of opening nothing", () => {
  for (const address of ["", "https://gitlab.com/a/b", "flask"]) {
    const found = readerPath(address);
    expect("problem" in found && found.problem.length > 20).toBe(true);
  }
});

it("offers a codebase beside the other first lessons, each at an address of its own", () => {
  expect(invitationModes).toEqual(["topic", "codebase", "sentence", "hunch", "sketch"]);
  expect(new Set(invitationModes.map(mode => openings[mode].id)).size).toBe(invitationModes.length);
});
