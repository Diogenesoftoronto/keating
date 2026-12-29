import { describe, expect, test } from "bun:test";
import { stepAt, stepStart, storyClock } from "../shared/codebase/index.js";

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

describe("the steps of a repository's record", () => {
  test("a young repository is counted in weeks from a Monday", () => {
    const clock = storyClock("2026-04-01T23:30:00Z", "2026-12-29T09:00:00Z");
    expect(clock).toEqual({ step: "week", start: "2026-03-30" });
    expect(stepAt(clock, "2026-04-01T23:30:00Z")).toBe(0);
    expect(stepAt(clock, "2026-04-05T23:59:59Z")).toBe(0);
    expect(stepAt(clock, "2026-04-06T00:00:00Z")).toBe(1);
    expect(day(stepStart(clock, 39))).toBe("2026-12-28");
  });

  test("a long record is counted in calendar months", () => {
    const clock = storyClock("2019-11-30T12:00:00Z", "2026-02-01T00:00:00Z");
    expect(clock).toEqual({ step: "month", start: "2019-11-01" });
    expect(stepAt(clock, "2020-01-31T23:59:59Z")).toBe(2);
    expect(day(stepStart(clock, 14))).toBe("2021-01-01");
  });

  test("a single commit has one step, whatever time zone it names", () => {
    const clock = storyClock("2026-01-04T23:30:00-05:00", "2026-01-04T23:30:00-05:00");
    expect(clock).toEqual({ step: "week", start: "2026-01-05" });
    expect(stepAt(clock, "2026-01-04T23:30:00-05:00")).toBe(0);
  });

  test("every moment lies between the start of its step and the next", () => {
    for (const clock of [{ step: "week", start: "2025-12-29" }, { step: "month", start: "2015-06-01" }] as const) for (let hour = 0; hour < 20_000; hour += 37) {
      const time = Date.parse(clock.start) + hour * 3_600_000;
      const step = stepAt(clock, time);
      expect(stepStart(clock, step) <= time && time < stepStart(clock, step + 1)).toBe(true);
    }
  });
});
