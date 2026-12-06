import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { routePlannerWorld } from "../browser/cohortBenchmark.js";
import { movementProfilesBenchmarkWorld } from "../browser/movementProfilesBenchmark.js";
import { parseDurationSeconds } from "../kernel/duration.js";
import { stableStringify } from "../ledger/stable.js";
import { DEFAULT_ENCOUNTERS } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { parseSimfileSource } from "../schema/parse.js";
import { resolveMovementProfile } from "../schema/profiles.js";
import { parseClockSpec } from "./clock.js";
import type { RuntimeTrace } from "./types.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";

const ANTS_DIR = new URL("../../examples/ants/", import.meta.url);
const SMALL_TOWN_DIR = new URL("../../examples/small-town/", import.meta.url);
const APRON_DIR = new URL("../../examples/apron/", import.meta.url);

interface BucketStats { count: number; median: number; p90: number; }
interface CalibrationMetrics {
  tripCount: number;
  byRoute: Record<string, BucketStats>;
  byCorridor: Record<string, BucketStats>;
  byProfile: Record<string, BucketStats>;
  meanPlaceOccupancy: Record<string, number>;
  peakPlaceOccupancy: Record<string, number>;
  meanCohortCounts: Record<string, number>;
  peakCohortCounts: Record<string, number>;
  goalRates: { met: number; late: number; missed: number; total: number };
  serviceBoardings: number;
  fullCapacityHolds: number;
  restCapacityHolds: number;
  coarseEncounters: number;
  coarseEncounterRate: number;
}

