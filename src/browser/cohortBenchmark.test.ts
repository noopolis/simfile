import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { collectLiveHeapMB } from "./browserWorld.test-helper.js";
import { scaledSmallTown, summariseTicks } from "./cohortBenchmark.js";
import { BROWSER_WORLD_MAX_SOURCE_CODE_UNITS, createBrowserWorld } from "./index.js";

// The guarded budget behind the documented benchmark (scripts/cohort-benchmark.ts): five thousand
// residents of examples/small-town live two full days, past two midnights, at one minute a tick in
// simfile/browser. Timing limits are ratios against the same process (a 50-member calibration world
// and the run's own median tick) so noisy shared runners stay green while regressions that bring
// back per-tick member scans or midnight spikes still fail.
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [example, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };
const CALIBRATION_MEMBERS = 50, CALIBRATION_TICKS = 360;
const MEMBERS = 5000, TICKS = 2 * 1440 + 60;
const BUDGET = {
  sourceBytes: 8 * 1024,
  medianToCalibration: 5,
  meanToMedian: 6,
  midnightToMedian: 100,
  steadyPeakToMedian: 150,
  peakToMedian: 300,
  liveHeapMB: 250,
  eventsPerTick: 60
};

const measureCalibrationMedianMs = (): number => {
  const world = createBrowserWorld(scaledSmallTown(example, CALIBRATION_MEMBERS, { feet: false }),
    { runId: "bench-cal", ticks: CALIBRATION_TICKS, files });
  const times: number[] = [];
  for (let tick = 0; tick < CALIBRATION_TICKS; tick += 1) {
    const start = performance.now();
    world.step();
    times.push(performance.now() - start);
  }
  return summariseTicks(times).medianMs;
};

describe("cohort benchmark budget", () => {
  it(`runs ${MEMBERS} members through two days in the browser within budget, far under the source cap`, () => {
    const source = scaledSmallTown(example, MEMBERS, { feet: false });
    assert.ok(source.length < BUDGET.sourceBytes && source.length < BROWSER_WORLD_MAX_SOURCE_CODE_UNITS / 100, `${source.length} bytes`);
    const baseMedianMs = measureCalibrationMedianMs();
    const baseHeapMB = collectLiveHeapMB();
    const world = createBrowserWorld(source, { runId: "bench", ticks: TICKS, files });
    const times: number[] = [];
    let events = 0, resting = 0;
    for (let tick = 0; tick < TICKS; tick += 1) {
      const start = performance.now();
      const step = world.step();
      times.push(performance.now() - start);
      events += step.events.length;
      if (tick === 300) resting = Object.values(step.sample.crowd!.at).reduce((sum, count) => sum + count, 0);
    }
    const summary = summariseTicks(times);
    const midnightTicks = [1440, 2880] as const;
    const midnightMs = midnightTicks.map((tick) => Math.round(times[tick]! * 100) / 100);
    const liveHeapMB = Math.max(0, collectLiveHeapMB() - baseHeapMB);
    assert.equal(world.done, true);
    console.log(
      `cohort benchmark (${MEMBERS} members, ${TICKS} ticks): ` +
      `calMedian=${baseMedianMs} ms, median=${summary.medianMs} ms, mean=${summary.meanMs} ms, p99=${summary.p99Ms} ms, ` +
      `midnights=${midnightMs.join("/")} ms, steadyPeak=${summary.steadyPeakMs} ms, ` +
      `peak=${summary.peakMs} ms (tick ${summary.peakTick}), heap=${liveHeapMB.toFixed(1)} MB`
    );
    assert.equal(resting, MEMBERS, "at 05:00 every member is at rest, held only as a count");
    assert.ok(baseMedianMs > 0 && summary.medianMs > 0, `non-positive median (${baseMedianMs} ms, ${summary.medianMs} ms)`);
    // Most ticks wake only the few members something is due for, even at 100x the calibration cohort.
    assert.ok(summary.medianMs < BUDGET.medianToCalibration * baseMedianMs,
      `median ${summary.medianMs} ms vs ${CALIBRATION_MEMBERS}-member median ${baseMedianMs} ms`);
    assert.ok(summary.meanMs < BUDGET.meanToMedian * summary.medianMs,
      `mean ${summary.meanMs} ms vs median ${summary.medianMs} ms`);
    // Members learn of the next day's goals at their own time of day, not all at midnight.
    for (const midnight of midnightTicks) {
      const ms = Math.round(times[midnight]! * 100) / 100;
      assert.ok(times[midnight]! < BUDGET.midnightToMedian * summary.medianMs,
        `midnight tick ${midnight} took ${ms} ms vs median ${summary.medianMs} ms`);
    }
    assert.ok(summary.steadyPeakMs < BUDGET.steadyPeakToMedian * summary.medianMs,
      `peak after tick 0 ${summary.steadyPeakMs} ms vs median ${summary.medianMs} ms`);
    assert.ok(summary.peakMs < BUDGET.peakToMedian * summary.medianMs,
      `peak ${summary.peakMs} ms at tick ${summary.peakTick} vs median ${summary.medianMs} ms`);
    assert.ok(liveHeapMB < BUDGET.liveHeapMB, `${liveHeapMB} MB heap`);
    // The page gets place counts and the recorded trips, not every crowd event.
    assert.ok(events / TICKS < BUDGET.eventsPerTick, `${events} events handed to the page`);
  });
});
