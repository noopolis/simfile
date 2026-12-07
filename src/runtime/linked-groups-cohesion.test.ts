import assert from "node:assert/strict";
import { it } from "node:test";

import type { FootJourney } from "./foot-journey.js";
import { LinkedGroups } from "./linked-groups.js";
import type { TransitState } from "./types.js";

const walk = (x: number, progress: number) =>
  ({ done: false, pose: { at: [x, 0, 0, 0] }, trip: { progressSteps: progress, totalSteps: 100 } }) as unknown as FootJourney;

it("holds the members ahead for the last one, but walks on the one standing beside it", () => {
  const groups = new LinkedGroups({ groups: { friends: { members: ["a", "b", "c"], cohesion: 5, split: "never", rejoin: "at_destination" } } });
  // a has run 9 m ahead; c lags at 0 m and b, a hair further along, stands right in front of it.
  const walks = new Map([["a", walk(9, 30)], ["b", walk(0.5, 21)], ["c", walk(0, 20)]]);
  const transit = new Map([...walks.keys()].map((id) => [id, { to: "east" } as TransitState]));
  groups.enforceCohesion(walks, transit, 1);
  assert.equal(walks.get("a")!.trip.cohesionStopAt, 30, "the one far ahead waits");
  assert.equal(walks.get("b")!.trip.cohesionStopAt, undefined, "the one beside the last walks on out of its way");
  assert.equal(walks.get("c")!.trip.cohesionStopAt, undefined, "the last one catches up");
});