const quantile = (sorted: readonly number[], q: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
const relDiff = (a: number, b: number): number => Math.abs(a - b) / Math.max(1, Math.abs(b));

const summarizeBuckets = (map: ReadonlyMap<string, number[]>): Record<string, BucketStats> => {
  const out: Record<string, BucketStats> = {};
  for (const [key, values] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const sorted = [...values].sort((a, b) => a - b);
    out[key] = { count: sorted.length, median: quantile(sorted, 0.5), p90: quantile(sorted, 0.9) };
  }
  return out;
};

const extractMetrics = (simfile: Simfile, trace: RuntimeTrace): CalibrationMetrics => {
  const clock = parseClockSpec(simfile.clock);
  const simHours = Math.max(1e-6, (trace.samples.length * clock.simPerTickSeconds) / 3600);
  const watchedCount = Math.max(1, new Set([...Object.keys(simfile.presence), ...Object.keys(simfile.actors ?? {})]).size);
  const profileCache = new Map<string, string>();
  const profileOf = (actor: string): string => {
    let p = profileCache.get(actor);
    if (!p) { p = resolveMovementProfile(simfile, actor).id ?? "default"; profileCache.set(actor, p); }
    return p;
  };

  const sumOcc: Record<string, number> = {}, peakOcc: Record<string, number> = {};
  const sumCoh: Record<string, number> = {}, peakCoh: Record<string, number> = {};
  let fullCapacityHolds = 0, restCapacityHolds = 0;

  for (const sample of trace.samples) {
    const totals: Record<string, number> = {};
    for (const [place, actors] of Object.entries(sample.occupancy)) totals[place] = (totals[place] ?? 0) + actors.length;
    for (const [place, count] of Object.entries(sample.crowd?.at ?? {})) {
      totals[place] = (totals[place] ?? 0) + count;
      sumCoh[place] = (sumCoh[place] ?? 0) + count;
      peakCoh[place] = Math.max(peakCoh[place] ?? 0, count);
    }
    for (const [place, count] of Object.entries(totals)) {
      sumOcc[place] = (sumOcc[place] ?? 0) + count;
      peakOcc[place] = Math.max(peakOcc[place] ?? 0, count);
    }
    for (const tr of sample.transit) {
      if (!tr.full) continue;
      if (tr.service) fullCapacityHolds += 1;
      else if (tr.navigation === "full") restCapacityHolds += 1;
      else fullCapacityHolds += 1;
    }
  }

  const leftInfo = new Map<string, { tick: number; route: string; from: string; to: string; profile: string }>();
  const byRoute = new Map<string, number[]>(), byCorridor = new Map<string, number[]>(), byProfile = new Map<string, number[]>();
  let tripCount = 0, met = 0, late = 0, missed = 0, boardings = 0, coarseEncounters = 0;
  const pushBucket = (map: Map<string, number[]>, key: string, val: number) => {
    const arr = map.get(key);
    if (arr) arr.push(val); else map.set(key, [val]);
  };

  for (const event of trace.events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const tick = typeof payload.tick === "number" ? payload.tick : 0;
    if (event.kind === "presence.left") {
      leftInfo.set(event.actor, {
        tick,
        route: typeof payload.route === "string" ? payload.route : "walk",
        from: typeof payload.from === "string" ? payload.from : event.target,
        to: typeof payload.to === "string" ? payload.to : "",
        profile: profileOf(event.actor)
      });
    } else if (event.kind === "presence.arrived") {
      const started = leftInfo.get(event.actor);
      if (started !== undefined && tick > started.tick) {
        const dur = tick - started.tick;
        tripCount += 1;
        pushBucket(byRoute, started.route, dur);
        pushBucket(byProfile, started.profile, dur);
        const dest = typeof payload.place === "string" ? payload.place : started.to;
        const corridor = typeof payload.service === "string" ? payload.service : `${started.from}->${dest}`;
        pushBucket(byCorridor, corridor, dur);
        leftInfo.delete(event.actor);
      }
    } else if (event.kind === "goal.met") met += 1;
    else if (event.kind === "goal.late") late += 1;
    else if (event.kind === "goal.missed") missed += 1;
    else if (event.kind === "service.boarded") boardings += 1;
    else if (event.kind.startsWith("encounter.")) coarseEncounters += 1;
  }

  const n = Math.max(1, trace.samples.length), totalGoals = met + late + missed;
  return {
    tripCount,
    byRoute: summarizeBuckets(byRoute),
    byCorridor: summarizeBuckets(byCorridor),
    byProfile: summarizeBuckets(byProfile),
    meanPlaceOccupancy: Object.fromEntries(Object.entries(sumOcc).map(([p, v]) => [p, v / n])),
    peakPlaceOccupancy: peakOcc,
    meanCohortCounts: Object.fromEntries(Object.entries(sumCoh).map(([p, v]) => [p, v / n])),
    peakCohortCounts: peakCoh,
    goalRates: { met: totalGoals ? met / totalGoals : 1, late: totalGoals ? late / totalGoals : 0, missed: totalGoals ? missed / totalGoals : 0, total: totalGoals },
    serviceBoardings: boardings,
    fullCapacityHolds,
    restCapacityHolds,
    coarseEncounters,
    coarseEncounterRate: coarseEncounters / (watchedCount * simHours)
  };
};

/** Counts proximity pairs (`dist <= radiusMeters`, cooldown-gated) per watched actor-hour in a `full` trace. */
const measureFullProximityRate = (simfile: Simfile, fullTrace: RuntimeTrace, radiusMeters = 3.0): { count: number; ratePerActorHour: number } => {
  const clock = parseClockSpec(simfile.clock);
  const simHours = Math.max(1e-6, (fullTrace.samples.length * clock.simPerTickSeconds) / 3600);
  const watched = new Set([...Object.keys(simfile.presence), ...Object.keys(simfile.actors ?? {})]);
  if (watched.size === 0) return { count: 0, ratePerActorHour: 0 };
  const cooldownSec = parseDurationSeconds(simfile.fidelity?.encounters?.cooldown ?? DEFAULT_ENCOUNTERS.cooldown);
  const cooldownTicks = Math.max(0, Math.round(cooldownSec / Math.max(1e-6, clock.simPerTickSeconds)));
  const nodes = simfile.navigation?.nodes ?? [];
  const placePos: Record<string, readonly number[]> = {};
  for (const [pl, spec] of Object.entries(simfile.places)) if (spec.at !== undefined && nodes[spec.at]) placePos[pl] = nodes[spec.at]!;

  const lastPair = new Map<string, number>();
  let count = 0;
  for (const sample of fullTrace.samples) {
    const t = sample.tick;
    const pts: { actor: string; x: number; z: number }[] = [];
    for (const tr of sample.transit) if (tr.at) pts.push({ actor: tr.agent, x: tr.at[0], z: tr.at[2] });
    for (const [pl, actors] of Object.entries(sample.occupancy)) {
      const p = placePos[pl];
      if (!p) continue;
      for (const actor of actors) pts.push({ actor, x: p[0], z: p[2] });
    }
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i]!;
      for (let j = i + 1; j < pts.length; j += 1) {
        const b = pts[j]!;
        if (!watched.has(a.actor) && !watched.has(b.actor)) continue;
        if (Math.hypot(a.x - b.x, a.z - b.z) > radiusMeters) continue;
        const key = a.actor < b.actor ? `${a.actor}\u0000${b.actor}` : `${b.actor}\u0000${a.actor}`;
        const prev = lastPair.get(key);
        if (prev !== undefined && t - prev < cooldownTicks) continue;
        lastPair.set(key, t);
        count += 1;
      }
    }
  }
  return { count, ratePerActorHour: count / (watched.size * simHours) };
};

