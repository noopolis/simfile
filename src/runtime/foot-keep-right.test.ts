import assert from "node:assert/strict";
import test from "node:test";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { traceAtBothDetails } from "./foot-detail.test-helper.js";

const spacing = 0.65;

// A fast walker overtakes a slow one on a wide walkway, with or without someone coming the other way.
function overtake(oncoming: boolean) {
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
    presence: { fast: "start", slow: "middle", ...(oncoming && { back: "end" }) },
    routes: {
      quick: { from: "start", to: "end", travel_ticks: 6, walk: { via: [[0, 0], [0.25, 1], [1, 2]] } },
      stroll: { from: "middle", to: "end", travel_ticks: 30, walk: { via: [[0, 1], [1, 2]] } },
      home: { from: "end", to: "start", travel_ticks: 8, walk: { via: [[0, 2], [0.75, 1], [1, 0]] } }
    },
    navigation: { nodes, links, foot_spacing: spacing },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: [
          { action: "move", route: "quick", agent: "fast", to: "end" },
          { action: "move", route: "stroll", agent: "slow", to: "end" },
          ...(oncoming ? [{ action: "move", route: "home", agent: "back", to: "start" }] : [])
        ]
      }
    }
  };
}

// Where people walk both ways, the overtaker goes back to its own lane; a crowd all going one way uses the full width.
for (const oncoming of [true, false])
  test(`an overtaking walker ${oncoming ? "returns to its own lane once past when someone comes the other way" : "keeps its line on a one-way walkway"}`, () => {
    const trace = traceAtBothDetails(JSON.stringify(overtake(oncoming)), { runId: "keep-right", seed: "s", ticks: 40 });
    const lane = (agent: string) => trace.samples.flatMap((s) => s.transit.filter((a) => a.agent === agent).flatMap((a) => a.trail ?? []));
    const fast = lane("fast").filter((p) => p[0] > -11), own = fast[0]![2];
    assert.ok(fast.some((p) => Math.abs(p[2] - own) > 0.3), "the fast walker steps out to pass");
    const past = fast.filter((p) => p[0] >= 1 && p[0] < 10);
    assert.ok(past.length > 0, "the fast walker gets past");
    assert.equal(past.every((p) => Math.abs(p[2] - own) < 1e-6), oncoming, "lane once past: " + JSON.stringify(past));
  });
