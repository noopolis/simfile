import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { HereObservation } from "./goal-types.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import type { QueuedWorldAct } from "./types.js";

/**
 * Two identical districts 400 m apart (`west` around x = 0..40, `east` around x = 400..440),
 * each with a home, a work place, a platform stop, a single-file approach and a circulating
 * service with tight capacity. Nothing links the two districts, so an observer in one is far
 * outside `detail_radius` of the other.
 */
const twinDistrictsWorld = (extra: {
  presence?: string;
  actors?: string;
  rules?: string;
  probes?: string;
  world?: string;
  footDetail?: "adaptive" | "full";
  detailRadius?: number;
  capacity?: number;
  dwellTicks?: number;
  count?: number;
} = {}): string => `simfile_version: "0.2"
name: twin-districts
clock: { seed: twin-1, tick: 1s, sim_per_tick: 10s }
places:
  west-home: { at: w-home }
  west-work: { at: w-work }
  east-home: { at: e-home }
  east-work: { at: e-work }
map:
  points:
    w-home: [0, 0]
    w-mid: [8, 0]
    w-stop: [16, 0]
    w-plat: [16, -4]
    w-end-plat: [40, -4]
    w-end-stop: [40, 0]
    w-work: [48, 0]
    w-ret-a: [40, -10]
    w-ret-b: [16, -10]
    e-home: [400, 0]
    e-mid: [408, 0]
    e-stop: [416, 0]
    e-plat: [416, -4]
    e-end-plat: [440, -4]
    e-end-stop: [440, 0]
    e-work: [448, 0]
    e-ret-a: [440, -10]
    e-ret-b: [416, -10]
  ways:
    - { chain: w-home - w-mid - w-stop, lanes: 1, width: 0.7 }
    - w-end-stop - w-work
    - w-plat > w-end-plat > w-ret-a > w-ret-b > w-plat
    - { chain: e-home - e-mid - e-stop, lanes: 1, width: 0.7 }
    - e-end-stop - e-work
    - e-plat > e-end-plat > e-ret-a > e-ret-b > e-plat
movement: { walk_speed: 1.4 }
navigation:
  foot_spacing: 0.65
  ${extra.footDetail ? `foot_detail: ${extra.footDetail}` : ""}
  detail_radius: ${extra.detailRadius ?? 25}
services:
  west-line:
    mode: rail
    capacity: ${extra.capacity ?? 2}
    stops:
      - { id: w-a, at: w-plat, dwell_ticks: ${extra.dwellTicks ?? 6}, travel_ticks: 4 }
      - { id: w-b, at: w-end-plat, dwell_ticks: 2, travel_ticks: 4 }
  east-line:
    mode: rail
    capacity: ${extra.capacity ?? 2}
    stops:
      - { id: e-a, at: e-plat, dwell_ticks: ${extra.dwellTicks ?? 6}, travel_ticks: 4 }
      - { id: e-b, at: e-end-plat, dwell_ticks: 2, travel_ticks: 4 }
bodies:
  w-train: { at: w-plat, size: [12, 2.4, 2.4], service: { line: west-line, start: w-a } }
  e-train: { at: e-plat, size: [12, 2.4, 2.4], service: { line: east-line, start: e-a } }
routes:
  west-ride:
    from: west-home
    to: west-work
    direction: one_way
    travel_ticks: 10
    ride:
      line: west-line
      board: w-a
      alight: w-b
      access_ticks: 2
      exit_ticks: 2
      access: { from: w-home, to: w-stop }
      exit: { from: w-end-stop, to: w-work }
  east-ride:
    from: east-home
    to: east-work
    direction: one_way
    travel_ticks: 10
    ride:
      line: east-line
      board: e-a
      alight: e-b
      access_ticks: 2
      exit_ticks: 2
      access: { from: e-home, to: e-stop }
      exit: { from: e-end-stop, to: e-work }
policies:
  rider: { kind: goal_seeker, margin: 0s, modes: { rail: 4 } }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  west_crowd:
    count: ${extra.count ?? 10}
    policy: rider
    access: commuter
    anchors: { home: [west-home], work: [west-work] }
    goals: [{ at: work, by: "00:02", late: 5m }]
  east_crowd:
    count: ${extra.count ?? 10}
    policy: rider
    access: commuter
    anchors: { home: [east-home], work: [east-work] }
    goals: [{ at: work, by: "00:02", late: 5m }]
${extra.presence ? `presence:\n${extra.presence}` : ""}
${extra.actors ? `actors:\n${extra.actors}` : ""}
${extra.rules ? `rules:\n${extra.rules}` : ""}
${extra.probes ? `probes:\n${extra.probes}` : ""}
${extra.world ? `world:\n${extra.world}` : ""}
`;

