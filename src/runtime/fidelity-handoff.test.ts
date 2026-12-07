import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { overlaps } from "./clearance-geometry.js";
import { handoffCoarseToFull } from "./fidelity-handoff.js";
import { LinkedGroups } from "./linked-groups.js";
import { compileRuntime } from "./trace-compile.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { TransitState } from "./types.js";
import { poseOnCourse } from "../kernel/course.js";

const COHESION = 3.5;

describe("coarse-to-full handoff and invariants", () => {
  it("materializes overlapping bodies with trailing backoff, preserving departure order without overlaps", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: handoff-bodies
clock: { seed: hb-1, tick: 1s, sim_per_tick: 5s }
places:
  a: { at: n0 }
  b: { at: n1 }
map:
  points: { n0: [0, 0], n0b: [18, 0], n1: [120, 0] }
  ways: ["n0 - n0b - n1"]
bodies:
  bus_1: { at: n0, size: [12, 2.4, 2.4], place: a }
  bus_2: { at: n0b, size: [12, 2.4, 2.4], place: a }
`);
    const runtime = compileRuntime(simfile);
    const clearance = runtime.clearance!;
    const transit = new Map<string, TransitState>();
    const path: [number, number, number, number, number][] = [[0, 0, 0, 0, 0], [1, 120, 0, 0, 0]];
    const via: [number, number][] = [[0, 0], [1, 1]];

    // Start both bodies into coarse mode and force identical progressSteps so they would overlap without backoff.
    clearance.enterCoarse(0, transit);
    assert.equal(clearance.depart({ body: "bus_1", path, via }, false, "a", "b", 1, 10, []), true);
    const b2 = clearance.bodiesForHandoff().bodies.get("bus_2")!;
    b2.at = [0, 0, 0, 0];
    assert.equal(clearance.depart({ body: "bus_2", path, via }, false, "a", "b", 2, 10, []), true);

    const b1 = clearance.bodiesForHandoff().bodies.get("bus_1")!;
    b1.journey!.progressSteps = 240;
    b2.journey!.progressSteps = 240;

    const result = handoffCoarseToFull({
      tick: 5,
      simfile,
      clearance,
      presence: {},
      transit
    });
    assert.equal(result.ok, true);
    assert.equal(result.stats.materializedBodies, 2);
    assert.equal(overlaps(b1.footprint, b2.footprint), false, "zero overlapping footprints after handoff");
    assert.ok(b2.journey!.progressSteps < b1.journey!.progressSteps, "trailing body backed off behind lead body");
    assert.ok(b1.at[0] - b2.at[0] >= 12.5 - 1e-6, "backed off by at least (len1+len2)/2 + 0.5m");
  });

  it("materializes pedestrians, linked groups within cohesion, and resting actors with zero overlaps", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: handoff-feet
clock: { seed: hf-1, tick: 1s, sim_per_tick: 5s }
places:
  home: { at: p0 }
  work: { at: p2 }
map:
  points: { p0: [0, 0], p1: [50, 0], p2: [100, 0] }
  ways: [{ chain: "p0 - p1 - p2", width: 4 }]
movement: { walk_speed: 1.5 }
navigation:
  foot_spacing: 0.65
  foot_starts: { ada: p0, ben: p0, cy: p2 }
presence: { ada: home, ben: home, cy: work }
groups:
  pair: { members: [ada, ben], leader: ada, cohesion: 5, split: on_wait, rejoin: at_destination }
`);
    // Adjust cy/ben initial start nodes so foot_starts don't overlap at tick 0.
    simfile.navigation!.foot_starts = { ada: 0, cy: 2 };
    const runtime = compileRuntime(simfile);
    const clearance = runtime.clearance!;
    const groups = new LinkedGroups(simfile);
    clearance.groups = groups;
    const transit = new Map<string, TransitState>();
    const presence: Record<string, string> = { cy: "work" };

    clearance.enterCoarse(0, transit);
    const walks = clearance.startWalk({ via: [[0, 0], [0.5, 1], [1, 2]] }, false, 10, ["ada", "ben"]);
    for (const [actor, walk] of walks) {
      transit.set(actor, { agent: actor, from: "home", to: "work", group: "pair", arrivalTick: 10, progress: 0 });
      clearance.trackCoarseWalk(walk, [actor], 0, transit);
    }
    // Artificially separate ben far behind ada before handoff to verify cohesion alignment.
    clearance.coarseMovement!.applyDelay("ben", 5, 0, transit);
    for (let tick = 1; tick <= 4; tick += 1) clearance.advanceCoarse(tick, transit);

    const verification = handoffCoarseToFull({
      tick: 5,
      simfile,
      clearance,
      presence,
      transit,
      groups
    });
    assert.equal(verification.ok, true);
    assert.equal(verification.stats.materializedResting, 1);
    assert.equal(verification.stats.materializedMovers, 2);

    const adaAt = clearance.walkByActor.get("ada")!.pose.at!;
    const benAt = clearance.walkByActor.get("ben")!.pose.at!;
    const dist = Math.hypot(adaAt[0] - benAt[0], adaAt[2] - benAt[2]);
    assert.ok(dist <= 5, `linked group within cohesion after handoff: dist=${dist}`);
    assert.ok(dist >= 0.65 - 1e-3, `no overlapping foot footprints: dist=${dist}`);

    // Stepping in full immediately after handoff must not trigger a spurious group.split.
    clearance.advance(5, transit, 25, presence);
    assert.equal(groups.transitions.length, 0, "no spurious group.split after handoff");
  });

  it("keeps every pair of a linked group within cohesion, not only each member near its leader", () => {
    // A street of short links, so a coarse walk's place along it is fine-grained.
    const nodes = Array.from({ length: 41 }, (_, i) => i);
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: handoff-spread
clock: { seed: hs-1, tick: 1s, sim_per_tick: 5s }
places:
  home: { at: p0 }
  work: { at: p40 }
map:
  points: { POINTS }
  ways: [{ chain: "CHAIN", width: 4 }]
movement: { walk_speed: 1.5 }
navigation:
  foot_spacing: 0.65
presence: { ada: home, ben: home, cy: home }
groups:
  trio: { members: [ada, ben, cy], leader: ben, cohesion: COHESION, split: on_wait, rejoin: at_destination }
`.replace("COHESION", String(COHESION)).replace("POINTS", nodes.map(i => `p${i}: [${2 * i}, 0]`).join(", "))
      .replace("CHAIN", nodes.map(i => `p${i}`).join(" - ")));
    const runtime = compileRuntime(simfile);
    const clearance = runtime.clearance!;
    const groups = new LinkedGroups(simfile);
    clearance.groups = groups;
    const transit = new Map<string, TransitState>();
    clearance.enterCoarse(0, transit);
    const walks = clearance.startWalk({ via: nodes.map(i => [i / 40, i]) }, false, 20, ["ada", "ben", "cy"]);
    for (const [actor, walk] of walks) {
      transit.set(actor, { agent: actor, from: "home", to: "work", group: "trio", arrivalTick: 20, progress: 0 });
      clearance.trackCoarseWalk(walk, [actor], 0, transit);
    }
    // At 7.5 a tick, Ben falls a third of a tick behind Ada and Cy a third behind Ben: each near Ben, the two apart.
    clearance.coarseMovement!.applyDelay("ben", 1 / 3, 0, transit);
    clearance.coarseMovement!.applyDelay("cy", 2 / 3, 0, transit);
    for (let tick = 1; tick <= 4; tick += 1) clearance.advanceCoarse(tick, transit);
    clearance.syncCoarse(5, transit);
    const at = (actor: string) => {
      const walk = clearance.walkByActor.get(actor)!;
      return poseOnCourse(walk.trip.path, walk.trip.progressSteps / Math.max(1, walk.trip.totalSteps));
    };
    const gap = (a: string, b: string) => Math.hypot(at(a)[0] - at(b)[0], at(a)[2] - at(b)[2]);
    assert.ok(gap("ada", "ben") < COHESION * 0.8 && gap("cy", "ben") < COHESION * 0.8 && gap("ada", "cy") > COHESION,
      `the trio spreads around its leader (${gap("ada", "ben").toFixed(2)}, ${gap("cy", "ben").toFixed(2)}, ${gap("ada", "cy").toFixed(2)})`);

    const verification = handoffCoarseToFull({ tick: 5, simfile, clearance, presence: {}, transit, groups });
    assert.deepEqual(verification.violations, []);
  });

  it("preserves FIFO stop wait-queue boarding order across full, coarse, coarse->full, and coarse->full->coarse", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: fifo-handoff
clock: { seed: fifo-1, tick: 1s, sim_per_tick: 5s }
places:
  home_slow: { at: p0 }
  home_fast: { at: p1 }
  dest: { at: p2 }
map:
  points: { p0: [0, 0], p1: [0, 40], p2: [120, 0], s0: [0, 20], s1: [120, 20] }
  ways: ["p0 - s0 - p1", "s0 - s1 - p2"]
services:
  shuttle:
    mode: bus
    capacity: 1
    stops:
      - { id: depot, at: s1, dwell_ticks: 1, travel_ticks: 5 }
      - { id: main, at: s0, dwell_ticks: 1, travel_ticks: 5 }
bodies:
  bus_1: { at: s1, size: [10, 2.4, 2.4], service: { line: shuttle, start: depot } }
routes:
  slow_ride:
    from: home_slow
    to: dest
    direction: one_way
    travel_ticks: 12
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 5, exit_ticks: 1 }
  fast_ride:
    from: home_fast
    to: dest
    direction: one_way
    travel_ticks: 8
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 1, exit_ticks: 1 }
presence: { a_slow: home_slow, z_fast: home_fast }
variables:
  step: { scope: global, initial: 0, range: 0..100 }
generators:
  inc: { kind: deterministic, variable: step, delta: 1 }
rules:
  go_both:
    fire: once
    when: { variable: step, above: 1.5 }
    do:
      - { action: move, agent: a_slow, route: slow_ride, to: dest }
      - { action: move, agent: z_fast, route: fast_ride, to: dest }
`);

    const boardingsOf = (fidelitySchedule?: { from_tick: number; to_tick: number; level: "full" | "coarse" }[]) => {
      const trace = runSimfileTrace(simfile, { runId: "fifo", seed: "fifo-1", ticks: 30, fidelitySchedule });
      return trace.events
        .filter((e) => e.kind === "service.boarded")
        .map((e) => ({ actor: e.actor, tick: (e.payload as { tick: number }).tick }));
    };

    const allFull = boardingsOf();
    const allCoarse = boardingsOf([{ from_tick: 0, to_tick: 30, level: "coarse" }]);
    const coarseToFull = boardingsOf([
      { from_tick: 0, to_tick: 6, level: "coarse" },
      { from_tick: 6, to_tick: 30, level: "full" }
    ]);
    const fullCoarseFull = boardingsOf([
      { from_tick: 0, to_tick: 3, level: "full" },
      { from_tick: 3, to_tick: 6, level: "coarse" },
      { from_tick: 6, to_tick: 30, level: "full" }
    ]);

    assert.equal(allFull[0]?.actor, "z_fast", "z_fast reached stop at tick 2 before a_slow at tick 6");
    assert.equal(allFull[0]?.tick, 6, "z_fast boards at tick 6");
    assert.equal(allFull[1]?.actor, "a_slow", "a_slow boards on the next bus");
    assert.deepEqual(allCoarse, allFull, "coarse boarding order and ticks match full");
    assert.deepEqual(coarseToFull, allFull, "coarse -> full handoff preserves FIFO boarding order");
    assert.deepEqual(fullCoarseFull, allFull, "full -> coarse -> full preserves FIFO boarding order");

    // Re-entry test: rider who boarded in full must be removed from waitQueues so a later trip does not reuse a stale order.
    const { simfile: reentryWorld } = parseSimfileSource(`
simfile_version: "0.2"
name: fifo-reentry
clock: { seed: fr-1, tick: 1s, sim_per_tick: 5s }
places:
  orig: { at: p0 }
  dest: { at: p2 }
map:
  points: { p0: [0, 0], p2: [120, 0], s0: [0, 20], s1: [120, 20] }
  ways: ["p0 - s0 - s1 - p2"]
services:
  shuttle:
    mode: bus
    capacity: 1
    stops:
      - { id: depot, at: s1, dwell_ticks: 1, travel_ticks: 5 }
      - { id: main, at: s0, dwell_ticks: 1, travel_ticks: 5 }
bodies:
  bus_1: { at: s1, size: [10, 2.4, 2.4], service: { line: shuttle, start: depot } }
routes:
  hop:
    from: orig
    to: dest
    direction: bidirectional
    travel_ticks: 8
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 1, exit_ticks: 1 }
  back_walk:
    from: dest
    to: orig
    direction: one_way
    travel_ticks: 1
presence: { a_returner: orig, b_waiter: orig }
variables:
  step: { scope: global, initial: 0, range: 0..100 }
generators:
  inc: { kind: deterministic, variable: step, delta: 1 }
rules:
  first_trip:
    fire: once
    when: { variable: step, above: 1.5 }
    do: [{ action: move, agent: a_returner, route: hop, to: dest }]
  walk_back:
    fire: once
    when: { variable: step, above: 14.5 }
    do: [{ action: move, agent: a_returner, route: back_walk, to: orig }]
  second_waiter:
    fire: once
    when: { variable: step, above: 16.5 }
    do: [{ action: move, agent: b_waiter, route: hop, to: dest }]
  returner_again:
    fire: once
    when: { variable: step, above: 17.5 }
    do: [{ action: move, agent: a_returner, route: hop, to: dest }]
`);
    const reentryBoardings = (fidelitySchedule?: { from_tick: number; to_tick: number; level: "full" | "coarse" }[]) => {
      const trace = runSimfileTrace(reentryWorld, { runId: "reentry", seed: "fr-1", ticks: 40, fidelitySchedule });
      return trace.events
        .filter((e) => e.kind === "service.boarded")
        .map((e) => ({ actor: e.actor, tick: (e.payload as { tick: number }).tick }));
    };
    const expected = reentryBoardings();
    // 0..5 coarse (a_returner enters waitQueues at tick 2), 5..18 full (a_returner boards at 6, returns, b_waiter waits at 17), 18..40 coarse (a_returner arrives at stop at 18 after b_waiter)
    const cfc = reentryBoardings([
      { from_tick: 0, to_tick: 5, level: "coarse" },
      { from_tick: 5, to_tick: 18, level: "full" },
      { from_tick: 18, to_tick: 40, level: "coarse" }
    ]);
    assert.equal(expected[0]?.actor, "a_returner");
    assert.equal(expected[1]?.actor, "b_waiter", "b_waiter arrived at stop at tick 17 before a_returner at tick 18");
    assert.equal(expected[2]?.actor, "a_returner");
    assert.deepEqual(cfc, expected, "coarse -> full -> coarse clears boarded rider from waitQueues and preserves second-trip FIFO");
  });

  it("resolves co-located dwelling bodies at a shared stop deterministically on coarse->full handoff and departs cleanly in full", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: shared-stop-dwell
clock: { seed: ssd-1, tick: 1s, sim_per_tick: 5s }
places:
  p_a: { at: n0 }
  p_mid: { at: n1 }
  p_b: { at: n2 }
map:
  points: { n0: [0, 0], n1: [80, 0], n2: [160, 0] }
  ways: ["n0 - n1 - n2"]
services:
  line_a:
    mode: bus
    stops:
      - { id: sa0, at: n0, dwell_ticks: 1, travel_ticks: 6 }
      - { id: sa1, at: n1, dwell_ticks: 5, travel_ticks: 6 }
  line_b:
    mode: bus
    stops:
      - { id: sb0, at: n2, dwell_ticks: 1, travel_ticks: 6 }
      - { id: sb1, at: n1, dwell_ticks: 5, travel_ticks: 6 }
bodies:
  bus_a: { at: n0, size: [12, 2.4, 2.4], service: { line: line_a, start: sa0 } }
  bus_b: { at: n2, size: [12, 2.4, 2.4], service: { line: line_b, start: sb0 } }
`);
    // Tick 0: dwell at n0/n2. Tick 1: depart toward n1 (6 ticks). Tick 7: both arrive and dwell at n1 (dwell_ticks=5 -> ticks 7..11).
    const s1 = createSimfileTraceSession(simfile, { runId: "ssd-1", seed: "ssd-1", ticks: 35 });
    const s2 = createSimfileTraceSession(simfile, { runId: "ssd-1", seed: "ssd-1", ticks: 35 });

    const r1 = s1.seek(9, { fidelity: "coarse" });
    const r2 = s2.seek(9, { fidelity: "coarse" });
    assert.equal(r1.handoff?.ok, true, "handoff resolves co-located dwelling bodies with zero overlaps");
    assert.deepEqual(r1.sample.bodies, r2.sample.bodies, "stationary overlap resolution is deterministic");

    const busA0 = r1.sample.bodies!.find((b) => b.id === "bus_a")!;
    const busB0 = r1.sample.bodies!.find((b) => b.id === "bus_b")!;
    assert.equal(busA0.stop, "sa1");
    assert.equal(busB0.stop, "sb1");
    assert.equal(
      Math.hypot(busA0.at[0] - busB0.at[0], busA0.at[2] - busB0.at[2]) >= 12.5 - 1e-6,
      true,
      "co-located dwelling buses separated by at least body length + 0.5m"
    );

    // Stepping in full after handoff: both buses must depart cleanly and complete subsequent legs without getting stuck.
    let busAReturned = false;
    let busBReturned = false;
    for (let t = 9; t < 30; t += 1) {
      const step = s1.step();
      const ba = step.sample.bodies!.find((b) => b.id === "bus_a")!;
      const bb = step.sample.bodies!.find((b) => b.id === "bus_b")!;
      if (ba.stop === "sa0") busAReturned = true;
      if (bb.stop === "sb0") busBReturned = true;
    }
    assert.equal(busAReturned, true, "bus_a departed shared stop and reached sa0 in full mode");
    assert.equal(busBReturned, true, "displaced bus_b pulled out cleanly and reached sb0 in full mode");
  });
});
