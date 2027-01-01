import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { BodyPose } from "../schema/movement.js";
import { applyConflictYield } from "./conflict-yield.js";
import type { GuidedTrip } from "./navigation-trip.js";
import type { ConflictTurn } from "./conflict-yield.js";
import type { ConflictZone, NavigationWorld } from "./navigation-world.js";

const zone: ConflictZone = { node: 0, radius: 2, approach: 10, alternate: 3 };

// A walker at `x` on a straight 40 m course along x through the passage node at the origin.
function walker(x: number, east: boolean) {
  const start = east ? -20 : 20, end = -start;
  const trip = { path: [[0, start, 0, 0, 0], [0.5, 0, 0, 0, 0], [1, end, 0, 0, 0]], totalSteps: 40, progressSteps: Math.abs(x - start) } as unknown as GuidedTrip;
  return { at: [x, 0, 0, 0] as BodyPose, priority: 0, trip, skip: false };
}

function passage() {
  return { conflicts: [zone], nodes: [[0, 0, 0, 0]], conflictTurns: new Map<ConflictZone, ConflictTurn>() } as unknown as NavigationWorld;
}

const held = (feet: ReturnType<typeof walker>[]) => feet.map((f) => f.trip.yieldStopAt !== undefined);
const step = (world: NavigationWorld, feet: ReturnType<typeof walker>[], tick: number) => {
  for (const f of feet) delete f.trip.yieldStopAt;
  applyConflictYield(world, feet, [], tick);
  return held(feet);
};

describe("alternating conflict discs", () => {
  it("lets one way through while the other waits, then empties the passage and turns", () => {
    const world = passage();
    const east = walker(-1, true), comingEast = walker(-6, true), west = walker(5, false);
    const feet = [east, comingEast, west];
    // The nearest walker sets the first turn: east walks in, west waits.
    assert.deepEqual(step(world, feet, 0), [false, false, true]);
    // After `alternate` ticks the passage empties: everyone outside waits, those inside finish.
    assert.deepEqual(step(world, feet, 3), [false, true, true]);
    // Once nobody is inside, the turn passes and east waits.
    east.at = [-3, 0, 0, 0];
    east.trip.progressSteps = 17;
    feet.splice(0, 1);
    assert.deepEqual(step(world, feet, 4), [true, false]);
  });

  it("never holds a vehicle on a road through the passage", () => {
    const world = passage();
    const car = walker(-6, true), west = walker(5, false);
    assert.deepEqual(step(world, [west], 0), [false]);
    delete car.trip.yieldStopAt;
    applyConflictYield(world, [west], [car], 1);
    assert.equal(car.trip.yieldStopAt, undefined);
  });

  it("passes the turn after at most twice `alternate` ticks even if the passage never empties", () => {
    const world = passage();
    const stuck = walker(0.5, true), coming = walker(-8, true), west = walker(6, false);
    const feet = [stuck, coming, west];
    assert.deepEqual(step(world, feet, 0), [false, false, true]);
    assert.deepEqual(step(world, feet, 3), [false, true, true], "the passage starts emptying");
    assert.deepEqual(step(world, feet, 5), [false, true, true], "still emptying");
    assert.deepEqual(step(world, feet, 6), [false, true, false], "the turn passes although someone is still inside");
  });
});
