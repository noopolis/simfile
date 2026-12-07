import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import "../wasm/register-embedded.js";
import type { BodyPose, BodySpec } from "../schema/movement.js";
import type { BodySample } from "./types.js";
import { overlaps, poseOnCourse, sweptEnvelope } from "./clearance-geometry.js";

type Path = [number, number, number, number, number][];
const size: BodySpec["size"] = [2.4, 1.15, .95];
function path(x: number, z: number, xx: number, zz: number, y = 0): Path {
  const yaw = Math.atan2(zz - z, xx - x);
  return [[0, x, y, z, yaw], [1, xx, y, zz, yaw]];
}
const crossing = { east: path(-6, 0, 6, 0), north: path(0, -6, 0, 6) };
function run(
  paths: Record<string, Path>,
  durations: Record<string, number> = {},
  ticks = 10,
  sizes: Record<string, BodySpec["size"]> = {},
  wasmCore = false
) {
  const specs = Object.entries(paths);
  const source = {
    simfile_version: "0.1", name: "shared-floor", clock: { seed: "test", tick: "1s" },
    variables: { open: { scope: "global", initial: 1, range: "0..1" } },
    places: Object.fromEntries(specs.flatMap(([id]) => [[id + "-start", {}], [id + "-end", {}]])),
    presence: Object.fromEntries(specs.map(([id]) => [id, id + "-start"])),
    bodies: Object.fromEntries(specs.map(([id, route]) => [id, { place: id + "-start", at: route[0].slice(1), size: sizes[id] ?? size }])),
    routes: Object.fromEntries(specs.map(([id, course]) => [id, { from: id + "-start", to: id + "-end",
      travel_ticks: durations[id] ?? 3, direction: "one_way", clearance: { [id]: { body: id, path: course } } }])),
    rules: Object.fromEntries(specs.map(([id]) => [id, { fire: "once", when: { variable: "open", above: 0 },
      do: [{ action: "move", agent: id, route: id, to: id + "-end" }] }]))
  };
  const world = createBrowserWorld(JSON.stringify(source), { runId: "clearance-pilot", ticks, wasmCore });
  if (wasmCore && specs.length > 0) assert.equal(world.wasmCoreActive, true);
  return Array.from({ length: ticks }, () => world.step());
}
function runBoth(
  paths: Record<string, Path>,
  durations: Record<string, number> = {},
  ticks = 10,
  sizes: Record<string, BodySpec["size"]> = {}
) {
  const js = run(paths, durations, ticks, sizes, false);
  const wasm = run(paths, durations, ticks, sizes, true);
  assert.deepEqual(wasm.map(stableStringify), js.map(stableStringify));
  return js;
}
const arrival = (steps: ReturnType<typeof run>, id: string): number | undefined => steps.find(s =>
  s.events.some(e => e.kind === "presence.arrived" && e.actor === id && e.target === id + "-end"))?.sample.tick;

function separated(bodies: BodySample[], sizes: Record<string, BodySpec["size"]> = {}): void {
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
    const [a, b] = [bodies[i], bodies[j]];
    const n = (a.trail || b.trail)?.length ?? 1;
    for (let k = 0; k < n; k++) {
      const pose = (body: BodySample): BodyPose => body.trail?.[k] || body.at;
      assert.equal(overlaps(sweptEnvelope(sizes[a.id] ?? size, [pose(a)]), sweptEnvelope(sizes[b.id] ?? size, [pose(b)])), false);
    }
  }
}

test("shared space delays an actual arrival at a crossing and both movers get through", () => {
  const alone = runBoth({ east: crossing.east });
  assert.equal(arrival(alone, "east"), 3);
  const steps = runBoth(crossing);
  for (const step of steps) separated(step.sample.bodies!);
  assert.ok(steps.some(s => s.sample.transit.some(t => t.motion?.some((p, i, all) => i > 0 && p === all[i-1]))));
  assert.deepEqual(["east", "north"].map(id => arrival(steps, id)).sort(), [3, 4]);
  assert.deepEqual(run(crossing).map(s => s.sample), steps.map(s => s.sample));
});

test("a faster follower waits for the leading body, while parallel and grade-separated paths stay independent", () => {
  const queue = runBoth({ lead: path(0, 0, 22, 0), follow: path(-4, 0, 18, 0) }, { lead: 5, follow: 2 });
  for (const step of queue) separated(step.sample.bodies!);
  assert.equal(arrival(queue, "lead"), 5);
  assert.ok(arrival(queue, "follow")! > 2);
  const independent = runBoth({ east: crossing.east, parallel: path(-6, 1.5, 6, 1.5), bridge: path(0, -6, 0, 6, 3) });
  for (const id of ["east", "parallel", "bridge"]) assert.equal(arrival(independent, id), 3);
});

