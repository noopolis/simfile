import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { BodyPose, NavigationSpec } from "../schema/movement.js";
import { runSimfileTrace } from "./trace-run.js";
import { traceAtBothDetails } from "./foot-detail.test-helper.js";
import { chooseYielders, type JamEdge } from "./foot-jams.js";
import type { FootAccount } from "./foot-walker.js";
import type { TransitSample } from "./types.js";

const spacing = 0.65;

// Single-file alleys chained into a corridor that climbs a stair in the middle, with a
// crowd entering from each end. Opposing claims on neighbouring passages leave both
// crowds waiting on each other.
function corridor(crowd: number, travel: number) {
  const nodes: BodyPose[] = [
    [-16, 0, 0, 0],
    [-10, 0, 0, 0],
    [-4, 0, 0, 0],
    [4, 2, 0, 0],
    [10, 2, 0, 0],
    [16, 2, 0, 0]
  ];
  const links: NavigationSpec["links"] = [];
  for (const [a, b, section] of [
    [0, 1, "west-plaza"],
    [1, 2, "west-alley"],
    [2, 3, "middle"],
    [3, 4, "east-alley"],
    [4, 5, "east-plaza"]
  ] as const)
    links.push([a, b, section], [b, a, section]);
  const people = Array.from({ length: crowd }, (_, i) => i);
  // Everyone ends at a spot of their own in the far plaza.
  const spot = (x: number, i: number) => {
    nodes.push([x, x > 0 ? 2 : 0, (i - (crowd - 1) / 2) * 1.2, 0]);
    links.push([x > 0 ? 5 : 0, nodes.length - 1], [nodes.length - 1, x > 0 ? 5 : 0]);
    return nodes.length - 1;
  };
  const course = (ids: number[]) => ids.map((n, i) => [Math.round((i / (ids.length - 1)) * 100) / 100, n]);
  const by = (prefix: string, x: number, ids: number[]) =>
    Object.fromEntries(people.map((i) => [prefix + i, { via: course([...ids, spot(x, i)]) }]));
  const east = by("w", 19, [0, 1, 2, 3, 4, 5]),
    west = by("e", -19, [5, 4, 3, 2, 1, 0]);
  return {
    simfile_version: "0.1",
    name: "two-crowds",
    clock: { seed: "seed", tick: "1m" },
    places: { west: {}, east: {} },
    presence: Object.fromEntries(people.flatMap((i) => [["w" + i, "west"], ["e" + i, "east"]])),
    routes: {
      eastward: { from: "west", to: "east", travel_ticks: travel, walk: { via: east.w0.via, by_agent: east } },
      westward: { from: "east", to: "west", travel_ticks: travel, walk: { via: west.e0.via, by_agent: west } }
    },
    navigation: { nodes, links, foot_spacing: spacing, single_file: ["west-alley", "middle", "east-alley"] },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: people.flatMap((i) => [
          { action: "move", route: "eastward", agent: "w" + i, to: "east" },
          { action: "move", route: "westward", agent: "e" + i, to: "west" }
        ])
      }
    }
  };
}

const near = (a: BodyPose, b: BodyPose) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function position(sample: TransitSample, t: number): BodyPose | undefined {
  if (!sample.trail || !sample.trailTimes || !sample.at) return sample.at;
  if (t < sample.trailTimes[0]) return;
  const i = sample.trailTimes.findIndex((v) => v >= t);
  if (i <= 0) return sample.trail[i === 0 ? 0 : sample.trail.length - 1];
  const k = (t - sample.trailTimes[i - 1]) / (sample.trailTimes[i] - sample.trailTimes[i - 1]);
  return sample.trail[i - 1].map((v, j) => v + (sample.trail![i][j] - v) * k) as BodyPose;
}

function run(spec: object, ticks: number) {
  const source = JSON.stringify(spec),
    options = { runId: "jam", seed: "s", ticks };
  const session = createBrowserWorld(source, options),
    frames = [];
  while (!session.done) frames.push(session.step());
  const trace = traceAtBothDetails(source, options);
  assert.deepEqual(trace.samples, frames.map((f) => f.sample), "browser and native sessions agree");
  for (const sample of trace.samples)
    for (let part = 0; part <= 48; part++) {
      const feet = sample.transit.map((a) => [a.agent, position(a, part / 48)] as const);
      for (const [i, [id, a]] of feet.entries())
        for (const [other, b] of feet.slice(i + 1))
          if (a && b) assert.ok(near(a, b) >= spacing - 1e-6, `tick ${sample.tick}.${part} ${id}/${other} ${near(a, b)}`);
      // Between the plazas the only walkable ground is the alley and stair line itself.
      for (const [id, a] of feet)
        if (a && a[0] > -10 + 1e-6 && a[0] < 10 - 1e-6) {
          const rise = Math.max(0, Math.min(1, (a[0] + 4) / 8)) * 2;
          assert.ok(Math.abs(a[2]) < 1e-6 && Math.abs(a[1] - rise) < 1e-6, `tick ${sample.tick}.${part} ${id} off the walkway at ${a}`);
        }
    }
  const arrived = new Map<string, number>();
  for (const e of trace.events)
    if (e.kind === "presence.arrived") {
      const { agent, tick } = e.payload as { agent: string; tick: number };
      if (tick > 0) arrived.set(agent, tick);
    }
  return arrived;
}