const assertDurationBucketsWithinSpec = (
  label: string, dimension: string,
  full: Readonly<Record<string, BucketStats>>, coarse: Readonly<Record<string, BucketStats>>
) => {
  let maxMedErr = 0, maxP90Err = 0, checked = 0;
  for (const [key, f] of Object.entries(full)) {
    if (f.count < 3) continue;
    const c = coarse[key];
    assert.ok(c && c.count >= 3, `${label} ${dimension}[${key}]: missing coarse trips (full=${f.count}, coarse=${c?.count ?? 0})`);
    const medErr = relDiff(c.median, f.median), p90Err = relDiff(c.p90, f.p90);
    maxMedErr = Math.max(maxMedErr, medErr); maxP90Err = Math.max(maxP90Err, p90Err); checked += 1;
    assert.ok(medErr <= 0.15, `${label} ${dimension}[${key}] median diff ${(medErr * 100).toFixed(1)}% > 15% (coarse=${c.median}, full=${f.median})`);
    assert.ok(p90Err <= 0.15, `${label} ${dimension}[${key}] p90 diff ${(p90Err * 100).toFixed(1)}% > 15% (coarse=${c.p90}, full=${f.p90})`);
  }
  assert.ok(checked > 0, `${label} ${dimension}: expected >= 1 bucket with >= 3 trips`);
  return { maxMedErr, maxP90Err, checked };
};

const assertPlaceScaleWithinSpec = (label: string, kind: string, full: Record<string, number>, coarse: Record<string, number>) => {
  let maxErr = 0;
  for (const place of new Set([...Object.keys(full), ...Object.keys(coarse)])) {
    const fVal = full[place] ?? 0, cVal = coarse[place] ?? 0;
    const err = relDiff(cVal, fVal);
    maxErr = Math.max(maxErr, err);
    assert.ok(err <= 0.10, `${label}: ${kind} diff at ${place} = ${(err * 100).toFixed(1)}% > 10% (coarse=${cVal.toFixed(2)}, full=${fVal.toFixed(2)})`);
  }
  return maxErr;
};

