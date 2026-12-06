import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { overlaps } from "./clearance-geometry.js";
import { handoffCoarseToFull } from "./fidelity-handoff.js";
import { LinkedGroups } from "./linked-groups.js";
import { compileRuntime } from "./trace-compile.js";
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
});
