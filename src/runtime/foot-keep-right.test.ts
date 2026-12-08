import assert from "node:assert/strict";
import test from "node:test";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { traceAtBothDetails } from "./foot-detail.test-helper.js";

const spacing = 0.65;

// A fast walker overtakes a slow one on a wide walkway, then steps back to its own right.
function overtake() {
  const nodes: BodyPose[] = [
    [-12, 0, 0, 0],
    [-6, 0, 0, 0],
    [12, 0, 0, 0]
  ];
  const links: NavigationSpec["links"] = [
    [0, 1, "walk", { width: 3 }],
    [1, 0, "walk", { width: 3 }],
    [1, 2, "walk", { width: 3 }],
    [2, 1, "walk", { width: 3 }]
  ];
  return {
    simfile_version: "0.1",
    name: "keep-right",
    clock: { seed: "seed", tick: "1m" },
    places: { start: {}, middle: {}, end: {} },
    presence: { fast: "start", slow: "middle" },
    routes: {
      quick: { from: "start", to: "end", travel_ticks: 6, walk: { via: [[0, 0], [0.25, 1], [1, 2]] } },
      stroll: { from: "middle", to: "end", travel_ticks: 30, walk: { via: [[0, 1], [1, 2]] } }
    },
    navigation: { nodes, links, foot_spacing: spacing },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: [
          { action: "move", route: "quick", agent: "fast", to: "end" },
          { action: "move", route: "stroll", agent: "slow", to: "end" }
        ]
      }
    }
  };
}

test("a walker who stepped out to overtake goes back to its own right once past", () => {
  const trace = traceAtBothDetails(JSON.stringify(overtake()), { runId: "keep-right", seed: "s", ticks: 40 });
  const lane = (agent: string) => trace.samples.flatMap((s) => s.transit.filter((a) => a.agent === agent).flatMap((a) => a.trail ?? []));
  const own = lane("slow").find((p) => p[0] > -5 && p[0] < 0)![2];
  const fast = lane("fast").filter((p) => p[0] > -11);
  assert.ok(fast.some((p) => Math.abs(p[2] - own) > 0.3), "the fast walker steps out to pass");
  const past = fast.filter((p) => p[0] >= 0);
  assert.ok(past.length > 0 && past.every((p) => Math.abs(p[2] - own) < 1e-6), "once past it walks its own lane again: " + JSON.stringify(past));
});
