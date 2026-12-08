import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TripTally, type TripHolder } from "./group-flow-trip-tally.js";

describe("trip tally", () => {
  it("counts a walk to a stop, the ride and the walk on as one trip by the ride's mode", () => {
    const tally = new TripTally(new Set(["stop-a", "stop-b"]));
    const group: TripHolder = { members: ["m1", "m2"] };
    tally.leg(group, "walk");
    tally.arrive(group, "stop-a");
    tally.leg(group, "tram");
    tally.arrive(group, "stop-b");
    tally.leg(group, "walk");
    assert.deepEqual(tally.take(), {});
    tally.arrive(group, "work");
    assert.deepEqual(tally.take(), { tram: 2 });
    assert.deepEqual(tally.take(), {}, "trips reset as read");
  });

  it("counts a walk alone as a walk and a ride by profile as the profile", () => {
    const tally = new TripTally(new Set());
    const walker: TripHolder = { members: ["w"] }, rider: TripHolder = { members: ["r1", "r2", "r3"] };
    tally.leg(walker, "walk");
    tally.leg(rider, "walk");
    tally.leg(rider, "bike");
    tally.leg(rider, "walk");
    tally.arrive(walker, "shop");
    tally.arrive(rider, "work");
    tally.arrive(rider, "work");
    assert.deepEqual(tally.take(), { walk: 1, bike: 3 });
  });
});
