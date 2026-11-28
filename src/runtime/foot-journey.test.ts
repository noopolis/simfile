import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { poseOnCourse } from "../kernel/course.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { FootJourney } from "./foot-journey.js";
import { NavigationWorld } from "./navigation-world.js";
import type { BodyPose, ClearanceCourse, NavigationChange, NavigationGates, NavigationSpec } from "../schema/movement.js";

const nodes: BodyPose[] = [[0, 0, 0, 0], [4, 0, 0, 0], [8, 0, 0, 0], [4, 0, 4, 0], [8, 0, 4, 0],
[20, 0, 0, 0], [24, 0, 0, 0], [28, 0, 0, 0], [24, 0, 4, 0], [28, 0, 4, 0]];
const links: NavigationSpec["links"] = [];
for (const offset of [0, 5]) {
  for (const [a, b, id] of [[0, 1, "front"], [1, 2, "direct"], [1, 3, "other"], [3, 4, "other"], [4, 2, "other"]] as const) {
    links.push([offset + a, offset + b, id + offset], [offset + b, offset + a, id + offset]);
  }
}
const via: NavigationGates = [[0, 0], [.5, 1], [1, 2]];
const exit: NavigationGates = [[0, 5], [.5, 6], [1, 7]];
const close = (tick: number, section: string, closed = true): NavigationChange => ({ tick, section, closed });
function source(changes: NavigationChange[], travel: object, extra = {}) {
  return {
    simfile_version: "0.1", name: "walking", clock: { tick: "1m", seed: "feet" },
    navigation: { nodes, links, changes }, places: { home: {}, work: {} }, presence: { a: "home", b: "home" },
    routes: { trip: { from: "home", to: "work", direction: "one_way", travel_ticks: 4, ...travel } },
    rules: { leave: { fire: "once", when: { event: "clock.sync" }, do: [{ action: "move", agent: "a", with: ["b"], route: "trip", to: "work" }] } },
    ...extra
  };
}
function run(f: ReturnType<typeof source>, ticks = 20) {
  const config = { runId: "walk", ticks, seed: "feet" };
  const native = runSimfileTrace(parseSimfileSource(JSON.stringify(f)).simfile, config);
  const b = createBrowserWorld(JSON.stringify({ ...f, navigation: { nodes, links } }), config);
  const frames = [];
  while (!b.done) {
    const tick = b.tick;
    b.scheduleNavigation(f.navigation.changes.filter(c => c.tick === tick));
    assert.equal(b.tick, tick);
    frames.push(b.step());
  }
  assert.deepEqual(frames.map(s => s.sample), native.samples);
  assert.deepEqual(frames.flatMap(s => s.events), native.events);
  return frames;
}
const rider = (s: ReturnType<typeof run>[number]) => s.sample.transit.find(a => a.agent === "a");
const arrived = (f: ReturnType<typeof run>) => f.find(s => s.sample.occupancy.work.includes("a"))?.sample.tick;
test("ordinary walking reroutes from the occupied link, holds, and resumes to the same place with exact turn times", () => {
  const base = run(source([], { walk: { via } }));
  assert.equal(arrived(base), 4);
  const f = run(source([close(2, "direct0"), close(3, "other0"), close(6, "other0", false)], { walk: { via } }));
  assert.equal(arrived(f), 11);
  assert.deepEqual(rider(f[4])!.at?.slice(0, 3), nodes[1].slice(0, 3));
  assert.equal(rider(f[4])?.navigation, "blocked");
  assert.equal(rider(f[4])?.trail, undefined);
  assert.deepEqual(rider(f[7])!.at?.slice(0, 3), nodes[3].slice(0, 3));
  assert.equal(rider(f[6])?.at?.[3], Math.round(Math.PI / 2 * 1e10) / 1e10);
  const event = f[11].events.find(e => e.kind === "presence.arrived" && e.actor === "a");
  assert.deepEqual((event!.payload as { at: BodyPose }).at.slice(0, 3), nodes[2].slice(0, 3));
  assert.deepEqual(f[11].sample.occupancy.work, ["a", "b"]);
  const fast = run(source([close(0, "direct0")], { travel_ticks: 1, walk: { via } }));
  const corner = rider(fast[1])!;
  assert.deepEqual(corner.trailTimes, [0, .5, 1]);
  assert.deepEqual(corner.trail!.map(p => p.slice(0, 3)), [nodes[0], nodes[1], nodes[3]].map(p => p.slice(0, 3)));
  assert.equal(corner.trail![1][3], Math.round(Math.PI / 2 * 1e10) / 1e10);
});
const stops = [
  { id: "west", dwell_ticks: 1, travel_ticks: 2, path: [[0, ...nodes[2]], [1, ...nodes[5]]] },
  { id: "east", dwell_ticks: 1, travel_ticks: 2, path: [[0, ...nodes[5]], [1, ...nodes[2]]] }
];
test("a blocked transfer misses a real bus; alighting starts a separate walk that must finish before arrival", () => {
  const f = run(source([close(0, "direct0"), close(0, "other0"), close(4, "direct0", false), close(0, "direct5"), close(0, "other5"), close(15, "direct5", false)],
    { ride: { line: "loop", board: "west", alight: "east", access_ticks: 2, exit_ticks: 2, access: { via }, exit: { via: exit } } },
    { services: { loop: { mode: "bus", stops } }, bodies: { bus: { at: nodes[2], size: [1, 1, 1], service: { line: "loop", start: "west" } } } }), 21);
  assert.equal(rider(f[2])?.stage, "access");
  assert.equal(rider(f[2])?.navigation, "blocked");
  const aboard = f.flatMap(x => x.events).find(e => e.kind === "service.boarded" && e.actor === "a")!;
  assert.deepEqual((aboard.payload as { at: BodyPose }).at.slice(0, 3), nodes[2].slice(0, 3));
  const alighted = f.flatMap(x => x.events).find(e => e.kind === "service.alighted" && e.actor === "a")!;
  assert.deepEqual((alighted.payload as { at: BodyPose }).at.slice(0, 3), nodes[5].slice(0, 3));
  assert.equal(rider(f[12])?.stage, "egress");
  assert.equal(rider(f[12])?.navigation, "blocked");
  assert.equal(arrived(f), 16);
});
const drive = {
  mode: "car", clearance: {
    a: {
      body: "car",
      path: [[0, ...nodes[2]], [.25, ...nodes[2]], [.75, ...nodes[5]], [1, ...nodes[5]]], access: { via }, exit: { via: exit }
    }
  }
};
test("a family must reach its parked car before driving, then can be stranded on foot after the car docks", () => {
  const extra = { bodies: { car: { place: "home", size: [1, 1, 1], at: nodes[2] } } };
  assert.equal(arrived(run(source([], drive, extra))), 4);
  const f = run(source([close(0, "direct0"), close(0, "other0"), close(4, "direct0", false),
  close(0, "direct5"), close(0, "other5"), close(11, "direct5", false)], drive, extra));
  for (const t of [1, 2, 3]) {
    assert.deepEqual(f[t].sample.bodies![0].at, nodes[2]);
    assert.equal(rider(f[t])?.footStage, "access");
    assert.equal(rider(f[t])?.navigation, "blocked");
  }
  assert.equal(rider(f[5])?.at, undefined);
  for (const t of [7, 8, 9, 10]) {
    assert.deepEqual(f[t].sample.bodies![0].at, nodes[5]);
    assert.equal(f[t].sample.bodies![0].place, "work");
    assert.equal(rider(f[t])?.footStage, "egress");
    assert.equal(rider(f[t])?.navigation, "blocked");
  }
  assert.equal(arrived(f), 11);
  const event = f[11].events.find(e => e.actor === "a" && e.kind === "presence.arrived")!;
  assert.deepEqual((event.payload as { at: BodyPose }).at.slice(0, 3), nodes[7].slice(0, 3));
});