test("two crowds meeting on a single-file bridge and stair clear it, stepping aside only on walkable ground", () => {
  const crowd = 4,
    arrived = run(corridor(crowd, 6), 60);
  assert.equal(arrived.size, 2 * crowd, "everyone reaches the far end: " + JSON.stringify([...arrived]));
  assert.ok(Math.max(...arrived.values()) <= 60, "the corridor clears within 60 ticks: " + JSON.stringify([...arrived]));
});

test("dense opposing pedestrian standoff on a multi-lane walkway clears with zero permanent hangs", () => {
  const crowd = 6;
  const nodes: BodyPose[] = [
    [-12, 0, 0, 0],
    [-4, 0, 0, 0],
    [4, 0, 0, 0],
    [12, 0, 0, 0]
  ];
  const links: NavigationSpec["links"] = [
    [0, 1, "west-approach", { lanes: 2 }],
    [1, 0, "west-approach", { lanes: 2 }],
    [1, 2, "center-walk", { lanes: 2 }],
    [2, 1, "center-walk", { lanes: 2 }],
    [2, 3, "east-approach", { lanes: 2 }],
    [3, 2, "east-approach", { lanes: 2 }]
  ];
  const people = Array.from({ length: crowd }, (_, i) => i);
  const spot = (x: number, hub: number, i: number) => {
    nodes.push([x, 0, (i - (crowd - 1) / 2) * 1.1, 0]);
    links.push([hub, nodes.length - 1], [nodes.length - 1, hub]);
    return nodes.length - 1;
  };
  const course = (ids: number[]) => ids.map((n, i) => [Math.round((i / (ids.length - 1)) * 100) / 100, n]);
  const east = Object.fromEntries(people.map((i) => ["w" + i, { via: course([spot(-15, 0, i), 0, 1, 2, 3, spot(15, 3, i)]) }]));
  const west = Object.fromEntries(people.map((i) => ["e" + i, { via: course([spot(15, 3, i), 3, 2, 1, 0, spot(-15, 0, i)]) }]));
  const spec = {
    simfile_version: "0.1",
    name: "dense-opposing-standoff",
    clock: { seed: "seed", tick: "1m" },
    places: { west: {}, east: {} },
    presence: Object.fromEntries(people.flatMap((i) => [["w" + i, "west"], ["e" + i, "east"]])),
    routes: {
      eastward: { from: "west", to: "east", travel_ticks: 8, walk: { via: east.w0.via, by_agent: east } },
      westward: { from: "east", to: "west", travel_ticks: 8, walk: { via: west.e0.via, by_agent: west } }
    },
    navigation: { nodes, links, foot_spacing: spacing },
    rules: {
      leave: {
        fire: "once",
        when: { event: "clock.sync" },
        do: people.flatMap((i) => [
          { action: "move", route: "eastward", agent: "w" + i, to: "east" },
          { action: "move", route: "westward", agent: "e" + i, to: "west" }
        ])
      }
    }
  };
  const source = JSON.stringify(spec),
    options = { runId: "dense-standoff", seed: "s", ticks: 45 };
  const session = createBrowserWorld(source, options),
    frames = [];
  while (!session.done) frames.push(session.step());
  const trace = traceAtBothDetails(source, options);
  assert.deepEqual(trace.samples, frames.map((f) => f.sample), "browser and native sessions agree");
  const arrived = new Map<string, number>();
  for (const e of trace.events)
    if (e.kind === "presence.arrived") {
      const { agent, tick } = e.payload as { agent: string; tick: number };
      if (tick > 0) arrived.set(agent, tick);
    }
  assert.equal(arrived.size, 2 * crowd, "all 12 opposing walkers should arrive without hanging: " + JSON.stringify([...arrived]));
});

test("a jam with no spot to step aside to backs off a party with room behind it, not one where its walk begins", () => {
  const account = (actor: string, born: number) =>
    ({ actor, born, stuck: 0, held: [], course: () => ({ lane: { gates: [] } }) }) as unknown as FootAccount;
  // The youngest, just leaving its door, and an older walker arriving there stand in each other's way.
  const leaving = account("leaving", 2), arriving = account("arriving", 1);
  const blame = (t: FootAccount): JamEdge[] => [{ other: t === leaving ? arriving : leaving, physical: true }];
  const picks = chooseYielders([arriving, leaving], blame, () => undefined, 0, (t) => t !== leaving);
  assert.deepEqual(picks.map((p) => p.yielder.actor), ["arriving"]);
  // With nobody able to back off, the youngest still yields as before.
  assert.deepEqual(chooseYielders([arriving, leaving], blame, () => undefined, 0, () => false).map((p) => p.yielder.actor), ["leaving"]);
});
