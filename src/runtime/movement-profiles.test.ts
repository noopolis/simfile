import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";

const PROFILE_ROUTING_WORLD = `simfile_version: "0.2"
name: multi-profile-routing
clock: { seed: prof-1, tick: 1s, sim_per_tick: 5s }
places:
  start_a: { at: a, classes: [apron, stand, bay] }
  end_b: { at: b, classes: [apron, stand, bay] }
  pad_only: { at: pad, classes: [stand] }
map:
  points:
    a: [0, 0]
    mid_fast: [100, 0]
    mid_slow: [100, 120]
    b: [200, 0]
    pad: [200, 60]
    air_a: [0, 0, 100]
    air_b: [200, 0, 100]
  ways:
    - { chain: "a - mid_fast - b", section: fast_lane, classes: [service_lane] }
    - { chain: "a - mid_slow - b", section: walk_lane, classes: [walkway] }
    - { chain: "b - pad", section: pad_link, classes: [walkway, service_lane, taxiway] }
    - { chain: "a - air_a - air_b - b", section: air_corridor, classes: [corridor] }
movement_profiles:
  walker:
    speed: 2
    size: [0.65, 0.65, 1.7]
    classes: [walkway]
    rest_classes: [apron]
    yield_priority: 10
  tug:
    speed: 10
    size: [4, 2, 2]
    classes: [service_lane]
    rest_classes: [bay]
    yield_priority: 5
  craft:
    speed: 40
    size: [15, 14, 5]
    classes: [corridor, taxiway]
    rest_classes: [stand]
    yield_priority: 20
    altitude: [0, 150]
  low_craft:
    speed: 40
    size: [15, 14, 5]
    classes: [corridor, taxiway]
    rest_classes: [stand]
    altitude: [0, 50]
instruments:
  nav: { kind: route_planner, latency: 0s, refresh: 5s }
access:
  nav_user: { senses: [sense:agenda, sense:here, sense:instrument/nav], affordances: [affordance:go] }
policies:
  planned: { kind: goal_seeker, estimate: planner, planner: nav, margin: 0s }
presence: { w1: start_a, t1: start_a, c1: start_a, low1: start_a, agent1: start_a }
actors:
  w1: { policy: planned, access: nav_user, profile: walker, goals: [{ at: end_b, by: "00:05" }] }
  t1: { policy: planned, access: nav_user, profile: tug, goals: [{ at: end_b, by: "00:05" }] }
  c1: { policy: planned, access: nav_user, profile: craft, goals: [{ at: end_b, by: "00:05" }] }
  low1: { policy: planned, access: nav_user, profile: low_craft, goals: [{ at: end_b, by: "00:05" }] }
  agent1: { policy: agent, access: nav_user, profile: tug }
`;

const TIMED_OPENING_WORLD = `simfile_version: "0.2"
name: timed-opening-wait
clock: { seed: sig-1, tick: 1s, sim_per_tick: 1s }
places:
  west: { at: w, classes: [apron] }
  east: { at: e, classes: [apron] }
map:
  points:
    w: [0, 0]
    g: [10, 0]
    e: [20, 0]
    detour: [10, 12]
  ways:
    - { chain: "w - g", section: approach, classes: [service_lane] }
    - { chain: "g - e", section: gate_sec, classes: [service_lane] }
    - { chain: "w - detour - e", section: long_way, classes: [service_lane] }
movement_profiles:
  tug:
    speed: 5
    size: [3, 2, 2]
    classes: [service_lane]
    rest_classes: [apron]
    yield_priority: 5
navigation:
  openings:
    - { section: gate_sec, cycle_ticks: 8, open_ticks: 2, offset_ticks: 6 }
access:
  op: { senses: [sense:agenda, sense:here], affordances: [affordance:go], profile: tug }
policies:
  replanner: { kind: goal_seeker, margin: 0s, replan: true }
presence: { driver: west }
actors:
  driver: { policy: replanner, access: op, goals: [{ at: east, by: "00:00" }] }
`;

