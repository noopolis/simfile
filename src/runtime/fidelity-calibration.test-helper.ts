import assert from "node:assert/strict";

import { parseDurationSeconds } from "../kernel/duration.js";
import { DEFAULT_ENCOUNTERS } from "../schema/fidelity.js";
import type { Simfile } from "../schema/model.js";
import { resolveMovementProfile } from "../schema/profiles.js";
import { parseClockSpec } from "./clock.js";
import type { RuntimeTrace } from "./types.js";

// Section 3 tolerances from specs/FIDELITY.md.
export const SPEC_DURATION_TOL = 0.15;
export const SPEC_OCCUPANCY_TOL = 0.10;
export const SPEC_GOAL_RATE_PP = 0.05;
export const SPEC_CAPACITY_HOLD_TOL = 0.15;
export const SPEC_ENCOUNTER_RATIO_MIN = 0.25;
export const SPEC_ENCOUNTER_RATIO_MAX = 2.0;

export interface BucketStats { count: number; median: number; p90: number; }
export interface CalibrationMetrics {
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
export const relDiff = (a: number, b: number): number => Math.abs(a - b) / Math.max(1, Math.abs(b));

const summarizeBuckets = (map: ReadonlyMap<string, number[]>): Record<string, BucketStats> => {
  const out: Record<string, BucketStats> = {};
  for (const [key, values] of [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const sorted = [...values].sort((a, b) => a - b);
    out[key] = { count: sorted.length, median: quantile(sorted, 0.5), p90: quantile(sorted, 0.9) };
  }
  return out;
};

export const extractMetrics = (simfile: Simfile, trace: RuntimeTrace): CalibrationMetrics => {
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
export const measureFullProximityRate = (simfile: Simfile, fullTrace: RuntimeTrace, radiusMeters = 3.0): { count: number; ratePerActorHour: number } => {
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
    assert.ok(medErr <= SPEC_DURATION_TOL, `${label} ${dimension}[${key}] median diff ${(medErr * 100).toFixed(1)}% > 15% (coarse=${c.median}, full=${f.median})`);
    assert.ok(p90Err <= SPEC_DURATION_TOL, `${label} ${dimension}[${key}] p90 diff ${(p90Err * 100).toFixed(1)}% > 15% (coarse=${c.p90}, full=${f.p90})`);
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
    assert.ok(err <= SPEC_OCCUPANCY_TOL, `${label}: ${kind} diff at ${place} = ${(err * 100).toFixed(1)}% > 10% (coarse=${cVal.toFixed(2)}, full=${fVal.toFixed(2)})`);
  }
  return maxErr;
};

export const assertCalibrationWithinSpec = (label: string, full: CalibrationMetrics, coarse: CalibrationMetrics) => {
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
  assert.ok(goalDiff.met <= SPEC_GOAL_RATE_PP, `${label}: goal.met diff > 5pp (coarse=${coarse.goalRates.met}, full=${full.goalRates.met})`);
  assert.ok(goalDiff.late <= SPEC_GOAL_RATE_PP, `${label}: goal.late diff > 5pp (coarse=${coarse.goalRates.late}, full=${full.goalRates.late})`);
  assert.ok(goalDiff.missed <= SPEC_GOAL_RATE_PP, `${label}: goal.missed diff > 5pp (coarse=${coarse.goalRates.missed}, full=${full.goalRates.missed})`);
  return { routeRes, corridorRes, profileRes, maxPlaceMeanErr, maxPlacePeakErr, maxCohortMeanErr, maxCohortPeakErr, goalDiff };
};

export const assertEncounterRateWithinSpec = (label: string, coarseRate: number, fullProxRate: number): number => {
  const ratio = coarseRate / Math.max(1e-6, fullProxRate);
  assert.ok(
    ratio >= SPEC_ENCOUNTER_RATIO_MIN && ratio <= SPEC_ENCOUNTER_RATIO_MAX,
    `${label}: encounter rate ratio ${ratio.toFixed(3)} outside Section 3 band [${SPEC_ENCOUNTER_RATIO_MIN}, ${SPEC_ENCOUNTER_RATIO_MAX}] (coarse=${coarseRate.toFixed(3)}, full=${fullProxRate.toFixed(3)})`
  );
  return ratio;
};

/**
 * Contended calibration fixture: `foot_spacing: 0.8` with `foot_detail: full`,
 * a narrow bottleneck link (`market_gate`) driven above capacity (> 1.5x) at peak,
 * and two bus lines sharing a central stop (`s_mid`) with finite capacity holds.
 */
export const contendedCalibrationSource = (): string => {
  const offs: [number, number][] = [[0, 4], [4, 0], [0, -4], [-4, 0], [4, 4], [-4, -4]];
  const pts = [
    "w_hub: [0, 0]", "b0: [24, 0]", "b1: [31, 0]", "mid: [55, 0]", "e_hub: [135, 0]",
    "s_w: [0, 22]", "s_mid: [55, 22]", "s_e: [135, 22]"
  ];
  const ways = [
    '{ chain: "w_hub - b0", width: 4, section: west_approach }',
    '{ chain: "b0 - b1", width: 2.4, lanes: 2, section: market_gate }',
    '{ chain: "b1 - mid", width: 4, section: mid_approach }',
    '{ chain: "mid - e_hub", width: 4, section: east_avenue }',
    '{ chain: "w_hub - s_w", width: 3 }',
    '{ chain: "mid - s_mid", width: 3 }',
    '{ chain: "e_hub - s_e", width: 3 }',
    '{ chain: "s_w - s_mid - s_e", width: 6, section: busway }'
  ];
  const footStarts: string[] = [], footPlaces: string[] = [], presence: string[] = [], actors: string[] = [];
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  for (let i = 0; i < 6; i += 1) {
    const [dx, dy] = offs[i]!;
    pts.push(`wp${i}: [${dx}, ${dy}]`, `mp${i}: [${55 + dx}, ${dy}]`, `ep${i}: [${135 + dx}, ${dy}]`);
    ways.push(`{ chain: "wp${i} - w_hub", width: 3 }`, `{ chain: "mp${i} - mid", width: 3 }`, `{ chain: "ep${i} - e_hub", width: 3 }`);
    footStarts.push(`a${i + 1}: wp${i}`);
    footPlaces.push(`    a${i + 1}: { west: wp${i}, central: mp${i}, east: ep${i} }`);
    presence.push(`a${i + 1}: west`);
    actors.push(`  a${i + 1}: { policy: walker_pref, access: pass, goals: [{ at: central, by: "${fmt(14 + (i % 3))}", late: 5m, stay: 12m }, { at: east, by: "${fmt(44 + (i % 3))}", late: 5m, stay: 12m }, { at: central, by: "${fmt(74 + (i % 3))}", late: 5m, stay: 12m }, { at: west, by: "${fmt(104 + (i % 3))}", late: 5m }] }`);
  }
  return `simfile_version: "0.2"
name: contended-cal
clock: { seed: contended-1, tick: 1s, sim_per_tick: 5s }
places: { west: { at: w_hub }, central: { at: mid }, east: { at: e_hub } }
map:
  points: { ${pts.join(", ")} }
  ways:
    - ${ways.join("\n    - ")}
movement: { walk_speed: 0.9 }
navigation:
  foot_spacing: 0.8
  foot_detail: full
  foot_starts: { ${footStarts.join(", ")} }
  foot_places:
${footPlaces.join("\n")}
services:
  line_west:
    mode: bus
    capacity: 4
    stops:
      - { id: sw, at: s_w, dwell_ticks: 1, travel_ticks: 8 }
      - { id: sm_w, at: s_mid, dwell_ticks: 1, travel_ticks: 8 }
  line_east:
    mode: bus
    capacity: 4
    stops:
      - { id: sm_e, at: s_mid, dwell_ticks: 2, travel_ticks: 8 }
      - { id: se, at: s_e, dwell_ticks: 2, travel_ticks: 8 }
bodies:
  bus_w: { at: s_w, size: [10, 2.4, 2.4], service: { line: line_west, start: sw } }
  bus_e: { at: s_mid, size: [10, 2.4, 2.4], service: { line: line_east, start: sm_e } }
routes:
  bus_mid_east: { from: central, to: east, direction: bidirectional, travel_ticks: 12, ride: { line: line_east, board: sm_e, alight: se, access_ticks: 2, exit_ticks: 2 } }
  bus_west_mid: { from: west, to: central, direction: bidirectional, travel_ticks: 12, ride: { line: line_west, board: sw, alight: sm_w, access_ticks: 2, exit_ticks: 2 } }
policies:
  walker_pref: { kind: goal_seeker, margin: 2m, modes: { walk: 3 } }
  rider_pref: { kind: goal_seeker, margin: 2m, modes: { bus: 5 } }
access: { pass: { senses: [sense:agenda, sense:here], affordances: [affordance:go] } }
presence: { ${presence.join(", ")} }
actors:
${actors.join("\n")}
cohorts:
  bridge_walkers:
    count: 42
    anchors: { home: [west], work: [central] }
    start: home
    policy: walker_pref
    access: pass
    goals:
      - { at: work, by: { uniform: ["00:13", "00:14"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["00:40", "00:41"] }, late: 5m, stay: 12m }
      - { at: work, by: { uniform: ["01:08", "01:09"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["01:36", "01:37"] }, late: 5m }
  west_riders:
    count: 10
    anchors: { home: [west], work: [central] }
    start: home
    policy: rider_pref
    access: pass
    goals:
      - { at: work, by: { uniform: ["00:16", "00:22"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["00:46", "00:52"] }, late: 5m, stay: 12m }
      - { at: work, by: { uniform: ["01:16", "01:22"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["01:46", "01:52"] }, late: 5m }
  east_riders:
    count: 12
    anchors: { home: [central], work: [east] }
    start: home
    policy: rider_pref
    access: pass
    goals:
      - { at: work, by: { uniform: ["00:15", "00:22"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["00:45", "00:52"] }, late: 5m, stay: 12m }
      - { at: work, by: { uniform: ["01:15", "01:22"] }, late: 5m, stay: 12m }
      - { at: home, by: { uniform: ["01:45", "01:52"] }, late: 5m }
`;
};