const twinWalkWorld = (extra: {
  presence?: string;
  actors?: string;
  rules?: string;
  probes?: string;
  world?: string;
  footDetail?: "adaptive" | "full";
  detailRadius?: number;
} = {}): string => `simfile_version: "0.2"
name: twin-walks
clock: { seed: walk-1, tick: 1s, sim_per_tick: 10s }
places:
  west-home: { at: w-home }
  west-work: { at: w-work }
  east-home: { at: e-home }
  east-work: { at: e-work }
map:
  points:
    w-home: [0, 0]
    w-mid: [15, 0]
    w-work: [30, 0]
    e-home: [400, 0]
    e-mid: [415, 0]
    e-work: [430, 0]
  ways:
    - { chain: w-home - w-mid - w-work, lanes: 1, width: 0.7 }
    - { chain: e-home - e-mid - e-work, lanes: 1, width: 0.7 }
movement: { walk_speed: 1.4 }
navigation:
  foot_spacing: 0.65
  ${extra.footDetail ? `foot_detail: ${extra.footDetail}` : ""}
  detail_radius: ${extra.detailRadius ?? 25}
policies:
  walker: { kind: goal_seeker, margin: 0s }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  west_crowd:
    count: 12
    policy: walker
    access: commuter
    anchors: { home: [west-home], work: [west-work] }
    goals: [{ at: work, by: "00:02", late: 5m }]
  east_crowd:
    count: 12
    policy: walker
    access: commuter
    anchors: { home: [east-home], work: [east-work] }
    goals: [{ at: work, by: "00:02", late: 5m }]
${extra.presence ? `presence:\n${extra.presence}` : ""}
${extra.actors ? `actors:\n${extra.actors}` : ""}
${extra.rules ? `rules:\n${extra.rules}` : ""}
${extra.probes ? `probes:\n${extra.probes}` : ""}
${extra.world ? `world:\n${extra.world}` : ""}
`;

