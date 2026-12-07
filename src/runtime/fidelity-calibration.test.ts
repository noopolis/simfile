import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { routePlannerWorld } from "../browser/cohortBenchmark.js";
import { movementProfilesBenchmarkWorld } from "../browser/movementProfilesBenchmark.js";
import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { coarseLinkCapacity } from "./coarse-movement.js";
import {
  SPEC_CAPACITY_HOLD_TOL,
  assertCalibrationWithinSpec,
  assertEncounterRateWithinSpec,
  contendedCalibrationSource,
  extractMetrics,
  measureFullProximityRate,
  relDiff
} from "./fidelity-calibration.test-helper.js";
import { compileRuntime } from "./trace-compile.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";

const ANTS_DIR = new URL("../../examples/ants/", import.meta.url);
const SMALL_TOWN_DIR = new URL("../../examples/small-town/", import.meta.url);
const APRON_DIR = new URL("../../examples/apron/", import.meta.url);

const encounterCalibrationSource = (): string => {
  const offs: [number, number][] = [[0, 2], [2, 0], [0, -2], [-2, 0], [2, 2], [-2, -2]];
  const pts: string[] = ["n0: [0, 0]", "n1: [60, 0]", "n2: [120, 0]", "n3: [180, 0]", "n4: [240, 0]"];
  const ways: string[] = ['{ chain: "n0 - n1 - n2 - n3 - n4", width: 4, section: high_street }'];
  const fp: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const [dx, dy] = offs[i]!;
    pts.push(`p${i}: [${dx}, ${dy}]`, `h${i}: [${120 + dx}, ${dy}]`, `c${i}: [${240 + dx}, ${dy}]`);
    ways.push(`{ chain: "p${i} - n0", width: 3 }`, `{ chain: "h${i} - n2", width: 3 }`, `{ chain: "c${i} - n4", width: 3 }`);
    fp.push(`    a${i + 1}: { plaza: p${i}, hall: h${i}, cafe: c${i} }`);
  }
  return `simfile_version: "0.2"
name: encounter-cal
clock: { seed: enc-cal-1, tick: 1s, sim_per_tick: 10s }
places: { plaza: { at: n0 }, hall: { at: n2 }, cafe: { at: n4 } }
map:
  points: { ${pts.join(", ")} }
  ways:
    - ${ways.join("\n    - ")}
movement: { walk_speed: 1.4 }
navigation:
  foot_spacing: 0.65
  foot_starts: { a1: p0, a2: p1, a3: p2, a4: h3, a5: h4, a6: c5 }
  foot_places:
${fp.join("\n")}
policies: { walker: { kind: goal_seeker, margin: 1m } }
access: { pass: { senses: [sense:agenda, sense:here], affordances: [affordance:go] } }
presence: { a1: plaza, a2: plaza, a3: plaza, a4: hall, a5: hall, a6: cafe }
actors:
  a1: { policy: walker, access: pass, goals: [{ at: hall, by: "00:20", stay: 25m }, { at: cafe, by: "01:10", stay: 25m }, { at: plaza, by: "02:00", stay: 25m }, { at: hall, by: "02:50", stay: 25m }, { at: plaza, by: "03:40" }] }
  a2: { policy: walker, access: pass, goals: [{ at: cafe, by: "00:25", stay: 20m }, { at: hall, by: "01:10", stay: 25m }, { at: plaza, by: "02:05", stay: 20m }, { at: cafe, by: "02:55", stay: 25m }, { at: plaza, by: "03:45" }] }
  a3: { policy: walker, access: pass, goals: [{ at: hall, by: "00:22", stay: 25m }, { at: plaza, by: "01:15", stay: 20m }, { at: cafe, by: "02:05", stay: 25m }, { at: hall, by: "02:55", stay: 20m }, { at: plaza, by: "03:45" }] }
  a4: { policy: walker, access: pass, goals: [{ at: plaza, by: "00:20", stay: 25m }, { at: cafe, by: "01:15", stay: 20m }, { at: hall, by: "02:05", stay: 25m }, { at: plaza, by: "02:55", stay: 25m }, { at: hall, by: "03:45" }] }
  a5: { policy: walker, access: pass, goals: [{ at: cafe, by: "00:20", stay: 25m }, { at: plaza, by: "01:15", stay: 25m }, { at: hall, by: "02:05", stay: 20m }, { at: cafe, by: "02:55", stay: 25m }, { at: hall, by: "03:45" }] }
  a6: { policy: walker, access: pass, goals: [{ at: plaza, by: "00:25", stay: 25m }, { at: hall, by: "01:15", stay: 20m }, { at: plaza, by: "02:10", stay: 25m }, { at: hall, by: "02:55", stay: 25m }, { at: cafe, by: "03:45" }] }
`;
};

