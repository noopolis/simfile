import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import type { BodyPose, BodySpec } from "../schema/movement.js";
import type { BodySample } from "./types.js";
import { overlaps, sweptEnvelope } from "./clearance-geometry.js";

type Path = [number, number, number, number, number][];
const size: BodySpec["size"] = [2.4, 1.15, .95];
function path(x: number, z: number, xx: number, zz: number, y = 0): Path {
  const yaw = Math.atan2(zz - z, xx - x);
  return [[0, x, y, z, yaw], [1, xx, y, zz, yaw]];
}
const crossing = { east: path(-6, 0, 6, 0), north: path(0, -6, 0, 6) };
function run(paths: Record<string, Path>, durations: Record<string, number> = {}, ticks = 10) {
  const specs = Object.entries(paths);
  const source = {
    simfile_version: "0.1", name: "shared-floor", clock: { seed: "test", tick: "1s" },
    variables: { open: { scope: "global", initial: 1, range: "0..1" } },
    places: Object.fromEntries(specs.flatMap(([id]) => [[id + "-start", {}], [id + "-end", {}]])),
    presence: Object.fromEntries(specs.map(([id]) => [id, id + "-start"])),
    bodies: Object.fromEntries(specs.map(([id, route]) => [id, { place: id + "-start", at: route[0].slice(1), size }])),
    routes: Object.fromEntries(specs.map(([id, course]) => [id, { from: id + "-start", to: id + "-end",
      travel_ticks: durations[id] ?? 3, direction: "one_way", clearance: { [id]: { body: id, path: course } } }])),
    rules: Object.fromEntries(specs.map(([id]) => [id, { fire: "once", when: { variable: "open", above: 0 },
      do: [{ action: "move", agent: id, route: id, to: id + "-end" }] }]))
  };
  const world = createBrowserWorld(JSON.stringify(source), { runId: "clearance-pilot", ticks });
  return Array.from({ length: ticks }, () => world.step());
}
const arrival = (steps: ReturnType<typeof run>, id: string): number | undefined => steps.find(s =>
  s.events.some(e => e.kind === "presence.arrived" && e.actor === id && e.target === id + "-end"))?.sample.tick;

function separated(bodies: BodySample[]): void {
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const [a, b] = [bodies[i], bodies[j]];
    const n = (a.trail || b.trail)?.length ?? 1;
    for (let k = 0; k < n; k++) {
      const pose = (body: BodySample): BodyPose => body.trail?.[k] || body.at;
      assert.equal(overlaps(sweptEnvelope(size, [pose(a)]), sweptEnvelope(size, [pose(b)])), false);
    }
  }
}

test("shared space delays an actual arrival at a crossing and both movers get through", () => {
  const alone = run({ east: crossing.east });
  assert.equal(arrival(alone, "east"), 3);
  const steps = run(crossing);
  for (const step of steps) separated(step.sample.bodies!);
  assert.ok(steps.some(s => s.sample.transit.some(t => t.motion?.some((p, i, all) => i > 0 && p === all[i-1]))));
  assert.deepEqual(["east", "north"].map(id => arrival(steps, id)).sort(), [3, 4]);
  assert.deepEqual(run(crossing).map(s => s.sample), steps.map(s => s.sample));
});

test("a faster follower waits for the leading body, while parallel and grade-separated paths stay independent", () => {
  const queue = run({ lead: path(0, 0, 22, 0), follow: path(-4, 0, 18, 0) }, { lead: 5, follow: 2 });
  for (const step of queue) separated(step.sample.bodies!);
  assert.equal(arrival(queue, "lead"), 5);
  assert.ok(arrival(queue, "follow")! > 2);
  const independent = run({ east: crossing.east, parallel: path(-6, 1.5, 6, 1.5), bridge: path(0, -6, 0, 6, 3) });
  for (const id of ["east", "parallel", "bridge"]) assert.equal(arrival(independent, id), 3);
});

test("starting stacked is refused and a parked body continues to occupy its bay", () => {
  assert.throws(() => run({ one: crossing.east, two: crossing.east }), /overlapping initial bodies/);
  const steps = run({ first: path(0, 0, 5, 0), second: path(-8, 0, 5, 0) }, { first: 1, second: 2 });
  assert.equal(arrival(steps, "first"), 1);
  assert.equal(arrival(steps, "second"), undefined);
  for (const step of steps) separated(step.sample.bodies!);
  assert.deepEqual(steps.at(-1)!.sample.occupancy["second-end"], []);
});
