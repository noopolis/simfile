import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { collectLiveHeapMB } from "./browserWorld.test-helper.js";
import { summariseTicks } from "./cohortBenchmark.js";
import { BROWSER_WORLD_MAX_SOURCE_CODE_UNITS, createBrowserWorld } from "./index.js";
import { movementProfilesBenchmarkWorld } from "./movementProfilesBenchmark.js";

// Guarded budget for mixed multi-profile movement with signals: 5,000 cohort movers split across
// three profiles (foot with linked groups, hauler, shuttle with altitude band) plus cyclic timed
// openings live a full day (1,440 ticks at 1 m/tick) in `simfile/browser`.
const MEMBERS = 5000, TICKS = 1440;
const BUDGET = {
  sourceBytes: 12 * 1024,
  meanToMedian: 8,
  steadyPeakToMedian: 150,
  peakToMedian: 300,
  liveHeapMB: 80,
  eventsPerTick: 20
};

describe("mixed movement profiles with signals benchmark budget", () => {
  it(`runs ${MEMBERS} movers mixed across 3 profiles with timed openings through a full day in simfile/browser within budget`, () => {
    const source = movementProfilesBenchmarkWorld(MEMBERS);
    assert.ok(source.length < BUDGET.sourceBytes && source.length < BROWSER_WORLD_MAX_SOURCE_CODE_UNITS / 50, `${source.length} bytes`);
    const baseHeapMB = collectLiveHeapMB();
    const world = createBrowserWorld(source, { runId: "profiles-bench", ticks: TICKS });
    const times: number[] = [];
    const seenProfiles = new Set<string>();
    const seenCorridors = new Set<string>();
    let events = 0, resting = 0;
    for (let tick = 0; tick < TICKS; tick += 1) {
      const start = performance.now();
      const step = world.step();
      times.push(performance.now() - start);
      events += step.events.length;
      if (tick === 30) resting = Object.values(step.sample.crowd!.at).reduce((sum, count) => sum + count, 0);
      for (const p of Object.keys(step.sample.crowd?.byProfile ?? {})) seenProfiles.add(p);
      for (const c of Object.keys(step.sample.crowd?.byCorridor ?? {})) seenCorridors.add(c);
    }
    const summary = summariseTicks(times);
    const liveHeapMB = Math.max(0, collectLiveHeapMB() - baseHeapMB);
    assert.equal(world.done, true);
    console.log(
      `movement profiles benchmark (${MEMBERS} movers, 3 profiles, signals, ${TICKS} ticks): ` +
      `median=${summary.medianMs} ms, mean=${summary.meanMs} ms, p99=${summary.p99Ms} ms, ` +
      `steadyPeak=${summary.steadyPeakMs} ms, peak=${summary.peakMs} ms (tick ${summary.peakTick}), heap=${liveHeapMB.toFixed(1)} MB`
    );

    assert.equal(resting, MEMBERS, "at 00:30 every member is at rest, held only as a count");
    assert.deepEqual([...seenProfiles].sort(), ["foot", "hauler", "shuttle"], "all three profiles are sampled in crowd flows");
    assert.ok(seenCorridors.size >= 10, `corridor flows sampled across network (${seenCorridors.size} corridors)`);
    assert.ok(summary.medianMs > 0, `non-positive median (${summary.medianMs} ms)`);
    assert.ok(summary.meanMs < BUDGET.meanToMedian * summary.medianMs,
      `mean ${summary.meanMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.steadyPeakMs < BUDGET.steadyPeakToMedian * summary.medianMs,
      `peak after tick 0 ${summary.steadyPeakMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.peakMs < BUDGET.peakToMedian * summary.medianMs,
      `peak ${summary.peakMs} ms at tick ${summary.peakTick} vs median ${summary.medianMs} ms`);
    assert.ok(liveHeapMB < BUDGET.liveHeapMB, `${liveHeapMB.toFixed(1)} MB heap`);
    assert.ok(events / TICKS < BUDGET.eventsPerTick, `${events} events handed to the page`);
  });
});
