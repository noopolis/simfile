import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import type { BodySpec } from "../schema/movement.js";

type Path = [number, number, number, number, number][];
const carSize: BodySpec["size"] = [2.4, 1.15, 0.95];
const bikeSize: BodySpec["size"] = [1.4, 0.65, 1.1];

function straight(x: number, z: number, xx: number, zz: number, y = 0): Path {
  const yaw = Math.atan2(zz - z, xx - x);
  return [[0, x, y, z, yaw], [1, xx, y, zz, yaw]];
}

function runScenario(
  paths: Record<string, Path>,
  sizes: Record<string, BodySpec["size"]>,
  durations: Record<string, number>,
  ticks: number
) {
  const specs = Object.entries(paths);
  const source = {
    simfile_version: "0.1",
    name: "road-deadlock-stress",
    clock: { seed: "deadlock", tick: "1s" },
    variables: { open: { scope: "global", initial: 1, range: "0..1" } },
    places: Object.fromEntries(specs.flatMap(([id]) => [[id + "-start", {}], [id + "-end", {}]])),
    presence: Object.fromEntries(specs.map(([id]) => [id, id + "-start"])),
    bodies: Object.fromEntries(specs.map(([id, route]) => [id, { place: id + "-start", at: route[0].slice(1), size: sizes[id] ?? carSize }])),
    routes: Object.fromEntries(specs.map(([id, course]) => [
      id,
      {
        from: id + "-start",
        to: id + "-end",
        travel_ticks: durations[id] ?? 4,
        direction: "one_way",
        clearance: { [id]: { body: id, path: course } }
      }
    ])),
    rules: Object.fromEntries(specs.map(([id]) => [
      id,
      {
        fire: "once",
        when: { variable: "open", above: 0 },
        do: [{ action: "move", agent: id, route: id, to: id + "-end" }]
      }
    ]))
  };
  const world = createBrowserWorld(JSON.stringify(source), { runId: "deadlock-stress", ticks });
  return Array.from({ length: ticks }, () => world.step());
}

const arrival = (steps: ReturnType<typeof runScenario>, id: string): number | undefined =>
  steps.find(s => s.events.some(e => e.kind === "presence.arrived" && e.actor === id && e.target === id + "-end"))?.sample.tick;

test("4-way car and bicycle intersection gridlock resolves deterministically with zero permanent hangs", () => {
  const paths: Record<string, Path> = {
    "east-car": straight(-5, 0, 5, 0),
    "west-bike": straight(5, 0, -5, 0),
    "north-car": straight(0, -5, 0, 5),
    "south-bike": straight(0, 5, 0, -5)
  };
  const sizes: Record<string, BodySpec["size"]> = {
    "east-car": carSize,
    "west-bike": bikeSize,
    "north-car": carSize,
    "south-bike": bikeSize
  };
  const durations = { "east-car": 4, "west-bike": 4, "north-car": 4, "south-bike": 4 };
  const steps = runScenario(paths, sizes, durations, 30);
  for (const id of Object.keys(paths)) {
    const tick = arrival(steps, id);
    assert.ok(tick !== undefined, `${id} should clear the 4-way junction without hanging`);
  }
  // Seeded deadlock resolution must remain bit-for-bit deterministic.
  const replay = runScenario(paths, sizes, durations, 30);
  assert.deepEqual(replay.map(s => s.sample), steps.map(s => s.sample));
});

test("head-on car and bicycle standoff on a shared narrow lane unblocks cleanly", () => {
  const paths: Record<string, Path> = {
    car: straight(-6, 0, 6, 0),
    bike: straight(6, 0, -6, 0)
  };
  const sizes: Record<string, BodySpec["size"]> = { car: carSize, bike: bikeSize };
  const steps = runScenario(paths, sizes, { car: 4, bike: 4 }, 25);
  assert.ok(arrival(steps, "car") !== undefined, "car should clear head-on standoff");
  assert.ok(arrival(steps, "bike") !== undefined, "bicycle should clear head-on standoff");
});
