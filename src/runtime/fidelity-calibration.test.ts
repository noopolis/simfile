import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { routePlannerWorld } from "../browser/cohortBenchmark.js";
import { movementProfilesBenchmarkWorld } from "../browser/movementProfilesBenchmark.js";
import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { RuntimeTrace } from "./types.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";

const ANTS_DIR = new URL("../../examples/ants/", import.meta.url);
const SMALL_TOWN_DIR = new URL("../../examples/small-town/", import.meta.url);
const APRON_DIR = new URL("../../examples/apron/", import.meta.url);

interface CalibrationMetrics {
  medianDuration: number;
  p90Duration: number;
  tripCount: number;
  meanPlaceOccupancy: Record<string, number>;
  peakPlaceOccupancy: Record<string, number>;
  goalRates: { met: number; late: number; missed: number; total: number };
  serviceBoardings: number;
  fullCapacityHolds: number;
  coarseEncounters: number;
}

const quantile = (sorted: readonly number[], q: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;

const relDiff = (a: number, b: number): number => Math.abs(a - b) / Math.max(1, Math.abs(b));

const extractMetrics = (trace: RuntimeTrace): CalibrationMetrics => {
  const leftTick = new Map<string, number>();
  const durations: number[] = [];
  let met = 0, late = 0, missed = 0, boardings = 0, coarseEncounters = 0;

  for (const event of trace.events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const tick = typeof payload.tick === "number" ? payload.tick : 0;
    if (event.kind === "presence.left") {
      leftTick.set(event.actor, tick);
    } else if (event.kind === "presence.arrived") {
      const started = leftTick.get(event.actor);
      if (started !== undefined && tick > started) {
        durations.push(tick - started);
        leftTick.delete(event.actor);
      }
    } else if (event.kind === "goal.met") met += 1;
    else if (event.kind === "goal.late") late += 1;
    else if (event.kind === "goal.missed") missed += 1;
    else if (event.kind === "service.boarded") boardings += 1;
    else if (event.kind.startsWith("encounter.")) coarseEncounters += 1;
  }
  durations.sort((a, b) => a - b);

  const sumOcc: Record<string, number> = {};
  const peakOcc: Record<string, number> = {};
  let fullCapacityHolds = 0;

  for (const sample of trace.samples) {
    const totals: Record<string, number> = {};
    for (const [place, actors] of Object.entries(sample.occupancy)) totals[place] = (totals[place] ?? 0) + actors.length;
    for (const [place, count] of Object.entries(sample.crowd?.at ?? {})) totals[place] = (totals[place] ?? 0) + count;
    for (const [place, count] of Object.entries(totals)) {
      sumOcc[place] = (sumOcc[place] ?? 0) + count;
      peakOcc[place] = Math.max(peakOcc[place] ?? 0, count);
    }
    for (const tr of sample.transit) if (tr.full) fullCapacityHolds += 1;
  }

  const n = Math.max(1, trace.samples.length);
  const meanPlaceOccupancy = Object.fromEntries(Object.entries(sumOcc).map(([p, v]) => [p, v / n]));
  const totalGoals = met + late + missed;
  return {
    medianDuration: quantile(durations, 0.5),
    p90Duration: quantile(durations, 0.9),
    tripCount: durations.length,
    meanPlaceOccupancy,
    peakPlaceOccupancy: peakOcc,
    goalRates: {
      met: totalGoals ? met / totalGoals : 1,
      late: totalGoals ? late / totalGoals : 0,
      missed: totalGoals ? missed / totalGoals : 0,
      total: totalGoals
    },
    serviceBoardings: boardings,
    fullCapacityHolds,
    coarseEncounters
  };
};

const assertCalibrationWithinSpec = (label: string, full: CalibrationMetrics, coarse: CalibrationMetrics): void => {
  assert.ok(full.tripCount > 10 && coarse.tripCount > 10, `${label}: expected > 10 trips`);
  assert.ok(relDiff(coarse.medianDuration, full.medianDuration) <= 0.15,
    `${label}: median duration diff > 15% (coarse=${coarse.medianDuration}, full=${full.medianDuration})`);
  assert.ok(relDiff(coarse.p90Duration, full.p90Duration) <= 0.15,
    `${label}: p90 duration diff > 15% (coarse=${coarse.p90Duration}, full=${full.p90Duration})`);

  const totalPop = Object.values(full.meanPlaceOccupancy).reduce((sum, v) => sum + v, 0);
  for (const place of Object.keys(full.meanPlaceOccupancy)) {
    const meanErr = Math.abs((coarse.meanPlaceOccupancy[place] ?? 0) - full.meanPlaceOccupancy[place]!) / Math.max(1, totalPop);
    const peakErr = Math.abs((coarse.peakPlaceOccupancy[place] ?? 0) - (full.peakPlaceOccupancy[place] ?? 0)) / Math.max(1, totalPop);
    assert.ok(meanErr <= 0.10, `${label}: mean occupancy diff at ${place} = ${meanErr.toFixed(4)} > 0.10`);
    assert.ok(peakErr <= 0.10, `${label}: peak occupancy diff at ${place} = ${peakErr.toFixed(4)} > 0.10`);
  }

  assert.ok(Math.abs(coarse.goalRates.met - full.goalRates.met) <= 0.05,
    `${label}: goal.met diff > 5pp (coarse=${coarse.goalRates.met}, full=${full.goalRates.met})`);
  assert.ok(Math.abs(coarse.goalRates.late - full.goalRates.late) <= 0.05,
    `${label}: goal.late diff > 5pp (coarse=${coarse.goalRates.late}, full=${full.goalRates.late})`);
  assert.ok(Math.abs(coarse.goalRates.missed - full.goalRates.missed) <= 0.05,
    `${label}: goal.missed diff > 5pp (coarse=${coarse.goalRates.missed}, full=${full.goalRates.missed})`);
};

describe("coarse vs full calibration across genre-distinct fixtures", () => {
  it("calibrates ants (foraging colony) within spec tolerances and replays byte-identically", async () => {
    const source = await readFile(new URL("Simfile", ANTS_DIR), "utf8");
    const { simfile } = parseSimfileSource(source, { path: "examples/ants/Simfile" });
    const ticks = 360;

    const fullTrace = runSimfileTrace(simfile, { runId: "cal-ants-full", seed: simfile.clock.seed, ticks });
    const coarseTrace = runSimfileTrace(simfile, {
      runId: "cal-ants-coarse", seed: simfile.clock.seed, ticks,
      fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }]
    });
    const replayTrace = runSimfileTrace(simfile, {
      runId: "cal-ants-coarse", seed: simfile.clock.seed, ticks,
      fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }]
    });
    assert.deepEqual(coarseTrace.events.map(stableStringify), replayTrace.events.map(stableStringify));

    const full = extractMetrics(fullTrace);
    const coarse = extractMetrics(coarseTrace);
    console.log("calibration ants:", JSON.stringify({
      med: [full.medianDuration, coarse.medianDuration],
      p90: [full.p90Duration, coarse.p90Duration],
      goalMet: [full.goalRates.met, coarse.goalRates.met],
      trips: [full.tripCount, coarse.tripCount]
    }));
    assertCalibrationWithinSpec("ants", full, coarse);
  });

  it("calibrates multi-district transit + route planner + capacity within spec tolerances", () => {
    const { simfile } = parseSimfileSource(routePlannerWorld(120, { capacity: 15, replan: true }));
    const ticks = 1440;

    const fullTrace = runSimfileTrace(simfile, { runId: "cal-rp-full", seed: simfile.clock.seed, ticks });
    const coarseTrace = runSimfileTrace(simfile, {
      runId: "cal-rp-coarse", seed: simfile.clock.seed, ticks,
      fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }]
    });

    const full = extractMetrics(fullTrace);
    const coarse = extractMetrics(coarseTrace);
    console.log("calibration routePlanner(120):", JSON.stringify({
      med: [full.medianDuration, coarse.medianDuration],
      p90: [full.p90Duration, coarse.p90Duration],
      goalMet: [full.goalRates.met, coarse.goalRates.met],
      boardings: [full.serviceBoardings, coarse.serviceBoardings],
      encounters: coarse.coarseEncounters
    }));
    assertCalibrationWithinSpec("routePlanner(120)", full, coarse);
    assert.ok(relDiff(coarse.serviceBoardings, full.serviceBoardings) <= 0.15,
      `service boardings diff: coarse=${coarse.serviceBoardings}, full=${full.serviceBoardings}`);
    assert.ok(coarse.coarseEncounters > 0, "emits co-presence encounters in coarse spans");

    // Mid-run handoff into full runs cleanly to completion.
    const session = createSimfileTraceSession(simfile, { runId: "cal-rp-handoff", seed: simfile.clock.seed, ticks: 600 });
    const seek = session.seek(480, { fidelity: "coarse" });
    assert.equal(seek.handoff?.ok, true);
    for (let t = 480; t < 600; t += 1) session.step();
    assert.equal(session.nextTick, 600);
  });

  it("calibrates multi-profile movement with timed openings and linked groups within spec tolerances", () => {
    const { simfile } = parseSimfileSource(movementProfilesBenchmarkWorld(120));
    const ticks = 1440;

    const fullTrace = runSimfileTrace(simfile, { runId: "cal-mp-full", seed: simfile.clock.seed, ticks });
    const coarseTrace = runSimfileTrace(simfile, {
      runId: "cal-mp-coarse", seed: simfile.clock.seed, ticks,
      fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }]
    });

    const full = extractMetrics(fullTrace);
    const coarse = extractMetrics(coarseTrace);
    console.log("calibration movementProfiles(120):", JSON.stringify({
      med: [full.medianDuration, coarse.medianDuration],
      p90: [full.p90Duration, coarse.p90Duration],
      goalMet: [full.goalRates.met, coarse.goalRates.met],
      encounters: coarse.coarseEncounters
    }));
    assertCalibrationWithinSpec("movementProfiles(120)", full, coarse);
    assert.ok(coarse.coarseEncounters > 0);
  });

  it("enforces rest_capacity holds and clean coarse-to-full handoff on small-town and apron", async () => {
    const stSource = await readFile(new URL("Simfile", SMALL_TOWN_DIR), "utf8");
    const stGeo = await readFile(new URL("town.geojson", SMALL_TOWN_DIR), "utf8");
    const st = parseSimfileSource(stSource, { path: "examples/small-town/Simfile", files: { "./town.geojson": stGeo } }).simfile;
    const stSession = createSimfileTraceSession(st, { runId: "st-ho", seed: st.clock.seed, ticks: 100 });
    const stSeek = stSession.seek(50, { fidelity: "coarse" });
    assert.equal(stSeek.handoff?.ok, true);
    for (let t = 50; t < 100; t += 1) stSession.step();

    const apronSource = await readFile(new URL("Simfile", APRON_DIR), "utf8");
    const apron = parseSimfileSource(apronSource, { path: "examples/apron/Simfile" }).simfile;
    const apronSession = createSimfileTraceSession(apron, { runId: "ap-ho", seed: apron.clock.seed, ticks: 100 });
    const apronSeek = apronSession.seek(50, { fidelity: "coarse" });
    assert.equal(apronSeek.handoff?.ok, true);
    for (let t = 50; t < 100; t += 1) apronSession.step();

    // Verify rest_capacity hold is preserved across coarse stepping and handoff.
    const capWorld = parseSimfileSource(`
simfile_version: "0.2"
name: rest-cap-coarse
clock: { seed: rc-1, tick: 1s, sim_per_tick: 10s }
places:
  bay: { at: n0, classes: [dock] }
  pad: { at: n1, classes: [dock], rest_capacity: { rover: 1 } }
map:
  points: { n0: [0, 0], n1: [40, 0] }
  ways: [{ chain: "n0 - n1", classes: [lane] }]
movement_profiles:
  rover: { speed: 4, classes: [lane], rest_classes: [dock] }
access:
  rover_pass: { senses: [sense:agenda, sense:here], affordances: [affordance:go], profile: rover }
policies:
  goer: { kind: goal_seeker }
presence: { r1: bay, r2: bay }
actors:
  r1: { policy: goer, access: rover_pass, goals: [{ at: pad, by: "00:01" }] }
  r2: { policy: goer, access: rover_pass, goals: [{ at: pad, by: "00:01" }] }
`).simfile;
    const capSession = createSimfileTraceSession(capWorld, { runId: "rc-1", seed: "rc-1", ticks: 20 });
    const capSeek = capSession.seek(10, { fidelity: "coarse" });
    assert.equal(capSeek.handoff?.ok, true);
    assert.equal(capSeek.sample.occupancy.pad?.length, 1, "rest_capacity=1 admits only one rover in coarse");
    assert.equal(capSeek.sample.transit.some((tr) => tr.full === true), true, "second rover held with full=true");
  });
});
