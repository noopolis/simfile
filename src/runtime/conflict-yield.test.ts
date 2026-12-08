import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";

const world = `simfile_version: "0.2"
name: conflict-disc
clock: { seed: cfl-1, tick: 1s, sim_per_tick: 1s }
places:
  north: { at: n, classes: [apron] }
  south: { at: s, classes: [apron] }
  west: { at: w, classes: [apron] }
  east: { at: e, classes: [apron] }
map:
  points:
    n: [0, -20]
    s: [0, 20]
    w: [-8, 0]
    e: [20, 0]
    x: [0, 0]
  ways:
    - { chain: "n - x - s", section: ns_way, classes: [walkway] }
    - { chain: "w - x - e", section: we_way, classes: [service_lane] }
movement_profiles:
  walker:
    speed: 4
    size: [0.65, 0.65, 1.7]
    classes: [walkway]
    rest_classes: [apron]
    yield_priority: 5
  tug:
    speed: 4
    size: [3, 2, 2]
    classes: [service_lane]
    rest_classes: [apron]
    yield_priority: 20
access:
  base: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ped: north, driver: west }
actors:
  ped: { policy: goer, access: base, profile: walker, goals: [{ at: south, by: "00:00" }] }
  driver: { policy: goer, access: base, profile: tug, goals: [{ at: east, by: "00:00" }] }
navigation:
  conflicts:
    - { node: x, radius: 2.5, approach: 12 }
`;

describe("conflict discs", () => {
  it("holds the lower priority mover until the higher one has cleared the disc", () => {
    const { simfile } = parseSimfileSource(world);
    const trace = runSimfileTrace(simfile, { runId: "cfl", seed: "cfl-1", ticks: 20 });
    const ped = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ped" && e.target === "south");
    const tug = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "driver" && e.target === "east");
    assert.ok(ped && tug);
    const pedTick = (ped.payload as { tick: number }).tick;
    const tugTick = (tug.payload as { tick: number }).tick;
    assert.ok(tugTick < pedTick, `tug ${tugTick} clears before walker ${pedTick}`);
  });

  it("does not hold a mover that has already left the disc behind", () => {
    // The walker starts just past the crossing, inside the approach ring, and walks away from it.
    const leaving = world
      .replace("  south: { at: s, classes: [apron] }", "  south: { at: s, classes: [apron] }\n  past: { at: p, classes: [apron] }")
      .replace("    x: [0, 0]", "    x: [0, 0]\n    p: [0, 3]")
      .replace('"n - x - s"', '"n - x - p - s"')
      .replace("presence: { ped: north,", "presence: { ped: past,");
    const arrival = (source: string): number => {
      const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "cfl", seed: "cfl-1", ticks: 20 });
      const ped = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ped" && e.target === "south");
      assert.ok(ped);
      return (ped.payload as { tick: number }).tick;
    };
    assert.equal(arrival(leaving), arrival(leaving.replace(/\n    - \{ node: x[^\n]*/, "").replace("navigation:\n  conflicts:", "")));
  });

  it("lets movers of one priority cross a disc together", () => {
    // Two walkers meet at the crossing: neither waits for the other.
    const walkers = world
      .replace("{ chain: \"w - x - e\", section: we_way, classes: [service_lane] }", "{ chain: \"w - x - e\", section: we_way, classes: [walkway] }")
      .replace("driver: { policy: goer, access: base, profile: tug,", "driver: { policy: goer, access: base, profile: walker,");
    const arrivals = (source: string): number[] => {
      const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "cfl", seed: "cfl-1", ticks: 20 });
      return ["ped", "driver"].map((actor) => {
        const event = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === actor && (e.target === "south" || e.target === "east"));
        assert.ok(event, actor);
        return (event.payload as { tick: number }).tick;
      });
    };
    assert.deepEqual(arrivals(walkers), arrivals(walkers.replace(/\n    - \{ node: x[^\n]*/, "").replace("navigation:\n  conflicts:", "")));
  });
});