describe("coarse vs full calibration across genre-distinct fixtures", () => {
  it("calibrates ants (foraging colony) within Section 3 tolerances and replays byte-identically", async () => {
    const { simfile } = parseSimfileSource(await readFile(new URL("Simfile", ANTS_DIR), "utf8"), { path: "examples/ants/Simfile" });
    const ticks = 360;
    const fullTrace = runSimfileTrace(simfile, { runId: "cal-ants-full", seed: simfile.clock.seed, ticks, tripDetail: "everyone" });
    const coarseTrace = runSimfileTrace(simfile, { runId: "cal-ants-coarse", seed: simfile.clock.seed, ticks, tripDetail: "everyone", fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }] });
    const replayTrace = runSimfileTrace(simfile, { runId: "cal-ants-coarse", seed: simfile.clock.seed, ticks, tripDetail: "everyone", fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }] });
    assert.deepEqual(coarseTrace.events.map(stableStringify), replayTrace.events.map(stableStringify));

    const full = extractMetrics(simfile, fullTrace), coarse = extractMetrics(simfile, coarseTrace);
    const s = assertCalibrationWithinSpec("ants", full, coarse);
    console.log("calibration ants:", JSON.stringify({
      trips: [full.tripCount, coarse.tripCount],
      corridors: s.corridorRes.checked,
      maxDurErrPct: [+(Math.max(s.routeRes.maxMedErr, s.corridorRes.maxMedErr) * 100).toFixed(1), +(Math.max(s.routeRes.maxP90Err, s.corridorRes.maxP90Err) * 100).toFixed(1)],
      maxPlaceErrPct: [+(s.maxPlaceMeanErr * 100).toFixed(1), +(s.maxPlacePeakErr * 100).toFixed(1)],
      goalDiffPp: +(Math.max(s.goalDiff.met, s.goalDiff.late, s.goalDiff.missed) * 100).toFixed(2)
    }));
  });

  it("calibrates multi-district transit, route planner, full-capacity holds, and encounter rate", () => {
    const { simfile } = parseSimfileSource(routePlannerWorld(120, { capacity: 3, replan: true }));
    const ticks = 1440;
    const fullTrace = runSimfileTrace(simfile, { runId: "cal-rp-full", seed: simfile.clock.seed, ticks, tripDetail: "everyone" });
    const coarseTrace = runSimfileTrace(simfile, { runId: "cal-rp-coarse", seed: simfile.clock.seed, ticks, tripDetail: "everyone", fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }] });
    const full = extractMetrics(simfile, fullTrace), coarse = extractMetrics(simfile, coarseTrace);
    const fullProx = measureFullProximityRate(simfile, fullTrace, 3.0);
    const s = assertCalibrationWithinSpec("routePlanner(120,cap=3)", full, coarse);

    assert.ok(full.serviceBoardings > 0 && relDiff(coarse.serviceBoardings, full.serviceBoardings) <= SPEC_CAPACITY_HOLD_TOL);
    assert.ok(full.fullCapacityHolds > 0 && coarse.fullCapacityHolds > 0 && relDiff(coarse.fullCapacityHolds, full.fullCapacityHolds) <= SPEC_CAPACITY_HOLD_TOL,
      `fullCapacityHolds mismatch (coarse=${coarse.fullCapacityHolds}, full=${full.fullCapacityHolds})`);
    assert.ok(coarse.coarseEncounters > 0 && fullProx.count > 0);
    const rpRateRatio = assertEncounterRateWithinSpec("routePlanner(120,cap=3)", coarse.coarseEncounterRate, fullProx.ratePerActorHour);

    console.log("calibration routePlanner(120,cap=3):", JSON.stringify({
      buckets: { route: s.routeRes.checked, corridor: s.corridorRes.checked, profile: s.profileRes.checked },
      maxDurErrPct: [+(Math.max(s.routeRes.maxMedErr, s.corridorRes.maxMedErr) * 100).toFixed(1), +(Math.max(s.routeRes.maxP90Err, s.corridorRes.maxP90Err) * 100).toFixed(1)],
      maxPlaceErrPct: [+(s.maxPlaceMeanErr * 100).toFixed(1), +(s.maxPlacePeakErr * 100).toFixed(1)],
      boardings: [full.serviceBoardings, coarse.serviceBoardings],
      fullCapHolds: [full.fullCapacityHolds, coarse.fullCapacityHolds],
      encRateRatio: +rpRateRatio.toFixed(3)
    }));

    const session = createSimfileTraceSession(simfile, { runId: "cal-rp-handoff", seed: simfile.clock.seed, ticks: 600 });
    assert.equal(session.seek(480, { fidelity: "coarse" }).handoff?.ok, true);
    for (let t = 480; t < 600; t += 1) session.step();
    assert.equal(session.nextTick, 600);
  });

  it("calibrates multi-profile movement with timed openings and per-profile tolerances", () => {
    const { simfile } = parseSimfileSource(movementProfilesBenchmarkWorld(120));
    const ticks = 1440;
    const fullTrace = runSimfileTrace(simfile, { runId: "cal-mp-full", seed: simfile.clock.seed, ticks, tripDetail: "everyone" });
    const coarseTrace = runSimfileTrace(simfile, { runId: "cal-mp-coarse", seed: simfile.clock.seed, ticks, tripDetail: "everyone", fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }] });
    const full = extractMetrics(simfile, fullTrace), coarse = extractMetrics(simfile, coarseTrace);
    const s = assertCalibrationWithinSpec("movementProfiles(120)", full, coarse);
    assert.ok(Object.keys(full.byProfile).length >= 3, "expected >= 3 movement profiles evaluated individually");
    console.log("calibration movementProfiles(120):", JSON.stringify({
      profiles: Object.fromEntries(Object.entries(full.byProfile).map(([p, f]) => [p, { full: f, coarse: coarse.byProfile[p] }])),
      maxPlaceErrPct: [+(s.maxPlaceMeanErr * 100).toFixed(1), +(s.maxPlacePeakErr * 100).toFixed(1)],
      goalDiffPp: +(Math.max(s.goalDiff.met, s.goalDiff.late, s.goalDiff.missed) * 100).toFixed(2)
    }));
  });

  it("calibrates contended fixture (foot_spacing on, peak link load above capacity, shared stops) within Section 3 tolerances", () => {
    const { simfile } = parseSimfileSource(contendedCalibrationSource());
    const nav = compileRuntime(simfile).clearance!.navigation!;
    const gateLink = simfile.navigation!.links.find((l) => l[2] === "market_gate")!;
    const gateCapacity = coarseLinkCapacity(nav, gateLink[0], gateLink[1]);

    const ticks = 1440;
    const fullTrace = runSimfileTrace(simfile, { runId: "cal-cont-full", seed: simfile.clock.seed, ticks, tripDetail: "everyone" });
    const coarseTrace = runSimfileTrace(simfile, {
      runId: "cal-cont-coarse",
      seed: simfile.clock.seed,
      ticks,
      tripDetail: "everyone",
      fidelitySchedule: [{ from_tick: 0, to_tick: ticks, level: "coarse" }]
    });

    // Prove genuine link contention above capacity AND co-located shared-stop dwell at peak.
    let peakGateDirectedLoad = 0;
    let sharedStopCoLocatedTicks = 0;
    for (const sample of coarseTrace.samples) {
      let westToCentral = 0, centralToWest = 0;
      for (const tr of sample.transit) {
        if (tr.corridor !== "market_gate") continue;
        if (tr.from === "west") westToCentral += 1;
        else centralToWest += 1;
      }
      peakGateDirectedLoad = Math.max(peakGateDirectedLoad, westToCentral, centralToWest);
      const bw = sample.bodies?.find((b) => b.id === "bus_w");
      const be = sample.bodies?.find((b) => b.id === "bus_e");
      if (bw?.stop === "sm_w" && be?.stop === "sm_e") sharedStopCoLocatedTicks += 1;
    }
    assert.ok(
      peakGateDirectedLoad > gateCapacity,
      `expected peak market_gate load > capacity (${peakGateDirectedLoad} vs ${gateCapacity.toFixed(2)})`
    );
    assert.ok(sharedStopCoLocatedTicks > 0, "expected shared stop s_mid to see co-located dwell ticks across lines");

    const full = extractMetrics(simfile, fullTrace), coarse = extractMetrics(simfile, coarseTrace);
    const fullProx = measureFullProximityRate(simfile, fullTrace, 3.0);
    const s = assertCalibrationWithinSpec("contended-cal", full, coarse);

    const boardingErr = relDiff(coarse.serviceBoardings, full.serviceBoardings);
    const holdsErr = relDiff(coarse.fullCapacityHolds, full.fullCapacityHolds);
    assert.ok(full.serviceBoardings > 0 && boardingErr <= SPEC_CAPACITY_HOLD_TOL, `boardings diff ${(boardingErr * 100).toFixed(1)}% > 15%`);
    assert.ok(full.fullCapacityHolds > 0 && coarse.fullCapacityHolds > 0 && holdsErr <= SPEC_CAPACITY_HOLD_TOL,
      `fullCapacityHolds diff ${(holdsErr * 100).toFixed(1)}% > 15% (coarse=${coarse.fullCapacityHolds}, full=${full.fullCapacityHolds})`);
    assert.ok(coarse.coarseEncounters > 0 && fullProx.count > 0);
    const encRatio = assertEncounterRateWithinSpec("contended-cal", coarse.coarseEncounterRate, fullProx.ratePerActorHour);

    // Mid-peak handoff verifies all invariants under real pedestrian and shared-stop contention.
    const session = createSimfileTraceSession(simfile, { runId: "cal-cont-ho", seed: simfile.clock.seed, ticks: 260 });
    const seek = session.seek(138, { fidelity: "coarse" });
    assert.equal(seek.handoff?.ok, true);
    assert.ok((seek.handoff?.stats.materializedMovers ?? 0) > 10, "mid-peak handoff materialized active foot movers");
    for (let t = 138; t < 260; t += 1) session.step();
    assert.equal(session.nextTick, 260);

    console.log("calibration contended:", JSON.stringify({
      peakGateLoadRatio: +(peakGateDirectedLoad / gateCapacity).toFixed(2),
      sharedStopCoLocatedTicks,
      maxDurErrPct: {
        routeMed: +(s.routeRes.maxMedErr * 100).toFixed(1),
        routeP90: +(s.routeRes.maxP90Err * 100).toFixed(1),
        corridorMed: +(s.corridorRes.maxMedErr * 100).toFixed(1),
        corridorP90: +(s.corridorRes.maxP90Err * 100).toFixed(1)
      },
      maxPlaceErrPct: {
        mean: +(s.maxPlaceMeanErr * 100).toFixed(1),
        peak: +(s.maxPlacePeakErr * 100).toFixed(1),
        cohortMean: +(s.maxCohortMeanErr * 100).toFixed(1),
        cohortPeak: +(s.maxCohortPeakErr * 100).toFixed(1)
      },
      goalDiffPp: +(Math.max(s.goalDiff.met, s.goalDiff.late, s.goalDiff.missed) * 100).toFixed(2),
      boardings: { full: full.serviceBoardings, coarse: coarse.serviceBoardings, errPct: +(boardingErr * 100).toFixed(1) },
      fullCapHolds: { full: full.fullCapacityHolds, coarse: coarse.fullCapacityHolds, errPct: +(holdsErr * 100).toFixed(1) },
      encRatePerActorHr: { fullProx: +fullProx.ratePerActorHour.toFixed(3), coarse: +coarse.coarseEncounterRate.toFixed(3), ratio: +encRatio.toFixed(3) }
    }));
  });

  it("compares rest_capacity holds and encounter rate per actor-hour full vs coarse, plus clean handoff", async () => {
    const st = parseSimfileSource(await readFile(new URL("Simfile", SMALL_TOWN_DIR), "utf8"), {
      path: "examples/small-town/Simfile", files: { "./town.geojson": await readFile(new URL("town.geojson", SMALL_TOWN_DIR), "utf8") }
    }).simfile;
    const stSession = createSimfileTraceSession(st, { runId: "st-ho", seed: st.clock.seed, ticks: 100 });
    assert.equal(stSession.seek(50, { fidelity: "coarse" }).handoff?.ok, true);
    for (let t = 50; t < 100; t += 1) stSession.step();

    const apron = parseSimfileSource(await readFile(new URL("Simfile", APRON_DIR), "utf8"), { path: "examples/apron/Simfile" }).simfile;
    const apronSession = createSimfileTraceSession(apron, { runId: "ap-ho", seed: apron.clock.seed, ticks: 100 });
    assert.equal(apronSession.seek(50, { fidelity: "coarse" }).handoff?.ok, true);
    for (let t = 50; t < 100; t += 1) apronSession.step();

    const capWorld = parseSimfileSource(`
simfile_version: "0.2"
name: rest-cap-cal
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
policies: { goer: { kind: goal_seeker } }
presence: { r1: bay, r2: bay, r3: bay }
actors:
  r1: { policy: goer, access: rover_pass, goals: [{ at: pad, by: "00:01", stay: 1m }, { at: bay, not_before: "00:03" }] }
  r2: { policy: goer, access: rover_pass, goals: [{ at: pad, by: "00:01", stay: 1m }, { at: bay, not_before: "00:04" }] }
  r3: { policy: goer, access: rover_pass, goals: [{ at: pad, by: "00:02", stay: 1m }, { at: bay, not_before: "00:05" }] }
`).simfile;
    const capFull = extractMetrics(capWorld, runSimfileTrace(capWorld, { runId: "rc-f", seed: "rc-1", ticks: 40 }));
    const capCoarse = extractMetrics(capWorld, runSimfileTrace(capWorld, { runId: "rc-c", seed: "rc-1", ticks: 40, fidelitySchedule: [{ from_tick: 0, to_tick: 40, level: "coarse" }] }));
    assert.ok(capFull.restCapacityHolds > 0 && capCoarse.restCapacityHolds > 0);
    assert.ok(relDiff(capCoarse.restCapacityHolds, capFull.restCapacityHolds) <= SPEC_CAPACITY_HOLD_TOL,
      `rest_capacity holds mismatch (coarse=${capCoarse.restCapacityHolds}, full=${capFull.restCapacityHolds})`);
    const capSeek = createSimfileTraceSession(capWorld, { runId: "rc-ho", seed: "rc-1", ticks: 25 }).seek(8, { fidelity: "coarse" });
    assert.equal(capSeek.handoff?.ok, true);
    assert.equal(capSeek.sample.occupancy.pad?.length, 1);

    const encWorld = parseSimfileSource(encounterCalibrationSource()).simfile;
    const encFullTrace = runSimfileTrace(encWorld, { runId: "ec-f", seed: "enc-cal-1", ticks: 1440 });
    const encCoarseTrace = runSimfileTrace(encWorld, { runId: "ec-c", seed: "enc-cal-1", ticks: 1440, fidelitySchedule: [{ from_tick: 0, to_tick: 1440, level: "coarse" }] });
    const encFull = extractMetrics(encWorld, encFullTrace), encCoarse = extractMetrics(encWorld, encCoarseTrace);
    const encSummary = assertCalibrationWithinSpec("encounter-cal", encFull, encCoarse);
    const encProx = measureFullProximityRate(encWorld, encFullTrace, 3.0);
    assert.ok(encCoarse.coarseEncounters > 0 && encProx.count > 0);
    const rateRatio = assertEncounterRateWithinSpec("encounter-cal", encCoarse.coarseEncounterRate, encProx.ratePerActorHour);
    console.log("calibration rest_capacity & encounters:", JSON.stringify({
      restCapHolds: [capFull.restCapacityHolds, capCoarse.restCapacityHolds],
      encDurMaxErrPct: [+(encSummary.corridorRes.maxMedErr * 100).toFixed(1), +(encSummary.corridorRes.maxP90Err * 100).toFixed(1)],
      encPlaceMaxErrPct: [+(encSummary.maxPlaceMeanErr * 100).toFixed(1), +(encSummary.maxPlacePeakErr * 100).toFixed(1)],
      encRatePerActorHr: { fullProx: +encProx.ratePerActorHour.toFixed(3), coarse: +encCoarse.coarseEncounterRate.toFixed(3), ratio: +rateRatio.toFixed(3) }
    }));
  });
});