test("brief parking legs hand off to driving within one tick, in both directions, with distinct time windows", () => {
  const short = { ...drive, direction: "bidirectional", travel_ticks: 1 };
  const world = source([], short, { bodies: { car: { place: "home", size: [1, 1, 1], at: nodes[2] } } });
  Object.assign(world.rules, {
    back: {
      fire: "once", when: { event: "presence.arrived", actor: "a", target: "work" },
      do: [{ action: "move", route: "trip", agent: "a", with: ["b"], to: "home" }]
    }
  });
  const frames = run(world, 4);
  for (const tick of [1, 2]) {
    const event = frames[tick].events.find(e => e.kind === "presence.arrived" && e.actor === "a")!;
    const { footSegments, at } = event.payload as { footSegments: import("./types.js").FootSegment[]; at: BodyPose };
    assert.deepEqual(footSegments.map(s => [s.stage, s.from, s.to, s.startProgress, s.endProgress]), [
      ["access", 0, .25, 0, 1], ["egress", .75, 1, 0, 1]]);
    for (const segment of footSegments) {
      assert.deepEqual(segment.trailTimes, [0, .5, 1]);
      assert.ok(segment.trail!.every(p => p[3] === (tick === 1 ? 0 : Math.round(Math.PI * 1e10) / 1e10)));
    }
    assert.deepEqual(at.slice(0, 3), (tick === 1 ? nodes[7] : nodes[0]).slice(0, 3));
  }
});

