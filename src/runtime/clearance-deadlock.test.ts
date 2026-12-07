import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import "../wasm/register-embedded.js";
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
  ticks: number,
  wasmCore = false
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
  const world = createBrowserWorld(JSON.stringify(source), { runId: "deadlock-stress", ticks, wasmCore });
  if (wasmCore && specs.length > 0) assert.equal(world.wasmCoreActive, true);
  return Array.from({ length: ticks }, () => world.step());
}

function runScenarioBoth(
  paths: Record<string, Path>,
  sizes: Record<string, BodySpec["size"]>,
  durations: Record<string, number>,
  ticks: number
) {
  const js = runScenario(paths, sizes, durations, ticks, false);
  const wasm = runScenario(paths, sizes, durations, ticks, true);
  assert.deepEqual(wasm.map(stableStringify), js.map(stableStringify));
  return js;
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
  const steps = runScenarioBoth(paths, sizes, durations, 30);
  for (const id of Object.keys(paths)) {
    const tick = arrival(steps, id);
    assert.ok(tick !== undefined, `${id} should clear the 4-way junction without hanging`);
  }
  // Seeded deadlock resolution must remain bit-for-bit deterministic.
  const replay = runScenario(paths, sizes, durations, 30, true);
  assert.deepEqual(replay.map(s => s.sample), steps.map(s => s.sample));
});

test("head-on car and bicycle standoff on a shared narrow lane unblocks cleanly", () => {
  const paths: Record<string, Path> = {
    car: straight(-6, 0, 6, 0),
    bike: straight(6, 0, -6, 0)
  };
  const sizes: Record<string, BodySpec["size"]> = { car: carSize, bike: bikeSize };
  const steps = runScenarioBoth(paths, sizes, { car: 4, bike: 4 }, 25);
  assert.ok(arrival(steps, "car") !== undefined, "car should clear head-on standoff");
  assert.ok(arrival(steps, "bike") !== undefined, "bicycle should clear head-on standoff");
});

test("multi-pose L-turn slice out of and into a tight multi-bike rack clears parked neighbors", () => {
  // Mirrors Canal Ward bicycle racks (scale 0.7): bike 1.204x0.434, stall pitch 0.574 (0.14m side gap).
  const rackBike: BodySpec["size"] = [1.204, 0.434, 0.924];
  const exitPath: Path = [
    [0, 0, 0, -2.155, Math.PI / 2],
    [0.25, 0, 0, -0.85, Math.PI / 2],
    [0.35, -0.15, 0, -0.58, 2.356],
    [0.45, -0.38, 0, -0.47, Math.PI],
    [1, -6, 0, -0.47, Math.PI]
  ];
  const enterPath: Path = [
    [0, 6, 0, 2.155, Math.PI],
    [0.55, 0.38, 0, 2.155, Math.PI],
    [0.65, 0.15, 0, 2.045, -2.356],
    [0.75, 0, 0, 1.775, -Math.PI / 2],
    [1, 0, 0, 0.47, -Math.PI / 2]
  ];
  const source = {
    simfile_version: "0.1",
    name: "rack-clearance",
    clock: { seed: "rack", tick: "1s" },
    variables: { open: { scope: "global", initial: 1, range: "0..1" } },
    places: { a: {}, b: {}, c: {}, d: {}, parked: {} },
    presence: { "wisp-047": "a", "wisp-101": "c" },
    bodies: {
      "wisp-047": { place: "a", at: exitPath[0].slice(1), size: rackBike },
      "left-neighbor": { place: "parked", at: [-0.574, 0, -2.155, Math.PI / 2], size: rackBike },
      "right-neighbor": { place: "parked", at: [0.574, 0, -2.155, Math.PI / 2], size: rackBike },
      "wisp-101": { place: "c", at: enterPath[0].slice(1), size: rackBike },
      "dest-neighbor": { place: "parked", at: [0.574, 0, 0.47, -Math.PI / 2], size: rackBike }
    },
    routes: {
      leave: { from: "a", to: "b", travel_ticks: 1, direction: "one_way", clearance: { "wisp-047": { body: "wisp-047", path: exitPath } } },
      arrive: { from: "c", to: "d", travel_ticks: 1, direction: "one_way", clearance: { "wisp-101": { body: "wisp-101", path: enterPath } } }
    },
    rules: {
      "go-leave": { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "wisp-047", route: "leave", to: "b" }] },
      "go-arrive": { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: "wisp-101", route: "arrive", to: "d" }] }
    }
  };
  const serialized = JSON.stringify(source);
  const jsWorld = createBrowserWorld(serialized, { runId: "rack-clearance", ticks: 6, wasmCore: false });
  const wasmWorld = createBrowserWorld(serialized, { runId: "rack-clearance", ticks: 6, wasmCore: true });
  assert.equal(wasmWorld.wasmCoreActive, true);
  const steps = Array.from({ length: 6 }, () => jsWorld.step());
  const wasmSteps = Array.from({ length: 6 }, () => wasmWorld.step());
  assert.deepEqual(wasmSteps.map(stableStringify), steps.map(stableStringify));
  assert.ok(steps.some(s => s.events.some(e => e.kind === "presence.arrived" && e.actor === "wisp-047")), "wisp-047 should exit tight rack cleanly");
  assert.ok(steps.some(s => s.events.some(e => e.kind === "presence.arrived" && e.actor === "wisp-101")), "wisp-101 should enter tight rack cleanly");
});
