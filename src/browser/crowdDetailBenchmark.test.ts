import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSimfileTraceSession } from "../runtime/trace-session.js";
import { parseSimfileSource } from "../schema/parse.js";
import { collectLiveHeapMB } from "./browserWorld.test-helper.js";
import { crowdDetailWorld, summariseTicks } from "./cohortBenchmark.js";
import { BROWSER_WORLD_MAX_SOURCE_CODE_UNITS, createBrowserWorld } from "./index.js";

// Guarded budget for observer-driven crowd detail: 5,000 cohort members with `foot_spacing: 0.65`
// live a full day (1,440 ticks at 1 m/tick) in `simfile/browser`. One observer actor commutes
// through district 0 among local residents (full physical spacing), while the rest commute across
// distant districts (coarse, zero spacing work). All timing budgets are ratios against the run's
// own median tick (and a 50-member calibration world in the same process) so CI is never flaky.
const MEMBERS = 5000, TICKS = 1440;
const BUDGET = {
  sourceBytes: 8 * 1024,
  meanToMedian: 6,
  steadyPeakToMedian: 100,
  peakToMedian: 300,
  liveHeapMB: 250,
  eventsPerTick: 20
};

describe("crowd detail benchmark budget", () => {
  it(`runs ${MEMBERS} members with foot_spacing through a full day in simfile/browser within budget`, () => {
    const source = crowdDetailWorld(MEMBERS);
    assert.ok(source.length < BUDGET.sourceBytes && source.length < BROWSER_WORLD_MAX_SOURCE_CODE_UNITS / 100, `${source.length} bytes`);
    const baseHeapMB = collectLiveHeapMB();
    const world = createBrowserWorld(source, { runId: "crowd-bench", ticks: TICKS });
    const times: number[] = [];
    let events = 0, resting = 0;
    for (let tick = 0; tick < TICKS; tick += 1) {
      const start = performance.now();
      const step = world.step();
      times.push(performance.now() - start);
      events += step.events.length;
      if (tick === 30) resting = Object.values(step.sample.crowd!.at).reduce((sum, count) => sum + count, 0);
    }
    const summary = summariseTicks(times);
    const liveHeapMB = Math.max(0, collectLiveHeapMB() - baseHeapMB);
    assert.equal(world.done, true);
    console.log(
      `crowd detail benchmark (${MEMBERS} members, ${TICKS} ticks, foot_spacing=0.65): ` +
      `median=${summary.medianMs} ms, mean=${summary.meanMs} ms, p99=${summary.p99Ms} ms, ` +
      `steadyPeak=${summary.steadyPeakMs} ms, peak=${summary.peakMs} ms (tick ${summary.peakTick}), heap=${liveHeapMB.toFixed(1)} MB`
    );

    assert.equal(resting, MEMBERS, "at 00:30 every member is at rest, held only as a count");
    assert.ok(summary.medianMs > 0, `non-positive median (${summary.medianMs} ms)`);
    assert.ok(summary.meanMs < BUDGET.meanToMedian * summary.medianMs,
      `mean ${summary.meanMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.steadyPeakMs < BUDGET.steadyPeakToMedian * summary.medianMs,
      `peak after tick 0 ${summary.steadyPeakMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.peakMs < BUDGET.peakToMedian * summary.medianMs,
      `peak ${summary.peakMs} ms at tick ${summary.peakTick} vs median ${summary.medianMs} ms`);
    assert.ok(liveHeapMB < BUDGET.liveHeapMB, `${liveHeapMB} MB heap`);
    assert.ok(events / TICKS < BUDGET.eventsPerTick, `${events} events handed to the page`);

    // Verify local crowd near the observer ran full spacing while distant crowd did zero spacing work.
    const { simfile } = parseSimfileSource(crowdDetailWorld(200, { localCount: 40 }));
    const probe = createSimfileTraceSession(simfile, { runId: "crowd-census", seed: simfile.clock.seed, ticks: 650 });
    for (let tick = 0; tick < 650; tick += 1) probe.step();
    const census = probe.footCensus()!;
    assert.ok(census.byCohort.local!.full > 0 && census.byCohort.local!.spacingChecks > 0, "local crowd gets full spacing");
    assert.equal(census.byCohort.distant!.full, 0, "distant crowd runs zero full ticks");
    assert.equal(census.byCohort.distant!.spacingChecks, 0, "distant crowd runs zero spacing checks");
    assert.ok(census.byCohort.distant!.coarse > 0, "distant crowd completes its trips coarsely");
  });
});