describe("observer-driven crowd detail", () => {
  it("produces byte-identical ledgers across two runs with the same seed", () => {
    const source = twinDistrictsWorld({
      presence: "  player: west-home",
      actors: '  player: { policy: agent, access: commuter, goals: [{ at: west-work, by: "00:05" }] }'
    });
    const { simfile } = parseSimfileSource(source);
    const acts: QueuedWorldAct[] = [
      { at_tick: 1, act_id: "p-go-1", action: "affordance:go", actor: "player", principal_id: "agent:player", input: { to: "west-work", route: "west-ride" } }
    ];
    const runA = runSimfileTrace(simfile, { runId: "det", seed: "same-seed", ticks: 40, worldActs: acts });
    const runB = runSimfileTrace(simfile, { runId: "det", seed: "same-seed", ticks: 40, worldActs: acts });
    assert.deepEqual(runA.recorded!.events.map(stableStringify), runB.recorded!.events.map(stableStringify));
    assert.deepEqual(runA.events.map(stableStringify), runB.events.map(stableStringify));
    assert.deepEqual(runA.samples.map(stableStringify), runB.samples.map(stableStringify));
  });

  it("gives a player at a platform full spacing and capacity contact while an identical distant crowd does zero spacing work", () => {
    const source = twinDistrictsWorld({
      presence: "  player: west-home",
      actors: '  player: { policy: agent, access: commuter, goals: [{ at: west-work, by: "00:10" }] }',
      capacity: 2,
      dwellTicks: 10,
      count: 2
    });
    const { simfile } = parseSimfileSource(source);
    const session = createSimfileTraceSession(simfile, { runId: "platform", seed: "platform-seed", ticks: 45 });
    // Crowd members depart at tick 2 along the single-file platform approach; player follows at tick 3,
    // queues behind them (spacing), then reaches the stop after both fill the 2-seat train (capacity).
    const acts: QueuedWorldAct[] = [
      { at_tick: 3, act_id: "p-go", action: "affordance:go", actor: "player", principal_id: "agent:player", input: { to: "west-work", route: "west-ride" } }
    ];
    session.ingestWorldActs(acts);

    const holds = new Set<string>();
    for (let tick = 0; tick < 45; tick += 1) {
      session.step();
      const reading = session.observe("player", "sense:here");
      assert.equal(reading.ok, true);
      const obs = reading.observation as HereObservation | null;
      if (obs && "travelling" in obs && obs.travelling.hold) holds.add(obs.travelling.hold);
    }

    assert.ok(holds.has("crowded") || holds.has("awaiting_entry"), `expected player to sense spacing hold, saw ${[...holds].join(", ")}`);
    assert.ok(holds.has("full"), `expected player to sense vehicle capacity hold (full), saw ${[...holds].join(", ")}`);

    const census = session.footCensus()!;
    assert.ok(census.byCohort.west_crowd, "west crowd recorded foot ticks");
    assert.ok(census.byCohort.west_crowd!.full > 0, "west crowd near player ran in full detail");
    assert.ok(census.byCohort.west_crowd!.spacingChecks > 0, "west crowd near player performed spacing checks");
    assert.ok(census.byCohort.east_crowd, "east crowd recorded foot ticks");
    assert.equal(census.byCohort.east_crowd!.full, 0, "distant east crowd ran zero full-detail ticks");
    assert.equal(census.byCohort.east_crowd!.spacingChecks, 0, "distant east crowd performed zero spacing checks");
    assert.ok(census.byCohort.east_crowd!.coarse > 0, "distant east crowd still completed its trips coarsely");
  });

  it("gives a probe-watched place full detail with no player near while leaving an unwatched place coarse", () => {
    const source = twinWalkWorld({
      probes: '  east-arrivals: { when: { event: presence.arrived, target: east-work }, expect: { at_least: 1 } }'
    });
    const { simfile } = parseSimfileSource(source);
    const session = createSimfileTraceSession(simfile, { runId: "probe", seed: "probe-seed", ticks: 30 });
    for (let tick = 0; tick < 30; tick += 1) session.step();

    const census = session.footCensus()!;
    assert.ok(census.byCohort.east_crowd!.full > 0, "probe-watched east crowd gets full detail with no player near");
    assert.ok(census.byCohort.east_crowd!.spacingChecks > 0, "probe-watched east crowd runs spacing checks");
    assert.equal(census.byCohort.west_crowd!.full, 0, "unwatched west crowd stays coarse");
    assert.equal(census.byCohort.west_crowd!.spacingChecks, 0, "unwatched west crowd does zero spacing work");
    assert.ok(census.byCohort.west_crowd!.coarse > 0, "unwatched west crowd keeps its coarse trips");
  });

  it("gives a rule-watched or granted-sense-watched place full detail with no player body near", () => {
    const ruleSource = twinWalkWorld({
      rules: '  watch-east: { fire: once, when: { event: presence.arrived, target: east-work }, do: [{ action: moltnet:message, to: room:twin:ops, content: "arrived" }] }'
    });
    const ruleSession = createSimfileTraceSession(parseSimfileSource(ruleSource).simfile, { runId: "rule", seed: "r-1", ticks: 30 });
    for (let tick = 0; tick < 30; tick += 1) ruleSession.step();
    const ruleCensus = ruleSession.footCensus()!;
    assert.ok(ruleCensus.byCohort.east_crowd!.full > 0 && ruleCensus.byCohort.east_crowd!.spacingChecks > 0);
    assert.equal(ruleCensus.byCohort.west_crowd!.spacingChecks, 0);

    const senseSource = twinWalkWorld({
      world: "  id: twin-world",
      actors: "  monitor: { policy: agent, entity: entity:monitor, senses: [sense:east-work] }"
    });
    const senseSession = createSimfileTraceSession(parseSimfileSource(senseSource).simfile, { runId: "sense", seed: "s-1", ticks: 30 });
    for (let tick = 0; tick < 30; tick += 1) senseSession.step();
    const senseCensus = senseSession.footCensus()!;
    assert.ok(senseCensus.byCohort.east_crowd!.full > 0 && senseCensus.byCohort.east_crowd!.spacingChecks > 0);
    assert.equal(senseCensus.byCohort.west_crowd!.spacingChecks, 0);
  });

  it("forces full spacing everywhere when navigation.foot_detail is set to full", () => {
    const source = twinWalkWorld({ footDetail: "full" });
    const session = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "full", seed: "f-1", ticks: 30 });
    for (let tick = 0; tick < 30; tick += 1) session.step();
    const census = session.footCensus()!;
    assert.ok(census.byCohort.west_crowd!.spacingChecks > 0);
    assert.ok(census.byCohort.east_crowd!.spacingChecks > 0);
  });

  it("promotes a cohort walker mid-trip as it enters an observer zone and demotes it again after leaving", () => {
    const corridor = `simfile_version: "0.2"
name: corridor
clock: { seed: corr-1, tick: 1s, sim_per_tick: 10s }
places:
  start: { at: a }
  mid: { at: m }
  finish: { at: z }
map:
  points:
    a: [0, 0]
    m: [150, 0]
    z: [300, 0]
  ways:
    - a - m - z
movement: { walk_speed: 1.5 }
navigation:
  foot_spacing: 0.65
  detail_radius: 20
policies:
  walker: { kind: goal_seeker, margin: 0s }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  passers:
    count: 6
    policy: walker
    access: commuter
    anchors: { home: [start], work: [finish] }
    goals: [{ at: work, by: "00:05", late: 5m }]
presence:
  watcher: mid
`;
    const session = createSimfileTraceSession(parseSimfileSource(corridor).simfile, { runId: "mid", seed: "m-1", ticks: 35 });
    let last;
    for (let tick = 0; tick < 35; tick += 1) last = session.step();
    const bucket = session.footCensus()!.byCohort.passers!;
    assert.ok(bucket.coarse > 0, "passers walk coarsely outside the midpoint observer zone");
    assert.ok(bucket.full > 0 && bucket.spacingChecks > 0, "passers promote to full spacing while passing the observer at mid");
    assert.equal(last!.sample.crowd?.at.finish, 6, "all simultaneously promoted walkers reach finish without overlapping deadlock");
  });
});
