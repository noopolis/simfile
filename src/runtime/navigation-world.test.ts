import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld, type BrowserWorldStep } from "../browser/index.js";
import type { BodyPose, ClearanceCourse, NavigationChange, NavigationGates, NavigationSpec } from "../schema/movement.js";
import { parseSimfileSource } from "../schema/parse.js";
import { overlaps, sweptEnvelope } from "./clearance-geometry.js";
import { runSimfileTrace } from "./trace-run.js";

const nodes: BodyPose[] = [[0, 0, 0, 0], [4, 0, 0, 0], [8, 0, 0, 0], [4, 0, 4, 0], [8, 0, 4, 0]];
const links: NavigationSpec["links"] = [
  [0, 1, "entry"], [1, 2, "main"], [1, 3, "north"], [3, 4, "north"], [4, 2, "north"],
  [2, 1, "main"], [1, 0, "entry"], [2, 4, "north"], [4, 3, "north"], [3, 1, "north"]
];
const path: ClearanceCourse = [[0, ...nodes[0]], [.5, ...nodes[1]], [1, ...nodes[2]]];
const via: NavigationGates = [[0, 0], [.5, 1], [1, 2]];
const reverse: ClearanceCourse = [[0, ...nodes[2]], [.5, ...nodes[1]], [1, ...nodes[0]]];
const back: NavigationGates = [[0, 2], [.5, 1], [1, 0]];
const close = (tick: number, section = "main", closed = true): NavigationChange => ({ tick, section, closed });
function fixture(changes: NavigationChange[] = [], service = false) {
  const route = { from: "home", to: "work", direction: "one_way", travel_ticks: 4 };
  const move = { action: "move", route: "road", agent: "lead", with: ["companion"], to: "work" };
  return {
    simfile_version: "0.1", name: "roads", clock: { seed: "city", tick: "1m" }, places: { home: {}, work: {} },
    navigation: { nodes, links, changes }, presence: { lead: "home", companion: "home" },
    rules: { leave: { fire: "once", when: { event: "clock.sync" }, do: [move] } },
    ...(service ? {
      routes: { road: { ...route, ride: { line: "ring", board: "west", alight: "east", access_ticks: 0, exit_ticks: 1 } } },
      bodies: { coach: { at: nodes[0], size: [1, .5, 1], service: { line: "ring", start: "west" } } },
      services: {
        ring: {
          mode: "bus", stops: [
            { id: "west", dwell_ticks: 1, travel_ticks: 4, path, via },
            { id: "east", dwell_ticks: 1, travel_ticks: 4, path: reverse, via: back }]
        }
      }
    } : {
      routes: { road: { ...route, clearance: { lead: { body: "car", path, via } } } },
      bodies: { car: { at: nodes[0], size: [1, .5, 1], place: "home" } }
    })
  };
}

function pilot(source: ReturnType<typeof fixture>, ticks = 14, live = false): BrowserWorldStep[] {
  const options = { runId: "navigation-pilot", seed: "city", ticks };
  const authored = JSON.stringify(source);
  const native = runSimfileTrace(parseSimfileSource(authored).simfile, options);
  const browser = createBrowserWorld(live ? JSON.stringify({ ...source, navigation: { nodes, links } }) : authored, options);
  const frames: BrowserWorldStep[] = [];
  while (!browser.done) {
    if (live) {
      const tick = browser.tick;
      const next = source.navigation.changes.filter(c => c.tick === tick);
      const projected = browser.scheduleNavigation(next);
      assert.equal(browser.tick, tick);
      assert.deepEqual(browser.scheduleNavigation([]), projected);
    }
    frames.push(browser.step());
  }
  assert.deepEqual(native.samples, frames.map(f => f.sample));
  assert.deepEqual(native.events, [...frames.flatMap(f => f.events), ...browser.finish()]);
  return frames;
}
const bodyAt = (frames: BrowserWorldStep[], tick: number) => frames[tick].sample.bodies![0];
const arrived = (frames: BrowserWorldStep[]) => frames.find(f => f.sample.occupancy.work.includes("lead"))?.sample.tick;
function continuity(frames: BrowserWorldStep[]): void {
  let previous = nodes[0];
  for (const { sample } of frames) {
    const body = sample.bodies![0];
    const trace = body.trail || [body.at];
    assert.deepEqual(trace[0], previous);
    for (const at of trace) {
      assert.ok(Math.hypot(at[0] - previous[0], at[1] - previous[1], at[2] - previous[2]) <= 2 / 48 + 1e-9);
      previous = at;
    }
    assert.deepEqual(body.at, previous);
  }
}

