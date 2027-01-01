import assert from "node:assert/strict";
import test from "node:test";
import type { ClearanceCourse } from "../schema/movement.js";
import { backOff } from "./foot-jams.js";
import type { FootLane } from "./foot-lanes.js";
import { FootSpace } from "./foot-space.js";
import type { FootAccount } from "./foot-walker.js";
import type { GuidedTrip } from "./navigation-trip.js";

const diameter = 0.5;

// A walker on a straight ten-step course along x, standing at `step`.
function walker(actor: string, from: number, to: number, step: number) {
  const course: ClearanceCourse = [[0, from, 0, 0, 0], [1, to, 0, 0, 0]];
  const lane = { size: () => diameter, sweepSize: () => [diameter, diameter], side: () => course } as unknown as FootLane;
  const trip = { totalSteps: 10, progressSteps: step } as GuidedTrip;
  const at: [number, number, number, number] = [from + ((to - from) * step) / 10, 0, 0, 0];
  const token = { actor, born: 0, hold: false, diameter, side: 0, held: [], here: at, course: () => ({ trip, lane }) } as FootAccount;
  return { token, lane, trip, step, at, knots: [] };
}

// Backing off asks only those behind it going its own way to back away too; one coming
// the other way is in its path, and pushing it back along its own course would only
// press it further into the walker.
test("a walker backing off asks same-way followers to back off, never oncoming walkers", () => {
  for (const [label, other, expected] of [
    ["follower", walker("b", 0, 10, 4.3), true],
    ["oncoming", walker("b", 10, 0, 5.7), false]
  ] as const) {
    const space = new FootSpace(diameter);
    space.occupy(other.token, other.at, other.at, diameter);
    const backing = walker("a", 0, 10, 5);
    let asked = false;
    backOff(backing, space, 0, 1, () => (asked = true));
    assert.equal(asked, expected, label);
  }
});
