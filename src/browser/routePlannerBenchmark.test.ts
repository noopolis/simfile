import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { collectLiveHeapMB } from "./browserWorld.test-helper.js";
import { routePlannerWorld, summariseTicks } from "./cohortBenchmark.js";
import { BROWSER_WORLD_MAX_SOURCE_CODE_UNITS, createBrowserWorld } from "./index.js";

// Guarded budget for route-planner scaling: 2,000 cohort members with continuous walking speeds
// (normal(1.34, 0.14)) plan commutes across a 42-place city (~1,750 ways, tram ring, mid-morning
// bridge and canal closures) with a 30-minute refresh cadence for one full day (1,440 ticks) in
// simfile/browser. All timing budgets are relative to the run's own median tick and a same-process
// 50-member calibration world so CI never flakes on runner speed while regressions that restore
// linear way scans, cache thrashing or redundant refresh wakes fail decisively.
const CALIBRATION_MEMBERS = 50, CALIBRATION_TICKS = 360;
const MEMBERS = 2000, TICKS = 1440;
const BUDGET = {
  sourceBytes: 16 * 1024,
  medianToCalibration: 5,
  meanToMedian: 8,
  unchangedRefreshMedianToMedian: 10,
  steadyPeakToMedian: 200,
  peakToMedian: 300,
  liveHeapMB: 60,
  eventsPerTick: 20
};

const measureCalibrationMedianMs = (): number => {
  const world = createBrowserWorld(routePlannerWorld(CALIBRATION_MEMBERS),
    { runId: "planner-bench-cal", ticks: CALIBRATION_TICKS });
  const times: number[] = [];
  for (let tick = 0; tick < CALIBRATION_TICKS; tick += 1) {
    const start = performance.now();
    world.step();
    times.push(performance.now() - start);
  }
  return summariseTicks(times).medianMs;
};

describe("route planner benchmark budget", () => {
  it(`runs ${MEMBERS} planner members with 30m refresh through a full day in simfile/browser within budget`, () => {
    const source = routePlannerWorld(MEMBERS);
    assert.ok(source.length < BUDGET.sourceBytes && source.length < BROWSER_WORLD_MAX_SOURCE_CODE_UNITS / 50, `${source.length} bytes`);
    const baseMedianMs = measureCalibrationMedianMs();
    const baseHeapMB = collectLiveHeapMB();
    const world = createBrowserWorld(source, { runId: "planner-bench", ticks: TICKS });
    const times: number[] = [];
    let events = 0, resting = 0;
    for (let tick = 0; tick < TICKS; tick += 1) {
      const start = performance.now();
      const step = world.step();
      times.push(performance.now() - start);
      events += step.events.length;
      if (tick === 180) resting = Object.values(step.sample.crowd!.at).reduce((sum, count) => sum + count, 0);
    }
    const summary = summariseTicks(times);
    // All 30m refresh ticks after tick 0 where closure state did not change (closures shift at 450, 510, 570, 630).
    const closureRefreshTicks = new Set([0, 450, 510, 570, 630]);
    const unchangedRefreshTimes: number[] = [];
    for (let tick = 30; tick < TICKS; tick += 30) {
      if (!closureRefreshTicks.has(tick)) unchangedRefreshTimes.push(times[tick]!);
    }
    const refreshSummary = summariseTicks(unchangedRefreshTimes);
    const liveHeapMB = Math.max(0, collectLiveHeapMB() - baseHeapMB);
    assert.equal(world.done, true);
    console.log(
      `route planner benchmark (${MEMBERS} members, ${TICKS} ticks, 30m refresh): ` +
      `calMedian=${baseMedianMs} ms, median=${summary.medianMs} ms, mean=${summary.meanMs} ms, p99=${summary.p99Ms} ms, ` +
      `unchangedRefreshMedian=${refreshSummary.medianMs} ms, steadyPeak=${summary.steadyPeakMs} ms, ` +
      `peak=${summary.peakMs} ms (tick ${summary.peakTick}), heap=${liveHeapMB.toFixed(1)} MB`
    );

    assert.equal(resting, MEMBERS, "at 03:00 every member is at rest, held only as a count");
    assert.ok(baseMedianMs > 0 && summary.medianMs > 0, `non-positive median (${baseMedianMs} ms, ${summary.medianMs} ms)`);
    assert.ok(summary.medianMs < BUDGET.medianToCalibration * baseMedianMs,
      `median ${summary.medianMs} ms vs ${CALIBRATION_MEMBERS}-member median ${baseMedianMs} ms`);
    assert.ok(summary.meanMs < BUDGET.meanToMedian * summary.medianMs,
      `mean ${summary.meanMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(refreshSummary.medianMs < BUDGET.unchangedRefreshMedianToMedian * summary.medianMs,
      `unchanged refresh median ${refreshSummary.medianMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.steadyPeakMs < BUDGET.steadyPeakToMedian * summary.medianMs,
      `peak after tick 0 ${summary.steadyPeakMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.peakMs < BUDGET.peakToMedian * summary.medianMs,
      `peak ${summary.peakMs} ms at tick ${summary.peakTick} vs median ${summary.medianMs} ms`);
    assert.ok(liveHeapMB < BUDGET.liveHeapMB, `${liveHeapMB.toFixed(1)} MB heap`);
    assert.ok(events / TICKS < BUDGET.eventsPerTick, `${events} events handed to the page`);
  });
});
