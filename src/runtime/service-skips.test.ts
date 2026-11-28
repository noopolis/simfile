import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld, type BrowserWorldStep } from "../browser/index.js";
import type { BodyPose, ClearanceCourse, NavigationChange, NavigationGates, NavigationSpec } from "../schema/movement.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";

// A one-way loop north → east → south → north. The only road into the east stop is
// "spur"; the south stop can also be reached across the square.
const nodes: BodyPose[] = [[0, 0, 0, 0], [8, 0, 0, 0], [8, 0, 8, 0], [4, 0, 4, 0], [0, 0, 8, 0]];
const links: NavigationSpec["links"] = [
  [0, 1, "spur"], [1, 2, "east-side"], [0, 3, "square"], [3, 2, "square"], [2, 4, "south-side"], [4, 0, "west-side"]
];
const course = (ids: number[]): ClearanceCourse => ids.map((n, i) => [i / (ids.length - 1), ...nodes[n]]);
const gates = (ids: number[]): NavigationGates => ids.map((n, i) => [i / (ids.length - 1), n]);
function fixture(changes: NavigationChange[]) {
  return {
    simfile_version: "0.1", name: "skips", clock: { seed: "city", tick: "1m" },
    places: { yard: {}, market: {} },
    navigation: { nodes, links, changes },
    presence: { rider: "yard" },
    routes: { trip: { from: "yard", to: "market", direction: "one_way", travel_ticks: 4,
      ride: { line: "loop", board: "east", alight: "south", access_ticks: 0, exit_ticks: 1 } } },
    rules: { leave: { fire: "once", when: { event: "clock.sync" }, do: [{ action: "move", route: "trip", agent: "rider", to: "market" }] } },
    bodies: { shuttle: { at: nodes[0], size: [1, .5, 1], service: { line: "loop", start: "north" } } },
    services: {
      loop: {
        mode: "shuttle", stops: [
          { id: "north", dwell_ticks: 1, travel_ticks: 3, path: course([0, 1]), via: gates([0, 1]) },
          { id: "east", dwell_ticks: 1, travel_ticks: 3, path: course([1, 2]), via: gates([1, 2]) },
          { id: "south", dwell_ticks: 1, travel_ticks: 4, path: course([2, 4, 0]), via: gates([2, 4, 0]) }]
      }
    }
  };
}

function pilot(changes: NavigationChange[], ticks: number): BrowserWorldStep[] {
  const options = { runId: "skips", seed: "city", ticks }, source = JSON.stringify(fixture(changes));
  const native = runSimfileTrace(parseSimfileSource(source).simfile, options);
  const browser = createBrowserWorld(source, options), frames: BrowserWorldStep[] = [];
  while (!browser.done) frames.push(browser.step());
  assert.deepEqual(native.samples, frames.map((f) => f.sample), "browser and native sessions agree");
  return frames;
}

test("a run skips a stop a closure cuts off, keeps its riders waiting, and serves it again once it reopens", () => {
  const reopen = 24, frames = pilot([{ tick: 0, section: "spur", closed: true }, { tick: reopen, section: "spur", closed: false }], 40);
  const shuttle = (f: BrowserWorldStep) => f.sample.bodies![0];
  // The run is never held: it leaves north for south across the square.
  assert.ok(frames.every((f) => shuttle(f).navigation !== "blocked"), "the shuttle is never stranded");
  const stops = frames.map((f) => shuttle(f).stop);
  const before = stops.slice(0, reopen);
  assert.ok(before.includes("south") && !before.includes("east"), "east is skipped while its road is closed: " + before);
  assert.ok(frames.slice(1, reopen).some((f) => shuttle(f).skipping?.includes("east")), "the skipped stop is reported");
  // The rider keeps waiting at east and boards only once the shuttle serves it again.
  const boarded = frames.flatMap((f) => f.events).find((e) => e.kind === "service.boarded");
  assert.ok(boarded, "the rider boards");
  assert.ok((boarded.payload as { tick: number }).tick >= reopen, "boarded after reopening");
  assert.equal(boarded.scope, "east");
  assert.ok(frames.slice(0, reopen).every((f) => f.sample.transit.every((t) => t.stage !== "riding")));
});

// A two-lane dead-end street: the only way back is the loop at its far end.
test("a run cornered by a closure turns around onto the opposite lane instead of waiting forever", () => {
  const lanes: BodyPose[] = [[0, 0, 0, 0], [8, 0, 0, 0], [12, 0, 0, 0], [12, 0, 2, Math.PI], [8, 0, 2, Math.PI], [0, 0, 2, Math.PI]];
  const road: NavigationSpec["links"] = [[0, 1, "outbound"], [1, 2, "outbound"], [2, 3, "loop"], [3, 4, "inbound"], [4, 5, "inbound"], [5, 0, "turn"]];
  const leg = (ids: number[]): ClearanceCourse => ids.map((n, i) => [i / (ids.length - 1), ...lanes[n]]);
  const via = (ids: number[]): NavigationGates => ids.map((n, i) => [i / (ids.length - 1), n]);
  const spec = {
    simfile_version: "0.1", name: "corner", clock: { seed: "city", tick: "1m" }, places: { depot: {} },
    navigation: { nodes: lanes, links: road, changes: [{ tick: 0, section: "loop", closed: true }] },
    bodies: { shuttle: { at: lanes[0], size: [1, .5, 1], service: { line: "line", start: "a" } } },
    services: { line: { mode: "shuttle", stops: [
      { id: "a", dwell_ticks: 1, travel_ticks: 3, path: leg([0, 1]), via: via([0, 1]) },
      { id: "b", dwell_ticks: 1, travel_ticks: 4, path: leg([1, 2, 3, 4]), via: via([1, 2, 3, 4]) },
      { id: "c", dwell_ticks: 1, travel_ticks: 4, path: leg([4, 5, 0]), via: via([4, 5, 0]) }] } }
  };
  const options = { runId: "corner", seed: "city", ticks: 30 }, source = JSON.stringify(spec);
  const native = runSimfileTrace(parseSimfileSource(source).simfile, options);
  const browser = createBrowserWorld(source, options), frames: BrowserWorldStep[] = [];
  while (!browser.done) frames.push(browser.step());
  assert.deepEqual(native.samples, frames.map((f) => f.sample), "browser and native sessions agree");
  const shuttle = frames.map((f) => f.sample.bodies![0]);
  let held = 0, longest = 0;
  for (const body of shuttle) { held = body.navigation === "blocked" ? held + 1 : 0; longest = Math.max(longest, held); }
  assert.ok(longest <= 1, "held at the corner for " + longest + " ticks");
  assert.ok(shuttle.some((body) => body.stop === "c"), "the run continues to the stop on the opposite lane");
});
