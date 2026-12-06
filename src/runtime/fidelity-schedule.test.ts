import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseClockSpec } from "./clock.js";
import { FidelitySchedule } from "./fidelity-schedule.js";

describe("FidelitySchedule", () => {
  const clock = parseClockSpec({ tick: "1s", sim_per_tick: "1m" });

  it("stays inactive and returns undefined when no fidelity is declared or used", () => {
    const schedule = new FidelitySchedule(undefined, clock);
    assert.equal(schedule.isActive, false);
    assert.equal(schedule.levelAt(0), "full");
    schedule.record(0, "full");
    schedule.record(1, "full");
    assert.equal(schedule.executedSchedule(), undefined);
  });

  it("resolves clock-of-day spans across multiple days and applies overrides on top", () => {
    const schedule = new FidelitySchedule(
      { default: "full", spans: [{ from: "06:00", to: "18:00", level: "coarse" }] },
      clock,
      [{ from_tick: 600, to_tick: 660, level: "full" }]
    );
    assert.equal(schedule.isActive, true);
    assert.equal(schedule.levelAt(359), "full"); // 05:59
    assert.equal(schedule.levelAt(360), "coarse"); // 06:00
    assert.equal(schedule.levelAt(600), "full"); // overridden 10:00..11:00
    assert.equal(schedule.levelAt(660), "coarse"); // 11:00
    assert.equal(schedule.levelAt(1080), "full"); // 18:00
    assert.equal(schedule.levelAt(1440 + 360), "coarse"); // day 1 06:00
  });

  it("coalesces contiguous executed spans including interactive coarse seeks", () => {
    const schedule = new FidelitySchedule(undefined, clock);
    schedule.record(0, "full");
    schedule.record(1, "full");
    schedule.record(2, "coarse");
    schedule.record(3, "coarse");
    schedule.record(4, "full");
    assert.equal(schedule.isActive, true);
    assert.deepEqual(schedule.executedSchedule(), [
      { from_tick: 0, to_tick: 2, level: "full" },
      { from_tick: 2, to_tick: 4, level: "coarse" },
      { from_tick: 4, to_tick: 5, level: "full" }
    ]);
  });
});