const assertCalibrationWithinSpec = (label: string, full: CalibrationMetrics, coarse: CalibrationMetrics) => {
  assert.ok(full.tripCount > 10 && coarse.tripCount > 10, `${label}: expected > 10 trips`);
  const routeRes = assertDurationBucketsWithinSpec(label, "route", full.byRoute, coarse.byRoute);
  const corridorRes = assertDurationBucketsWithinSpec(label, "corridor", full.byCorridor, coarse.byCorridor);
  const profileRes = assertDurationBucketsWithinSpec(label, "profile", full.byProfile, coarse.byProfile);
  const maxPlaceMeanErr = assertPlaceScaleWithinSpec(label, "mean occupancy", full.meanPlaceOccupancy, coarse.meanPlaceOccupancy);
  const maxPlacePeakErr = assertPlaceScaleWithinSpec(label, "peak occupancy", full.peakPlaceOccupancy, coarse.peakPlaceOccupancy);
  const maxCohortMeanErr = assertPlaceScaleWithinSpec(label, "mean cohort", full.meanCohortCounts, coarse.meanCohortCounts);
  const maxCohortPeakErr = assertPlaceScaleWithinSpec(label, "peak cohort", full.peakCohortCounts, coarse.peakCohortCounts);
  const goalDiff = {
    met: Math.abs(coarse.goalRates.met - full.goalRates.met),
    late: Math.abs(coarse.goalRates.late - full.goalRates.late),
    missed: Math.abs(coarse.goalRates.missed - full.goalRates.missed)
  };
  assert.ok(goalDiff.met <= 0.05, `${label}: goal.met diff > 5pp (coarse=${coarse.goalRates.met}, full=${full.goalRates.met})`);
  assert.ok(goalDiff.late <= 0.05, `${label}: goal.late diff > 5pp (coarse=${coarse.goalRates.late}, full=${full.goalRates.late})`);
  assert.ok(goalDiff.missed <= 0.05, `${label}: goal.missed diff > 5pp (coarse=${coarse.goalRates.missed}, full=${full.goalRates.missed})`);
  return { routeRes, corridorRes, profileRes, maxPlaceMeanErr, maxPlacePeakErr, maxCohortMeanErr, maxCohortPeakErr, goalDiff };
};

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

    assert.ok(full.serviceBoardings > 0 && relDiff(coarse.serviceBoardings, full.serviceBoardings) <= 0.15);
    assert.ok(full.fullCapacityHolds > 0 && coarse.fullCapacityHolds > 0 && relDiff(coarse.fullCapacityHolds, full.fullCapacityHolds) <= 0.15,
      `fullCapacityHolds mismatch (coarse=${coarse.fullCapacityHolds}, full=${full.fullCapacityHolds})`);
    assert.ok(coarse.coarseEncounters > 0 && fullProx.count > 0);
    const rpRateRatio = coarse.coarseEncounterRate / Math.max(1e-6, fullProx.ratePerActorHour);
    assert.ok(rpRateRatio >= 0.25 && rpRateRatio <= 2.0,
      `encounter rate ratio out of range: coarse=${coarse.coarseEncounterRate.toFixed(3)} vs full=${fullProx.ratePerActorHour.toFixed(3)}`);

    console.log("calibration routePlanner(120,cap=3):", JSON.stringify({
      buckets: { route: s.routeRes.checked, corridor: s.corridorRes.checked, profile: s.profileRes.checked },
      maxDurErrPct: [+(Math.max(s.routeRes.maxMedErr, s.corridorRes.maxMedErr) * 100).toFixed(1), +(Math.max(s.routeRes.maxP90Err, s.corridorRes.maxP90Err) * 100).toFixed(1)],
      maxPlaceErrPct: [+(s.maxPlaceMeanErr * 100).toFixed(1), +(s.maxPlacePeakErr * 100).toFixed(1)],
      boardings: [full.serviceBoardings, coarse.serviceBoardings],
      fullCapHolds: [full.fullCapacityHolds, coarse.fullCapacityHolds],
      encRatePerActorHr: [+fullProx.ratePerActorHour.toFixed(3), +coarse.coarseEncounterRate.toFixed(3)]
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
    assert.ok(relDiff(capCoarse.restCapacityHolds, capFull.restCapacityHolds) <= 0.15,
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
    const rateRatio = encCoarse.coarseEncounterRate / Math.max(1e-6, encProx.ratePerActorHour);
    assert.ok(encCoarse.coarseEncounters > 0 && encProx.count > 0);
    assert.ok(rateRatio >= 0.3 && rateRatio <= 2.0, `encounter rate ratio out of range (${rateRatio.toFixed(2)})`);
    console.log("calibration rest_capacity & encounters:", JSON.stringify({
      restCapHolds: [capFull.restCapacityHolds, capCoarse.restCapacityHolds],
      encDurMaxErrPct: [+(encSummary.corridorRes.maxMedErr * 100).toFixed(1), +(encSummary.corridorRes.maxP90Err * 100).toFixed(1)],
      encPlaceMaxErrPct: [+(encSummary.maxPlaceMeanErr * 100).toFixed(1), +(encSummary.maxPlacePeakErr * 100).toFixed(1)],
      encRatePerActorHr: { fullProx: +encProx.ratePerActorHour.toFixed(3), coarse: +encCoarse.coarseEncounterRate.toFixed(3), ratio: +rateRatio.toFixed(3) }
    }));
  });
});
