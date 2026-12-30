import { expect, test } from "bun:test";
import { ARCADE_DEMOS } from "../keating/arcade/demo-content";
import { createMisprint, misprintAdvance, misprintStrike } from "../keating/arcade/misprint";

test("every tick of the press redraws the board, even when the last line was already struck", () => {
  let state = createMisprint(ARCADE_DEMOS[0], { seed: 3 });
  while (state.phase === "edition") {
    // Mark the last line even if it was true. Removing a marked line awards no points or penalty.
    const line = state.paper[0];
    if (line.misprint || (!state.left && state.paper.length === 1)) state = misprintStrike(state, line.key);
    state = misprintAdvance(state, state.feedMs - 1);
    expect(state.events).toHaveLength(0);
    state = misprintAdvance(state, 1);
    expect(state.events.filter(event => event.type === "feed")).toHaveLength(1);
  }
  expect(state.phase).toBe("rest");
  expect(state.events).toEqual([{ type: "feed" }]);
});
