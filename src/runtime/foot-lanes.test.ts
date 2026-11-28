import assert from "node:assert/strict";
import test from "node:test";
import { footLane } from "./foot-lanes.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import type { BodyPose, NavigationGates, NavigationSpec } from "../schema/movement.js";

// Two landings feed one folded stair. An upper room reaches it from a much
// longer corridor than the lower room. Both must participate in its admission.
test("a narrow switchback coordinates short and long approaches to the same stairwell", () => {
  const nodes: BodyPose[] = [
    [-24, 4, 0, 0],
    [0, 4, 0, 0],
    [2, 2, 0, 0],
    [2, 2, 0.8, 0],
    [0, 2, 0.8, 0],
    [0, 2, 0, 0],
    [2, 0, 0, 0],
    [6, 0, 0, 0],
    [0, 2, 3, 0],
    [0, 2, 1.4, 0],
    [6, 0, 2, 0]
  ];
  const paths = [
    [0, 1, 2, 3, 4, 5, 6, 7],
    [8, 9, 4, 5, 6, 10]
  ];
  const links = new Map<string, NavigationSpec["links"][number]>();
  const via: NavigationGates[] = paths.map((path) => {
    let distance = 0;
    const stations = path.map((node, i) => {
      if (i) {
        const previous = path[i - 1],
          a = nodes[previous],
          b = nodes[node];
        distance += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const stair = (previous >= 1 && previous <= 5 && node >= 2 && node <= 6) || previous === 9;
        links.set(previous + "/" + node, stair ? [previous, node, "fold"] : [previous, node]);
      }
      return [distance, node];
    });
    return stations.map(([n, id]) => [n / distance, id]);
  });
  const world = new NavigationWorld({
    nodes,
    links: [...links.values()],
    foot_spacing: 0.5,
    single_file: ["fold"],
    foot_starts: { upper: 0, lower: 8 }
  });
  const upper = new FootJourney(world, { via: via[0] }, false, 4, "upper", "rest");
  const lower = new FootJourney(world, { via: via[1] }, false, 2, "lower", "rest");
  const admission = footLane(upper.trip, world).gates.find((g) => g.approach);
  assert.ok(admission && admission.start > 0);
  assert.ok(footLane(lower.trip, world).gates.some((g) => g.section === admission.section && g.start === 0));
  for (let tick = 1; tick <= 18 && !(upper.done && lower.done); tick++) {
    world.feet!.begin(tick);
    upper.advance(48);
    lower.advance(48);
  }
  assert.equal(upper.done && lower.done, true);
  assert.deepEqual(upper.pose.at!.slice(0, 3), nodes[7].slice(0, 3));
  assert.deepEqual(lower.pose.at!.slice(0, 3), nodes[10].slice(0, 3));
});