test("starting stacked is refused and a parked body continues to occupy its bay", () => {
  assert.throws(() => run({ one: crossing.east, two: crossing.east }), /overlapping initial bodies/);
  assert.throws(() => run({ one: crossing.east, two: crossing.east }, {}, 10, {}, true), /overlapping initial bodies/);
  const steps = runBoth({ first: path(0, 0, 5, 0), second: path(-8, 0, 5, 0) }, { first: 1, second: 2 });
  assert.equal(arrival(steps, "first"), 1);
  assert.equal(arrival(steps, "second"), undefined);
  for (const step of steps) separated(step.sample.bodies!);
  assert.deepEqual(steps.at(-1)!.sample.occupancy["second-end"], []);
});

type GroundPose = [number, number, number];
function curvedPath(poses: GroundPose[]): Path {
  let length = 0;
  const stations = poses.map(([x, z, heading], i) => {
    if (i) length += Math.hypot(x - poses[i-1][0], z - poses[i-1][1]);
    return [length, x, 0, z, heading] as Path[number];
  });
  return stations.map(([d, x, y, z, h]) => [d / length, x, y, z, h]);
}
function arc(x: number, z: number, radius: number, start: number, end: number): GroundPose[] {
  return Array.from({ length: 7 }, (_, i) => {
    const angle = start + (end - start) * i / 6;
    return [x + radius * Math.cos(angle), z + radius * Math.sin(angle), angle + Math.sign(end - start) * Math.PI / 2];
  });
}

test("a turning bus leaves the junction before the car queued behind it", () => {
  const sizes: Record<string, BodySpec["size"]> = { leading: [4.32, 1.23, 1.46], early: [2.44, 1.19, .96] };
  const radius = .79, pi = Math.PI;
  const paths = {
    leading: curvedPath([[0, 0, 0], ...arc(.6, -radius, radius, pi / 2, -pi / 2), [-12, -2 * radius, -pi]]),
    early: path(-4.02, 0, 15, 0),
  };
  // The follower sorts first under the normal departure order.
  const steps = runBoth(paths, { early: 1, leading: 1 }, 12, sizes);
  assert.equal(arrival(steps, "leading"), 1);
  assert.ok(arrival(steps, "early")! > 1);
  for (const { sample } of steps) separated(sample.bodies!, sizes);
});

test("a turning body keeps a clear exit while another approaches the same narrow junction", () => {
  const pi = Math.PI;
  const paths = {
    across: curvedPath([[5, -.8, pi], ...arc(0, 0, .8, -pi / 2, -3 * pi / 2), [3, .8, 0], [5, 3, pi / 4], [7, 4, 0]]),
    bend: curvedPath([[.8, 7, -pi / 2], ...arc(1.8, 1.8, 1, pi, 1.5 * pi), [8, .8, 0]])
  };
  const steps = runBoth(paths, { across: 3, bend: 4 });
  assert.ok(arrival(steps, "across") && arrival(steps, "bend"));
  assert.ok(steps.some(s => s.sample.transit.some(t => t.motion?.some((p, i, all) => i && p === all[i-1]))));
  for (const { sample } of steps) separated(sample.bodies!);
});

test("an extremely slow move on a short authored course has bounded lookahead", () => {
  const lanes = { slow: path(0, 0, 1, 0), free: path(0, 3, 1, 3) };
  const steps = runBoth(lanes, { slow: 1_000_000, free: 1 }, 3);
  assert.equal(arrival(steps, "free"), 1);
  const slow = steps[1].sample.transit.find(t => t.agent === "slow")!;
  assert.ok(Math.abs(slow.progress! - 1e-6) < 1e-10);
});

test("the stationary access portion of a trip leaves its future crossing available", () => {
  const hold: Path = [[0, -4, 0, 0, 0], [.75, -4, 0, 0, 0], [1, 4, 0, 0, 0]];
  const steps = runBoth({ early: hold, crossing: path(0, -4, 0, 4) }, { early: 4, crossing: 2 });
  assert.equal(arrival(steps, "crossing"), 2);
  assert.equal(arrival(steps, "early"), 4);
  for (const { sample } of steps) separated(sample.bodies!);
});

test("recorded headings interpolate the shortest arc with portable arithmetic", () => {
  const turning = (a: number, b: number): Path => [[0, 0, 0, 0, a], [1, 1, 0, 0, b]];
  assert.equal(poseOnCourse(turning(0, .294), .375)[3], .375 * .294);
  const start = Math.PI - .2, end = -Math.PI + .2;
  assert.equal(poseOnCourse(turning(start, end), .5)[3], Math.PI);
});
