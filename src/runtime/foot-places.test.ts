import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { traceAtBothDetails } from "./foot-detail.test-helper.js";

const move = (agent: string, route: string, to: string) => ({ action: "move", agent, route, to });
const once = (when: object, ...actions: object[]) => ({ when, fire: "once", do: actions });

function world() {
  return {
    simfile_version: "0.1", name: "assigned-desks", clock: { seed: "places", tick: "1m" },
    places: { home: {}, work: {}, elsewhere: {}, east: {} },
    presence: { rider: "home", colleague: "work", walker: "home" },
    navigation: {
      nodes: [[0, 0, 0, 0], [4, 0, 0, 0], [8, 0, 0, 0]], links: [[0, 1, "aisle"], [1, 2, "aisle"]],
      foot_spacing: .65, single_file: ["aisle"], foot_starts: { colleague: 1, walker: 0 },
      foot_places: { rider: { work: 1 } },
      changes: [{ tick: 4, section: "aisle", closed: false }, { tick: 9, section: "aisle", closed: true },
        { tick: 10, section: "aisle", closed: false }],
    },
    routes: {
      bike: { from: "home", to: "work", travel_ticks: 1, mode: "bicycle" },
      leave: { from: "work", to: "elsewhere", travel_ticks: 1, mode: "bicycle" },
      pass: { from: "home", to: "east", direction: "one_way", travel_ticks: 2, walk: { via: [[0, 0], [.5, 1], [1, 2]] } },
    },
    rules: {
      work: once({ event: "clock.sync" }, move("rider", "bike", "work")),
      release: once({ event: "navigation.opened", target: "aisle" }, move("colleague", "leave", "elsewhere")),
      cross: once({ event: "presence.arrived", actor: "rider", target: "work" }, move("walker", "pass", "east")),
      free: { when: { event: "navigation.closed", target: "aisle" }, do: [move("rider", "leave", "elsewhere")] },
    },
  };
}

test("an unbound rider waits for their assigned desk, then occupies it until the next departure", () => {
  const spec = world();
  spec.navigation.changes.unshift({ tick: 0, section: "aisle", closed: true });
  const source = JSON.stringify(spec), options = { ticks: 16, seed: "places", runId: "foot-places" };
  const run = createBrowserWorld(source, options), frames = [];
  while (!run.done) frames.push(run.step());
  const trace = traceAtBothDetails(source, options);
  assert.deepEqual(frames.map(f => f.sample), trace.samples);
  assert.ok(frames[2]!.sample.transit.some(a => a.agent === "rider" && a.navigation === "crowded"));
  assert.deepEqual(frames[4]!.sample.occupancy.work, []);
  assert.deepEqual(frames[5]!.sample.occupancy.work, ["rider"]);
  const arrival = frames[5]!.events.find(e => e.actor === "rider" && e.kind === "presence.arrived")!;
  assert.deepEqual((arrival.payload as { at: number[] }).at, spec.navigation.nodes[1]);
  assert.ok(frames[8]!.sample.transit.some(a => a.agent === "walker" && a.navigation === "crowded"));
  assert.deepEqual(frames.at(-1)!.sample.occupancy.east, ["walker"]);
});

test("assigned foot places require a known person, place, node and personal spacing", () => {
  for (const [actor, place, node] of [["unknown", "work", 1], ["rider", "unknown", 1], ["rider", "work", 9]] as const) {
    const spec = world();
    Object.assign(spec.navigation, { foot_places: { [actor]: { [place]: node } } });
    assert.throws(() => parseSimfileSource(JSON.stringify(spec)), /foot place/);
  }
  const spec = world();
  Object.assign(spec.navigation, { foot_starts: undefined, single_file: undefined, foot_spacing: undefined });
  assert.throws(() => parseSimfileSource(JSON.stringify(spec)), /foot places require foot_spacing/);
});
