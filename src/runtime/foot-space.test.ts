import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { FootSpace } from "./foot-space.js";
import type { BodyPose, NavigationGates, NavigationSpec } from "../schema/movement.js";

const nodes: BodyPose[] = [
  [0, 0, 0, 0],
  [4, 0, 0, 0],
  [8, 0, 0, 0],
  [4, 0, 4, 0],
  [4, 0, 8, 0],
  [0, 0, 4, 0],
  [8, 0, 4, 0],
  [30, 0, 0, 0],
  [40, 0, 0, 0]
];
const links: NavigationSpec["links"] = [];
for (const [a, b] of [
  [0, 1],
  [1, 2],
  [1, 3],
  [3, 4],
  [5, 3],
  [3, 6]
])
  links.push([a, b], [b, a]);
links.push([7, 8, "signal"]);
const route = (from: string, to: string, via: NavigationGates) => ({
  from,
  to,
  direction: "one_way",
  travel_ticks: 2,
  walk: { via }
});
const move = (agent: string, route: string, to: string) => ({ action: "move", agent, route, to });
const once = (when: object, ...actions: object[]) => ({ when, fire: "once", do: actions });

function world() {
  return {
    simfile_version: "0.1",
    name: "stationary",
    clock: { seed: "feet", tick: "1m" },
    places: { west: {}, east: {}, front: {}, back: {}, lobby: {}, desk: {}, outside: {} },
    presence: { first: "west", second: "front", host: "lobby" },
    navigation: {
      nodes,
      links,
      foot_starts: { first: 0, host: 1, second: 5 },
      // The host's own spot at the desk: a walker keeps standing only at a spot declared for it.
      foot_places: { host: { desk: 3 } },
      foot_spacing: 0.65,
      changes: [
        { tick: 5, section: "signal", closed: true },
        { tick: 7, section: "signal", closed: false },
        { tick: 12, section: "signal", closed: true }
      ]
    },
    routes: {
      across: route("west", "east", [
        [0, 0],
        [0.5, 1],
        [1, 2]
      ]),
      inside: route("lobby", "desk", [
        [0, 1],
        [1, 3]
      ]),
      back: route("front", "back", [
        [0, 5],
        [0.5, 3],
        [1, 6]
      ]),
      out: route("desk", "outside", [
        [0, 3],
        [1, 4]
      ])
    },
    rules: {
      first: once({ event: "clock.sync" }, move("first", "across", "east")),
      host: once({ event: "navigation.closed", target: "signal" }, move("host", "inside", "desk")),
      second: once({ event: "navigation.opened", target: "signal" }, move("second", "back", "back")),
      out: { when: { event: "navigation.closed", target: "signal" }, do: [move("host", "out", "outside")] }
    }
  };
}

test("idle residents occupy their initial and final standing spots until their next actual departure", () => {
  const source = world();
  const narrow = links.map(([a, b, section]) => [a, b, section ?? ([0, 2, 5, 6].some((n) => n === a || n === b) ? "passage" : undefined)]);
  Object.assign(source.navigation, { links: narrow.map(([a, b, name]) => (name ? [a, b, name] : [a, b])), single_file: ["passage"] });
  const session = createBrowserWorld(JSON.stringify(source), { runId: "standing", ticks: 20 });
  const frames = [];
  while (!session.done) frames.push(session.step().sample);
  assert.equal(frames[4].transit.find((t) => t.agent === "first")?.navigation, "crowded");
  assert.equal(frames[10].transit.find((t) => t.agent === "second")?.navigation, "crowded");
  assert.deepEqual(frames[10].occupancy.desk, ["host"]);
  assert.deepEqual(frames.at(-1)?.occupancy.back, ["second"]);
  assert.deepEqual(frames.at(-1)?.occupancy.outside, ["host"]);
  assert.deepEqual(frames.at(-1)?.occupancy.east, ["first"]);
});