describe("movement profiles routing, classes, altitude, and timed openings", () => {
  it("routes each profile on its own link classes, speeds above 3 m/s, altitude bands, and rest_classes", () => {
    const { simfile } = parseSimfileSource(PROFILE_ROUTING_WORLD);
    const session = createSimfileTraceSession(simfile, { runId: "prof-route", seed: "prof-1", ticks: 60 });
    session.step();

    // Route planner answers differ per profile based on class-filtered network, speed, and altitude.
    const tugObs = session.observe("t1", "sense:instrument/nav", undefined, { to: "end_b" });
    const walkObs = session.observe("w1", "sense:instrument/nav", undefined, { to: "end_b" });
    const craftObs = session.observe("c1", "sense:instrument/nav", undefined, { to: "end_b" });
    const lowObs = session.observe("low1", "sense:instrument/nav", undefined, { to: "end_b" });
    const tugToPad = session.observe("agent1", "sense:instrument/nav", undefined, { to: "pad_only" });

    assert.equal(tugObs.ok, true);
    assert.equal(walkObs.ok, true);
    assert.equal(craftObs.ok, true);
    assert.equal(lowObs.ok, true);
    assert.equal(tugToPad.ok, true);

    const tugAns = (tugObs as any).observation.answer;
    const walkAns = (walkObs as any).observation.answer;
    const craftAns = (craftObs as any).observation.answer;
    const lowAns = (lowObs as any).observation.answer;
    assert.ok(tugAns && tugAns.duration === 20, `tug takes 200m at 10 m/s = 20s, got ${tugAns?.duration}`);
    assert.ok(walkAns && walkAns.duration > tugAns.duration * 5, `walker takes long walkway at 2 m/s, got ${walkAns?.duration}`);
    assert.ok(craftAns && craftAns.duration === 10, `craft takes 400m corridor at 40 m/s = 10s, got ${craftAns?.duration}`);
    assert.equal(lowAns, null, "low_craft altitude [0,50] cannot traverse air nodes at y=100");
    assert.equal((tugToPad as any).observation.answer, null, "tug rest_classes [bay] forbids resting at pad_only [stand]");

    // External agent go to a disallowed rest place is refused with no_way.
    const [refused] = session.ingestWorldActs([{
      at_tick: 1, act_id: "go-bad-rest", action: "affordance:go", actor: "agent1", principal_id: "p:agent1",
      input: { to: "pad_only" }
    }]);
    assert.equal(refused?.accepted, true);
    session.step();
    assert.equal(session.actResults.find((r) => r.act_id === "go-bad-rest")?.code, "no_way");

    // Full batch trace runs deterministically and reproduces identical bytes.
    const a = runSimfileTrace(simfile, { runId: "det", seed: "prof-1", ticks: 65 });
    const b = runSimfileTrace(simfile, { runId: "det", seed: "prof-1", ticks: 65 });
    assert.deepEqual(a.events.map(stableStringify), b.events.map(stableStringify));
    assert.deepEqual(a.samples.map(stableStringify), b.samples.map(stableStringify));

    const tripDuration = (actor: string) => {
      const left = a.events.find((e) => e.kind === "presence.left" && e.actor === actor)?.sim_time;
      const arrived = a.events.find((e) => e.kind === "presence.arrived" && e.actor === actor && e.sim_time > 0)?.sim_time;
      return left !== undefined && arrived !== undefined ? arrived - left : undefined;
    };
    assert.ok(tripDuration("c1")! < tripDuration("t1")!, `craft duration (${tripDuration("c1")}) < tug duration (${tripDuration("t1")})`);
    assert.ok(tripDuration("t1")! < tripDuration("w1")!, `tug duration (${tripDuration("t1")}) < walker duration (${tripDuration("w1")})`);
    assert.equal(tripDuration("low1"), undefined, "low_craft never traverses corridor above its altitude band");
  });

  it("holds movers at closed timed openings without rerouting, even with replan: true, then releases on open", () => {
    const { simfile } = parseSimfileSource(TIMED_OPENING_WORLD);
    const trace = runSimfileTrace(simfile, { runId: "sig-test", seed: "sig-1", ticks: 20 });

    // Driver leaves west at tick 1, reaches gate node g (10m at 5 m/s = 2 ticks -> tick 3).
    // Opening on gate_sec is closed for ticks 0..5 (offset 6, cycle 8, open 2 -> open at ticks 6, 7).
    const waitingTicks = trace.samples
      .filter((s) => s.transit.some((t) => t.agent === "driver" && t.navigation === "waiting"))
      .map((s) => s.tick);
    assert.ok(waitingTicks.length >= 2, `driver waits at closed timed opening, waited on ticks ${waitingTicks.join(",")}`);

    // Must NOT reroute onto detour despite replan: true!
    const reroutes = trace.events.filter((e) => e.kind === "presence.rerouted");
    assert.equal(reroutes.length, 0, "timed opening causes waiting, never rerouting");

    // Arrives at east once the signal opens at tick 6..7 (2 ticks from g to e -> tick 8).
    const arrived = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "driver" && e.target === "east");
    assert.ok(arrived, "driver reaches east after timed opening turns open");
    assert.ok((arrived.payload as { tick: number }).tick >= 7, "arrival reflects wait at timed opening");
  });

  it("yields lower-priority profile movers to higher-priority movers at a shared node, including foot vs clearance body", () => {
    const yieldWorld = `simfile_version: "0.2"
name: shared-node-yield
clock: { seed: yld-1, tick: 1s, sim_per_tick: 1s }
places:
  north: { at: n, classes: [apron] }
  south: { at: s, classes: [apron] }
  west: { at: w, classes: [apron] }
  east: { at: e, classes: [apron] }
map:
  points:
    n: [0, -10]
    s: [0, 10]
    w: [-10, 0]
    e: [10, 0]
    x: [0, 0]
  ways:
    - { chain: "n - x - s", section: ns_way, classes: [walkway] }
    - { chain: "w - x - e", section: we_way, classes: [service_lane] }
movement_profiles:
  walker:
    speed: 5
    size: [0.65, 0.65, 1.7]
    classes: [walkway]
    rest_classes: [apron]
    yield_priority: 20
  tug:
    speed: 5
    size: [3.5, 2.0, 2.2]
    classes: [service_lane]
    rest_classes: [apron]
    yield_priority: 5
access:
  base: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ped: north, driver: west }
actors:
  ped: { policy: goer, access: base, profile: walker, goals: [{ at: south, by: "00:00" }] }
  driver: { policy: goer, access: base, profile: tug, goals: [{ at: east, by: "00:00" }] }
`;
    const { simfile } = parseSimfileSource(yieldWorld);
    const trace = runSimfileTrace(simfile, { runId: "yld", seed: "yld-1", ticks: 15 });

    // Both depart at tick 1 from 10m away at 5 m/s -> reach shared node x at tick 3.
    // Walker (priority 20) proceeds without holding; tug (priority 5) yields at x and arrives later.
    const pedArrived = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ped" && e.target === "south");
    const tugArrived = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "driver" && e.target === "east");
    assert.ok(pedArrived && tugArrived, "both movers complete their crossing");
    assert.ok((pedArrived.payload as { tick: number }).tick < (tugArrived.payload as { tick: number }).tick,
      `higher-priority walker (${(pedArrived.payload as { tick: number }).tick}) clears shared node before lower-priority tug (${(tugArrived.payload as { tick: number }).tick})`);

    // Flow sampling records both profiles and both corridors while in transit.
    const activeFlow = trace.samples.find((s) => (s.flows?.byProfile.walker ?? 0) > 0 && (s.flows?.byProfile.tug ?? 0) > 0);
    assert.ok(activeFlow?.flows, "flows sample records active movers by profile and corridor");
    assert.equal(activeFlow.flows.byProfile.walker, 1);
    assert.equal(activeFlow.flows.byProfile.tug, 1);
    assert.equal(activeFlow.flows.byCorridor.ns_way, 1);
    assert.equal(activeFlow.flows.byCorridor.we_way, 1);
  });

  it("samples per-cohort, per-profile, and per-corridor flows for unobserved coarse cohorts", () => {
    const crowdWorld = `simfile_version: "0.2"
name: flow-cohorts
clock: { seed: fl-1, tick: 1s, sim_per_tick: 10s }
places:
  a: { at: p0, classes: [apron] }
  b: { at: p1, classes: [apron] }
  c: { at: p2, classes: [apron] }
map:
  points:
    p0: [0, 0]
    p1: [100, 0]
    p2: [100, 100]
  ways:
    - { chain: "p0 - p1", section: corr_ab, classes: [walkway, service_lane] }
    - { chain: "p1 - p2", section: corr_bc, classes: [service_lane] }
movement_profiles:
  walker: { speed: 1.5, classes: [walkway], rest_classes: [apron], yield_priority: 10 }
  tug: { speed: 5, classes: [service_lane], rest_classes: [apron], yield_priority: 5 }
navigation:
  foot_spacing: 0.65
access:
  op: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
cohorts:
  walkers:
    count: 5
    policy: goer
    access: op
    profile: walker
    anchors: { start: [a], dest: [b] }
    goals: [{ at: dest, by: "00:01" }]
  tugs:
    count: 4
    policy: goer
    access: op
    profile: tug
    anchors: { start: [a], dest: [c] }
    goals: [{ at: dest, by: "00:01" }]
`;
    const { simfile } = parseSimfileSource(crowdWorld);
    const trace = runSimfileTrace(simfile, { runId: "flows", seed: "fl-1", ticks: 20 });
    // Even under recorded trip_detail: "crowd" (all cohort trips withheld), sample.crowd exposes per-cohort, per-profile, per-corridor counts.
    const recorded = trace.recorded!.samples;
    const withWalkers = recorded.find((s) => (s.crowd?.byCohort?.walkers ?? 0) > 0);
    const withTugs = recorded.find((s) => (s.crowd?.byCohort?.tugs ?? 0) > 0);
    assert.ok(withWalkers?.crowd && withTugs?.crowd, "both cohorts appear in recorded crowd flows");
    assert.equal(withWalkers.transit.length, 0, "individual crowd trips remain withheld under trip_detail: crowd");
    assert.ok((withWalkers.crowd.byProfile?.walker ?? 0) > 0, "per-profile active counts recorded for walker");
    assert.ok((withTugs.crowd.byProfile?.tug ?? 0) > 0, "per-profile active counts recorded for tug");
    assert.ok((withWalkers.crowd.byCorridor?.corr_ab ?? 0) > 0, "per-corridor active counts recorded");
  });

  it("yields a lower-priority clearance service body to a higher-priority foot mover at a shared node", () => {
    const serviceYieldWorld = `simfile_version: "0.2"
name: service-body-yield
clock: { seed: sy-1, tick: 1s, sim_per_tick: 1s }
places:
  north: { at: n, classes: [apron] }
  south: { at: s, classes: [apron] }
map:
  points:
    n: [0, -10]
    s: [0, 10]
    w: [-10, 0]
    e: [10, 0]
    x: [0, 0]
  ways:
    - { chain: "n - x - s", section: cross_ns, classes: [walkway] }
    - { chain: "w - x - e", section: track_we, classes: [rail] }
movement_profiles:
  walker: { speed: 5, size: [0.65, 0.65, 1.7], classes: [walkway], rest_classes: [apron], yield_priority: 20 }
  shuttle: { speed: 5, size: [4, 2, 2.5], classes: [rail], yield_priority: 5 }
services:
  loop:
    mode: shuttle
    stops:
      - { id: west, at: w, dwell_ticks: 1, travel_ticks: 4 }
      - { id: east, at: e, dwell_ticks: 1, travel_ticks: 4 }
bodies:
  s1: { at: w, size: [4, 2, 2.5], profile: shuttle, service: { line: loop, start: west } }
access:
  ped: { senses: [sense:agenda, sense:here], affordances: [affordance:go], profile: walker }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ada: north }
actors:
  ada: { policy: goer, access: ped, goals: [{ at: south, by: "00:00" }] }
`;
    const { simfile } = parseSimfileSource(serviceYieldWorld);
    const trace = runSimfileTrace(simfile, { runId: "sy", seed: "sy-1", ticks: 12 });
    const bodyWaited = trace.samples.some((s) => s.bodies?.some((b) => b.id === "s1" && b.waiting === true));
    assert.equal(bodyWaited, true, "lower-priority service body yields at shared node x for higher-priority foot mover");
    const adaArrived = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ada" && e.target === "south");
    assert.ok(adaArrived, "foot mover crosses unimpeded and arrives at south");
  });
});
