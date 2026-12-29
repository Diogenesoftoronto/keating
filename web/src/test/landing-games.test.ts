import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LANDING_GAMES } from "../components/landing-games";
import { ARCADE_GAMES } from "../keating/arcade/catalog";

describe("the games on the landing page", () => {
  test("shows every game the arcade has, in the arcade's own words", () => {
    expect(LANDING_GAMES.map(game => game.id).sort()).toEqual(ARCADE_GAMES.map(game => game.id).sort());
    for (const { id, name, play } of ARCADE_GAMES) {
      const shown = LANDING_GAMES.find(game => game.id === id)!;
      expect(shown.name).toBe(name);
      // Recess tells its own story here: its line in the arcade speaks of "this chat".
      if (id !== "recess") expect(shown.play).toBe(play);
    }
  });

  test("has a recording and a still of each, on light paper and on dark", () => {
    const missing = LANDING_GAMES.flatMap(({ id }) => ["light", "dark"].flatMap(theme => ["webm", "webp"].map(kind => `${id}-${theme}.${kind}`)))
      .filter(file => !existsSync(join(import.meta.dir, "../../public/landing/games", file)));
    expect(missing).toEqual([]);
  });
});