test("an open walkway gives pedestrians room to pass an occupied standing spot", () => {
  const source = world();
  const session = createBrowserWorld(JSON.stringify(source), { runId: "passing", ticks: 5 });
  const frames = [];
  while (!session.done) frames.push(session.step().sample);
  const [x, , z] = nodes[1];
  const trail = frames.flatMap((f) => f.transit.find((t) => t.agent === "first")?.trail ?? []);
  assert.ok(trail.length);
  assert.ok(trail.every(([a, , b]) => Math.hypot(x - a, z - b) >= 0.65 - 1e-8));
  assert.deepEqual(frames.at(-1)?.occupancy.east, ["first"]);
});

test("declared initial foot positions must be real, sufficiently spaced, present residents", () => {
  for (const start of [{ host: 0, first: 0 }, { unknown: 3 }, { host: 90 }]) {
    const spec = world();
    Object.assign(spec.navigation, { foot_starts: start });
    assert.throws(() => createBrowserWorld(JSON.stringify(spec), { runId: "bad", ticks: 2 }), /initial foot/);
  }
});

test("small adjoining rooms admit scaled bodies and interpolate into full-size street lanes", () => {
  const nodes: BodyPose[] = [
    [0, 0, 0, 0],
    [2, 0, 0, 0],
    [6, 0, -2, 0],
    [0, 0, 0.25, 0],
    [2, 0, 0.25, 0],
    [6, 0, 2, 0]
  ];
  const links: NavigationSpec["links"] = [
    [0, 1],
    [1, 2],
    [3, 4],
    [4, 5]
  ];
  const navigation = {
    nodes,
    links,
    foot_spacing: 0.65,
    foot_starts: { a: 0, b: 3 },
    foot_clearance: { 0: 0.16, 1: 0.16, 3: 0.23, 4: 0.23 }
  };
  const source = {
    simfile_version: "0.1",
    name: "scales",
    clock: { seed: "feet", tick: "1m" },
    navigation,
    places: { home: {}, work: {} },
    presence: { a: "home", b: "home" },
    routes: {
      a: route("home", "work", [
        [0, 0],
        [0.45, 1],
        [1, 2]
      ]),
      b: route("home", "work", [
        [0, 3],
        [0.45, 4],
        [1, 5]
      ])
    },
    rules: { leave: once({ event: "clock.sync" }, move("a", "a", "work"), move("b", "b", "work")) }
  };
  const session = createBrowserWorld(JSON.stringify(source), { runId: "scale", ticks: 5 });
  const frames = [];
  while (!session.done) frames.push(session.step().sample);
  assert.deepEqual(frames[2].occupancy.work, ["a", "b"]);
  assert.throws(
    () =>
      createBrowserWorld(JSON.stringify({ ...source, navigation: { ...navigation, foot_clearance: { 0: 0.4, 3: 0.4 } } }), {
        runId: "crowded",
        ticks: 2
      }),
    /overlapping initial foot/
  );
});

test("a body grows along its actual doorway sweep while preserving clearance on both ends and between them", () => {
  const occupied = new FootSpace(1),
    person = {},
    from: BodyPose = [0, 0, 0, 0],
    away: BodyPose = [0, 0, -1, 0];
  occupied.occupy({}, [0, 0, 0.2, 0], [0, 0, 0.2, 0], 0.1);
  assert.ok(occupied.free(person, from, away, 0.3, 0.9));
  assert.equal(occupied.free(person, [0, 0, 0.06, 0], away, 0.3, 0.9), false);
  assert.equal(occupied.free(person, from, [0, 0, -0.1, 0], 0.3, 0.9), false);
  const crossing = new FootSpace(1);
  crossing.occupy({}, [0, 0, 0, 0], [4, 0, 0, 0], 0.2, 0.8);
  assert.equal(crossing.free(person, [2, 0.25, -2, 0], [2, 0.25, 2, 0], 0.3, 0.1), false);
  assert.ok(crossing.free(person, [2, 0.6, -2, 0], [2, 0.6, 2, 0], 0.3, 0.1));
});