test("an incoherent walking declaration cannot jump from a different node into a private body", () => {
  const extra = { bodies: { car: { place: "home", size: [1, 1, 1], at: nodes[2] } } };
  const invalid = structuredClone(drive);
  invalid.clearance.a.access.via = [[0, 3], [1, 4]];
  assert.throws(() => createBrowserWorld(JSON.stringify(source([], invalid, extra)), { ticks: 4, runId: "bad" }), /must meet its parked body/);
  const unreachable = run(source([], { walk: { blocked: true } }), 3);
  assert.ok(unreachable.every(f => f.sample.occupancy.home.length === 2 && !f.sample.transit.length));
});

test("a parked body is released for another driver while its former party walks the final leg", () => {
  const extra = { bodies: { car: { place: "home", size: [1, 1, 1], at: nodes[2] } } };
  const f = source([close(0, "direct5"), close(0, "other5"), close(5, "front0"), close(9, "direct5", false)], drive, extra);
  Object.assign(f.presence, { c: "work" });
  Object.assign(f.routes, {
    borrow: {
      from: "work", to: "home", direction: "one_way", travel_ticks: 1,
      clearance: { c: { body: "car", path: [[0, ...nodes[5]], [1, ...nodes[2]]] } }
    }
  });
  Object.assign(f.rules, {
    collect: {
      fire: "once", when: { event: "navigation.closed", target: "front0" },
      do: [{ action: "move", agent: "c", route: "borrow", to: "home" }]
    }
  });
  const frames = run(f, 12);
  assert.equal(rider(frames[6])?.footStage, "egress");
  assert.equal(rider(frames[6])?.navigation, "blocked");
  assert.deepEqual(frames[6].sample.bodies![0].at, nodes[2]);
  assert.deepEqual(frames[6].sample.occupancy.home, ["c"]);
  assert.equal(arrived(frames), 9);
});

test("a fractional driving interval docks in the exact authored bay and records that exact pose in its trail", () => {
  const fractional = structuredClone(drive);
  fractional.clearance.a.path[2][0] = .7;
  const extra = { bodies: { car: { place: "home", size: [1, 1, 1], at: nodes[2] } } };
  const frames = run(source([close(0, "direct5"), close(0, "other5")], fractional, extra), 6);
  const parked = frames.find(f => f.sample.bodies![0].place === "work")!.sample.bodies![0];
  assert.deepEqual(parked.at, nodes[5]);
  assert.deepEqual(parked.trail!.at(-1), nodes[5]);
});


test("a fractional final foot budget registers an exact arrival", () => {
  const world = new NavigationWorld({ nodes, links, foot_spacing: .65 });
  const journey = new FootJourney(world, {via}, false, .25, "walker", "rest");
  const interval = journey.advance(12 - 1e-12);
  assert.equal(interval.progressAt(1), 1);
  assert.equal(journey.done, true);
  assert.deepEqual(journey.pose.at?.slice(0,3), nodes[2].slice(0,3));
});

test("a passenger docking mid-tick can wait aboard for a faster pedestrian already crossing the exit", () => {
  const world = new NavigationWorld({
    nodes: [[0, 0, 0, 0], [15, 0, 0, 0], [5, 0, 0, 0], [18, 0, 0, 0]],
    links: [[0, 1], [2, 3]],
    foot_spacing: 0.65
  });
  const walker = new FootJourney(world, { via: [[0, 0], [1, 1]] }, false, 1, "walker");
  world.feet!.begin(1);
  const crossing = walker.advance(48).pose;
  const passenger = new FootJourney(world, { via: [[0, 2], [1, 3]] }, false, 12, "passenger", "rest");
  const interval = passenger.advance(44, 4);
  assert.ok(passenger.progress > 0);
  const course = (pose: typeof crossing): ClearanceCourse => pose.trail!.map((at, i) => [pose.trailTimes![i], ...at]);
  const fast = course(crossing), slow = course(interval.pose);
  for (let t = slow[0][0]; t <= 1; t += 1 / 192) {
    const a = poseOnCourse(fast, (4 + 44 * t) / 48), b = poseOnCourse(slow, t);
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 0.65 - 1e-8);
  }
});