test("an in-flight party detours along connected open links and arrives together in the same car", () => {
  const open = pilot(fixture()), frames = pilot(fixture([close(2)]), 11, true);
  assert.equal(arrived(open), 4);
  assert.equal(arrived(frames), 8);
  assert.deepEqual(bodyAt(frames, 3).at, [4, 0, 2, 0]);
  assert.deepEqual(bodyAt(frames, 6).at, [8, 0, 4, 0]);
  assert.equal(bodyAt(frames, 2).navigation, "detour");
  assert.deepEqual(bodyAt(frames, 8).at, nodes[2]);
  assert.equal(bodyAt(frames, 8).place, "work");
  assert.deepEqual(frames[8].sample.occupancy.work, ["companion", "lead"]);
  for (const { sample } of frames) for (const trip of sample.transit) {
    assert.equal(trip.body, "car"); assert.equal(trip.driver, "lead");
    if (trip.motion) assert.ok(trip.motion.every((p, i, a) => !i || p >= a[i - 1]));
  }
  const edge = frames[2].events.find(e => e.kind === "navigation.closed")!;
  assert.deepEqual(edge.cause_event_ids, [frames[2].events[0].event_id]);
  assert.equal(edge.scope, "main"); assert.deepEqual(edge.payload, close(2));
  continuity(frames);
});

test("closing both exits holds at a real junction and reopening resumes the original movement", () => {
  const frames = pilot(fixture([close(2), close(2, "north"), close(6, "main", false)]), 12, true);
  for (const tick of [3, 4, 5]) {
    assert.deepEqual(bodyAt(frames, tick).at, nodes[1]);
    assert.equal(bodyAt(frames, tick).waiting, true);
    assert.equal(bodyAt(frames, tick).navigation, "blocked");
    assert.ok(frames[tick].sample.transit.every(a => a.progress === .5));
  }
  assert.equal(arrived(frames), 7);
  assert.equal(frames[6].events.filter(e => e.kind === "navigation.opened").length, 1);
  assert.deepEqual(frames[6].sample.closedSections, ["north"]);
  continuity(frames);
});

test("a bus keeps its boarding stop, passengers, empty return trip and intended next stop", () => {
  const frames = pilot(fixture([close(0), close(0, "north"), close(4, "north", false)], true), 24, true);
  for (const tick of [1, 2, 3]) {
    const bus = bodyAt(frames, tick);
    assert.equal(bus.id, "coach"); assert.equal(bus.stop, "west"); assert.equal(bus.nextStop, "east");
    assert.equal(bus.waiting, true); assert.equal(bus.navigation, "blocked");
    assert.deepEqual(bus.passengers, ["companion", "lead"]);
  }
  assert.equal(bodyAt(frames, 4).navigation, "detour");
  assert.deepEqual(bodyAt(frames, 8).at, nodes[3]);
  assert.equal(bodyAt(frames, 12).stop, "east");
  assert.equal(arrived(frames), 13);
  assert.deepEqual(bodyAt(frames, 13).passengers, []);
  assert.equal(bodyAt(frames, 21).lap, 1);
  const service = frames.flatMap(f => f.events).filter(e => e.kind.startsWith("service."));
  assert.deepEqual(service.map(e => [e.kind, e.target, e.scope]), [
    ["service.boarded", "coach", "west"], ["service.boarded", "coach", "west"],
    ["service.alighted", "coach", "east"], ["service.alighted", "coach", "east"]
  ]);
  continuity(frames);
});

test("a body already inside a closed section clears it; obstructions on a detour still occupy space", () => {
  const clear = pilot(fixture([close(2, "entry")]));
  assert.equal(arrived(clear), 4); assert.ok(clear.every(f => !f.sample.bodies![0].navigation));
  const source = fixture([close(1)]);
  const barrier = nodes[3], size: [number, number, number] = [1, .5, 1];
  Object.assign(source.bodies, { crate: { at: barrier, size, place: "work" } });
  const held = pilot(source);
  assert.equal(arrived(held), undefined); assert.equal(bodyAt(held, 13).waiting, true);
  for (const { sample } of held) for (const at of sample.bodies![0].trail ?? [sample.bodies![0].at])
    assert.equal(overlaps(sweptEnvelope(size, [at]), sweptEnvelope(size, [barrier])), false);
});

test("a paused schedule is atomic, replaces authored changes and refuses changes to past ticks", () => {
  const b = createBrowserWorld(JSON.stringify(fixture([close(0), close(2, "north")])), { runId: "test", ticks: 4 });
  assert.deepEqual(b.scheduleNavigation([]), ["main"]);
  assert.deepEqual(b.scheduleNavigation([close(0, "main", false), close(3)]), []);
  assert.throws(() => b.scheduleNavigation([close(0), close(1, "missing")]), /unknown navigation section/);
  assert.deepEqual(b.step().sample.closedSections, []);
  assert.throws(() => b.scheduleNavigation([close(0)]), /unstepped/);
  assert.throws(() => b.scheduleNavigation([close(4)]), /unstepped/);
  assert.deepEqual(b.scheduleNavigation([close(1), close(1, "main", false)]), []);
  assert.deepEqual(b.step().sample.closedSections, []);
  assert.deepEqual(b.scheduleNavigation([]), ["north"]);
  b.step(); b.step();
  assert.throws(() => b.scheduleNavigation([close(4)]), /closed run/);
});

