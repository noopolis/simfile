import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CoarseMovement, coarseDelayFactor, coarseLinkCapacity } from "./coarse-movement.js";
import { StopWaitQueues } from "./coarse-services.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import type { TransitState } from "./types.js";

describe("CoarseMovement", () => {
  it("advances walks link-to-link with BPR link-load delay and exact cyclic opening waits", () => {
    const world = new NavigationWorld({
      nodes: [
        [0, 0, 0, 0],
        [50, 0, 0, 0],
        [100, 0, 0, 0]
      ],
      links: [
        [0, 1, "west", { width: 2 }],
        [1, 2, "east", { width: 2 }]
      ],
      openings: [{ node: 1, cycle_ticks: 6, open_ticks: 2, offset_ticks: 0 }],
      foot_spacing: 0.65,
      single_file: ["east"]
    });
    world.coarseMode = true;
    const coarse = new CoarseMovement(world);

    const capWest = coarseLinkCapacity(world, 0, 1);
    const capEast = coarseLinkCapacity(world, 1, 2);
    assert.ok(capWest > capEast, "single-file east link has lower capacity than wider west link");
    assert.equal(coarseDelayFactor(0, capEast), 1);
    assert.ok(coarseDelayFactor(capEast * 2, capEast) > 2);

    const transit = new Map<string, TransitState>();
    const binding = { via: [[0, 0], [0.5, 1], [1, 2]] as [number, number][] };
    const walk = new FootJourney(world, binding, false, 6, "a", "rest");
    transit.set("a", { agent: "a", from: "start", to: "end", arrivalTick: 6, progress: 0 });

    let done = false;
    coarse.trackWalk(walk, ["a"], 0, transit, () => { done = true; });
    assert.equal(walk.inFootTraffic, false, "coarse walks never attach to FootTraffic");

    // Step through ticks: west takes 3 ticks (1, 2, 3 -> reaches node 1 at tick 3, where opening is closed: open ticks 0,1,6,7).
    // Waits at ticks 4 and 5, then enters east on open tick 6 and takes 3 ticks (6, 7, 8), arriving at tick 8 (matching full FootJourney).
    for (let tick = 1; tick <= 10; tick += 1) {
      coarse.advance(tick, transit, () => { done = true; });
      if (tick === 4) {
        assert.equal(transit.get("a")?.navigation, "waiting", "waits at closed opening");
      }
      if (done) {
        assert.equal(tick, 8, "arrives at tick 8 after opening wait (4..5) plus second link ticks (6..8)");
        assert.equal(transit.get("a")?.arrivalTick, 8);
        assert.equal(transit.get("a")?.at, undefined, "coarse transit omits physical pose");
        assert.equal(transit.get("a")?.motion, undefined, "coarse transit omits motion");
        break;
      }
    }
    assert.equal(done, true);
  });

  it("reroutes around a mid-trip closure and applies bounded encounter delays", () => {
    const world = new NavigationWorld({
      nodes: [
        [0, 0, 0, 0],
        [30, 0, 0, 0],
        [60, 0, 0, 0],
        [30, 0, 30, 0]
      ],
      links: [
        [0, 1, "start"],
        [1, 2, "bridge"],
        [1, 3, "detour_a"],
        [3, 2, "detour_b"]
      ],
      changes: [{ tick: 1, section: "bridge", closed: true }]
    });
    world.coarseMode = true;
    const coarse = new CoarseMovement(world);
    const transit = new Map<string, TransitState>();
    const binding = { via: [[0, 0], [0.5, 1], [1, 2]] as [number, number][] };
    const walk = new FootJourney(world, binding, false, 6, "walker", "rest");
    transit.set("walker", { agent: "walker", from: "a", to: "b", arrivalTick: 6, progress: 0 });

    let arrivedTick = -1;
    coarse.trackWalk(walk, ["walker"], 0, transit, () => { arrivedTick = 0; });
    assert.equal(coarse.applyDelay("walker", 2, 0, transit), true);

    for (let tick = 1; tick <= 20; tick += 1) {
      world.advance(tick);
      coarse.advance(tick, transit, () => { arrivedTick = tick; });
      if (arrivedTick >= 0) break;
    }
    assert.ok(arrivedTick > 6, `expected detour + delay arrival after tick 6, got ${arrivedTick}`);
    assert.equal(walk.done, true);
  });

  it("preserves strict FIFO ordering in StopWaitQueues", () => {
    const queues = new StopWaitQueues();
    queues.enqueue("ring", 0, "b", 10);
    queues.enqueue("ring", 0, "a", 10);
    queues.enqueue("ring", 0, "c", 11);
    queues.enqueue("ring", 0, "b", 12); // idempotent
    assert.deepEqual(queues.queueOf("ring", 0).map((e) => e.actorId), ["b", "a", "c"]);
    queues.remove("a");
    assert.deepEqual(queues.queueOf("ring", 0).map((e) => e.actorId), ["b", "c"]);
  });
});
