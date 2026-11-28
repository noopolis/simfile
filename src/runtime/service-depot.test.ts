import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld, type BrowserWorldStep } from "../browser/index.js";
import type { BodyPose, ClearanceCourse, NavigationGates, NavigationSpec } from "../schema/movement.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";

// A one-way square loop with a bay at each of two stops, and stalls beside the first bay.
const nodes: BodyPose[] = [[0, 0, 0, 0], [10, 0, 0, 0], [10, 0, 10, 0], [0, 0, 10, 0]];
const links: NavigationSpec["links"] = [[0, 1, "north"], [1, 2, "east"], [2, 3, "south"], [3, 0, "west"]];
const stalls: BodyPose[] = [[-3, 0, -2, 0], [-3, 0, 2, 0]];
const course = (ids: number[]): ClearanceCourse => ids.map((n, i) => [i / (ids.length - 1), ...nodes[n]]);
const gates = (ids: number[]): NavigationGates => ids.map((n, i) => [i / (ids.length - 1), n]);

export function depotWorld(hours?: { from: string; to: string; depot: string }) {
  return {
    simfile_version: "0.1", name: "depot", clock: { seed: "city", tick: "1m", sim_per_tick: "10m" }, places: { yard: {} },
    navigation: { nodes, links },
    bodies: Object.fromEntries(stalls.map((stall, i) => ["shuttle-" + i, { at: stall, stall, size: [1, .5, 1], service: { line: "loop", start: "a" } }])),
    services: {
      loop: {
        mode: "shuttle", ...(hours && { hours }), stops: [
          { id: "a", dwell_ticks: 1, travel_ticks: 3, path: course([0, 1, 2]), via: gates([0, 1, 2]) },
          { id: "c", dwell_ticks: 1, travel_ticks: 3, path: course([2, 3, 0]), via: gates([2, 3, 0]) }]
      }
    }
  };
}

export function pilot(spec: object, ticks: number): BrowserWorldStep[] {
  const options = { runId: "depot", seed: "city", ticks }, source = JSON.stringify(spec);
  const native = runSimfileTrace(parseSimfileSource(source).simfile, options);
  const browser = createBrowserWorld(source, options), frames: BrowserWorldStep[] = [];
  while (!browser.done) frames.push(browser.step());
  assert.deepEqual(native.samples, frames.map((f) => f.sample), "browser and native sessions agree");
  return frames;
}
const same = (a: BodyPose, b: BodyPose) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;

test("a fleet waits in its own stalls and each body pulls into the bay before it departs", () => {
  const frames = pilot(depotWorld(), 24);
  for (const [i, stall] of stalls.entries()) {
    const body = (f: BrowserWorldStep) => f.sample.bodies!.find((b) => b.id === "shuttle-" + i)!;
    assert.ok(same(body(frames[0]).at, stall) || (body(frames[0]).trail ?? []).some((at) => same(at, stall)), "starts in its stall");
    const trail = frames.flatMap((f) => body(f).trail ?? [body(f).at]);
    const leaves = trail.findIndex((at) => !same(at, stall)), bay = trail.findIndex((at) => same(at, nodes[0]));
    assert.ok(leaves >= 0 && bay >= leaves, "pulls out of the stall into the bay");
    assert.ok(frames.some((f) => body(f).stop === "c"), "then runs the loop");
  }
});

test("outside its hours a service finishes its way to the depot and parks every body in its stall", () => {
  // Ten simulated minutes a tick: the service runs from tick 3 (00:30) until tick 12 (02:00).
  const frames = pilot(depotWorld({ from: "00:30", to: "02:00", depot: "a" }), 30);
  for (const [i, stall] of stalls.entries()) {
    const body = (f: BrowserWorldStep) => f.sample.bodies!.find((b) => b.id === "shuttle-" + i)!;
    for (const f of frames.slice(0, 3)) {
      assert.ok(same(body(f).at, stall), "parked before opening");
      assert.equal(body(f).outOfService, true);
    }
    assert.ok(frames.slice(3, 12).some((f) => body(f).stop === "c"), "runs during its hours");
    assert.ok(frames.slice(3, 12).every((f) => !body(f).outOfService));
    const last = body(frames.at(-1)!);
    assert.ok(same(last.at, stall), "back in its stall after hours: " + last.at);
    assert.equal(last.stop, "a");
    assert.equal(last.outOfService, true);
  }
});

test("service hours must name a depot stop of the service", () => {
  const spec = depotWorld({ from: "00:30", to: "02:00", depot: "nowhere" });
  assert.throws(() => parseSimfileSource(JSON.stringify(spec)), /unknown depot stop/);
});