test("a second closure on a detour keeps the physical pose and party when the isolated route reopens", () => {
  const frames = pilot(fixture([close(2), close(3, "north"), close(7, "north", false)]), 15, true);
  assert.equal(bodyAt(frames, 3).navigation, "blocked");
  assert.deepEqual(bodyAt(frames, 3).at, nodes[1]);
  for (const tick of [4, 5, 6]) {
    assert.ok(frames[tick].sample.transit.every(a => a.progress === .5));
    assert.deepEqual(bodyAt(frames, tick).at, nodes[1]);
  }
  assert.equal(arrived(frames), 12);
  continuity(frames);
});

test("a bound return uses the directed reverse gates and arrives in the original parking pose", () => {
  const source = fixture();
  const route = source.routes.road;
  assert.ok("clearance" in route);
  Object.assign(route, { direction: "bidirectional" });
  const homeward = { action: "move", route: "road", agent: "lead", with: ["companion"], to: "home" };
  Object.assign(source.rules, { back: { fire: "once", when: { event: "presence.arrived", actor: "lead", target: "work" }, do: [homeward] } });
  source.navigation.changes.push(close(5));
  const frames = pilot(source, 15, true);
  const moves = frames.flatMap(f => f.events).filter(e => e.actor === "lead" && e.kind === "presence.arrived");
  assert.deepEqual(moves.map(e => e.target), ["home", "work", "home"]);
  assert.equal(bodyAt(frames, 6).navigation, "detour");
  assert.deepEqual(bodyAt(frames, 12).at, nodes[0]);
  assert.equal(bodyAt(frames, 12).place, "home");
  continuity(frames);
});

test("a stop remains available to a rider who reaches it after its road has closed", () => {
  const source = fixture([close(0), close(0, "north"), close(4, "main", false)], true);
  const road = source.routes.road;
  assert.ok("ride" in road && road.ride);
  Object.assign(road.ride, { access_ticks: 2 });
  const frames = pilot(source, 12, true);
  assert.deepEqual(bodyAt(frames, 1).passengers, []);
  assert.deepEqual(bodyAt(frames, 2).passengers, ["companion", "lead"]);
  assert.equal(bodyAt(frames, 2).stop, "west");
  assert.equal(arrived(frames), 9);
});

test("invalid section ids, disconnected gates, duplicate links and pose jumps fail at parse time", () => {
  const make = (edit: (source: ReturnType<typeof fixture>, binding: { via: NavigationGates }) => void) => {
    const source = structuredClone(fixture());
    assert.ok("clearance" in source.routes.road && source.routes.road.clearance);
    edit(source, source.routes.road.clearance.lead);
    return () => createBrowserWorld(JSON.stringify(source), { runId: "invalid", ticks: 2 });
  };
  assert.throws(make(source => source.navigation.changes.push(close(1, "missing"))), /unknown navigation section/);
  assert.throws(make(source => source.navigation.links.push([1, 2])), /duplicate directed/);
  assert.throws(make((source, binding) => { binding.via.pop(); binding.via[1] = [1, 2]; }), /missing directed/);
  assert.throws(make((source, binding) => { binding.via[1][0] = .1; }), /gate does not meet/);
  assert.throws(make((source, binding) => { binding.via[1][1] = 99; }), /gate does not meet/);
});

test("rerouting preserves the original physical approach, final parking segment, and progress boundaries", () => {
  const source = fixture([close(0)]);
  const route = source.routes.road;
  assert.ok("clearance" in route && route.clearance && source.bodies.car);
  const start: BodyPose = [-2, 0, 0, 0], end: BodyPose = [10, 0, 0, 0];
  source.bodies.car.at = start;
  route.clearance.lead.path = [[0, ...start], [.25, ...nodes[0]], [.5, ...nodes[1]], [.75, ...nodes[2]], [1, ...end]];
  route.clearance.lead.via = [[.25, 0], [.5, 1], [.75, 2]];
  const frames = pilot(source, 9, true);
  assert.deepEqual(bodyAt(frames, 1).at, nodes[0]);
  assert.equal(frames[1].sample.transit[0].progress, .25);
  assert.deepEqual(bodyAt(frames, 5).at, nodes[2]);
  assert.equal(frames[5].sample.transit[0].progress, .75);
  assert.deepEqual(bodyAt(frames, 6).at, end);
  assert.equal(arrived(frames), 6);
});

test("open navigation preserves every original movement, event, physical pose and arrival", () => {
  const bound = fixture(), options = { runId: "open-roads", ticks: 9, seed: "same" };
  const baseline = structuredClone(bound);
  assert.ok("clearance" in baseline.routes.road && baseline.routes.road.clearance);
  Reflect.deleteProperty(baseline, "navigation");
  Reflect.deleteProperty(baseline.routes.road.clearance.lead, "via");
  const open = runSimfileTrace(parseSimfileSource(JSON.stringify(bound)).simfile, options);
  const old = runSimfileTrace(parseSimfileSource(JSON.stringify(baseline)).simfile, options);
  assert.deepEqual(open.events, old.events);
  assert.deepEqual(open.samples.map(({ closedSections, ...sample }) => sample), old.samples);
});
