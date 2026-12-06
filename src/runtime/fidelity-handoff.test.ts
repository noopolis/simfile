import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { overlaps } from "./clearance-geometry.js";
import { handoffCoarseToFull } from "./fidelity-handoff.js";
import { LinkedGroups } from "./linked-groups.js";
import { compileRuntime } from "./trace-compile.js";
import { runSimfileTrace } from "./trace-run.js";
import type { TransitState } from "./types.js";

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
});
