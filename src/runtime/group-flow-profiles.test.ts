import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { profileNetworks } from "./group-flow-profiles.js";

/** A short street from node 0 to node 1 and a longer path round by node 2, both ridden. */
const world = (costs: string): string => `simfile_version: "0.2"
name: costs
clock: { seed: costs-1, tick: 1s, sim_per_tick: 1s }
movement_profiles:
  ride: { speed: 5, classes: [c], flow_groups: true${costs} }
places:
  a: { at: 0 }
navigation:
  flow_groups: true
  nodes: [[0, 0, 0, 0], [10, 0, 0, 0], [5, 0, 5, 0]]
  links:
    - [0, 1, { classes: [c, street] }]
    - [0, 2, { classes: [c, path] }]
    - [2, 1, { classes: [c, path] }]
`;

const ride = (costs: string) => {
  const { simfile } = parseSimfileSource(world(costs));
  const nodes = simfile.navigation!.nodes.map(([x, , z]) => ({ x: x!, z: z! }));
  return profileNetworks(simfile, ["ride"], nodes, 0.65).get("ride")!.ride(0, 1);
};

describe("profile class costs", () => {
  it("rides the shortest way when no class costs more", () => {
    assert.deepEqual(ride(""), { route: [0, 1], metres: 10 });
  });

  it("takes a longer way to keep off a costly class, and times the ride by its real length", () => {
    const found = ride(", class_costs: { street: 2 }");
    assert.deepEqual(found?.route, [0, 2, 1]);
    assert.ok(Math.abs(found!.metres - 2 * Math.hypot(5, 5)) < 1e-9);
  });

  it("keeps the short way when the detour costs more than the class saves", () => {
    assert.deepEqual(ride(", class_costs: { street: 1.3 }")?.route, [0, 1]);
  });

  it("needs flow groups", () => {
    assert.throws(() => parseSimfileSource(world(", class_costs: { street: 2 }").replace("flow_groups: true,", "flow_groups: false,")), /class_costs needs flow_groups/);
  });
});
