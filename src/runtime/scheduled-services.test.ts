import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserWorld } from "../browser/index.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { overlaps, sweptEnvelope } from "./clearance-geometry.js";
import type { BodyPose, BodySpec, ClearanceCourse } from "../schema/movement.js";

const bodySize: BodySpec["size"] = [2, 1, 1];
function fixture() {
  const stops = ["north", "east", "south", "west"].map((id, i) => {
    const path: ClearanceCourse = Array.from({ length: 5 }, (_, j) => {
      const angle = (i + j / 4) * Math.PI / 2;
      return [j / 4, 9 * Math.cos(angle), 0, 9 * Math.sin(angle), angle + Math.PI / 2];
    });
    return { id, path, dwell_ticks: 1, travel_ticks: 2 };
  });
  const ride = { line: "ring", board: "east", alight: "west", access_ticks: 2, exit_ticks: 2 };
  return {
    simfile_version: "0.1", name: "local-service", clock: { tick: "1m", seed: "service" },
    places: { home: {}, work: {} }, presence: { rider: "home", friend: "home" },
    services: { ring: { mode: "bus", stops } },
    bodies: { coach: { service: { line: "ring", start: stops[0].id }, size: bodySize, at: stops[0].path[0].slice(1) } },
    routes: { commute: { from: "home", to: "work", direction: "bidirectional", travel_ticks: 1, ride } },
    rules: { commute: { fire: "once", when: { event: "clock.sync" },
      do: [{ action: "move", route: "commute", agent: "rider", with: ["friend"], to: "work" }] } }
  };
}
function run(source = fixture(), ticks = 26) {
  const options = { runId: "service-pilot", seed: "service", ticks };
  const world = createBrowserWorld(JSON.stringify(source), options);
  const steps = Array.from({ length: ticks }, () => world.step());
  const simfile = parseSimfileSource(JSON.stringify(source), { path: "Simfile" }).simfile;
  const native = runSimfileTrace(simfile, options);
  assert.deepEqual(native.samples, steps.map(step => step.sample));
  assert.deepEqual(native.events, steps.flatMap(step => step.events));
  return steps;
}

test("a party walks to a stop, waits, rides an actual body and walks inside after alighting", () => {
  const steps = run();
  const leg = (t: number) => steps[t].sample.transit.find(a => a.agent === "rider");
  assert.equal(leg(0)?.stage, "access");
  assert.equal(leg(1)?.stageProgress, .5);
  assert.equal(leg(2)?.stage, "waiting");
  assert.equal(leg(2)?.body, undefined);
  assert.equal(leg(3)?.stage, "riding");
  assert.equal(leg(3)?.body, "coach");
  assert.equal(leg(6)?.stageProgress, .5);
  assert.deepEqual(steps[6].sample.bodies![0].passengers, ["friend", "rider"]);
  assert.equal(leg(9)?.stage, "egress");
  assert.equal(leg(9)?.body, undefined);
  assert.equal(leg(10)?.stageProgress, .5);
  assert.deepEqual(steps[11].sample.occupancy.work, ["friend", "rider"]);
  const observed = steps.flatMap(s => s.events).filter(e => e.kind.startsWith("service."));
  assert.deepEqual(observed.map(e => [e.kind, e.target, e.scope]), [
    ["service.boarded", "coach", "east"], ["service.boarded", "coach", "east"],
    ["service.alighted", "coach", "west"], ["service.alighted", "coach", "west"],
  ]);
  for (const step of steps) {
    const body = step.sample.bodies![0];
    assert.equal(body.id, "coach");
    assert.equal(body.service, "ring");
    assert.equal(body.place, undefined);
    assert.deepEqual(body.passengers, step.sample.transit.filter(a => a.body === body.id).map(a => a.agent));
  }
  for (const tick of [0, 12, 24]) {
    const bus = steps[tick].sample.bodies![0];
    assert.equal(bus.stop, "north");
    assert.equal(bus.lap, tick / 12);
    assert.deepEqual(bus.passengers, []);
  }
  assert.notDeepEqual(steps[13].sample.bodies![0].at, steps[14].sample.bodies![0].at);
});

test("a parked obstacle physically holds the empty service and people continue waiting at the curb", () => {
  const source = fixture(), point = source.services.ring.stops[0].path[2].slice(1) as BodyPose;
  Object.assign(source.bodies, { crate: { place: "work", at: point, size: bodySize } });
  const steps = run(source, 20);
  const bus = steps.at(-1)!.sample.bodies![0];
  assert.equal(bus.waiting, true);
  assert.deepEqual(bus.passengers, []);
  assert.equal(bus.lap, 0);
  for (const { sample, events } of steps) {
    assert.ok(!events.some(event => event.kind === "service.boarded"));
    assert.ok(!sample.occupancy.work.includes("rider"));
    const mover = sample.bodies![0];
    for (const pose of mover.trail ?? [mover.at])
      assert.equal(overlaps(sweptEnvelope(bodySize, [pose]), sweptEnvelope(bodySize, [point])), false);
  }
  assert.equal(steps.at(-1)!.sample.transit[0].stage, "waiting");
});

test("an onboard rider follows each physical substep while the bus queues", () => {
  const source = fixture();
  Object.assign(source.routes.commute.ride, { board: "north", access_ticks: 0 });
  const point = source.services.ring.stops[0].path[2].slice(1) as BodyPose;
  Object.assign(source.bodies, { crate: { place: "work", at: point, size: bodySize } });
  const steps = run(source, 6);
  const departure = steps[0].events.find(event => event.kind === "rule.fired");
  assert.ok(steps[0].events.find(event => event.kind === "service.boarded")?.cause_event_ids?.includes(departure!.event_id));
  const moving = steps.find(s => s.sample.bodies![0].trail?.length)!;
  const { trail } = moving.sample.bodies![0], { motion } = moving.sample.transit[0];
  assert.equal(motion!.length, trail!.length);
  for (let i = 1; i < trail!.length; i++)
    assert.equal(motion![i] === motion![i-1], trail![i].every((v, axis) => v === trail![i-1][axis]));
  assert.ok(steps.at(-1)!.sample.transit.every(rider => rider.body === "coach" && rider.stage === "riding"));
  assert.ok(steps.at(-1)!.sample.transit[0].motion!.every(p => p === steps.at(-1)!.sample.transit[0].progress));
});

test("a return ride swaps stops, waits for the line and takes the forward arc across its origin", () => {
  const source = fixture();
  Object.assign(source.rules, { homeward: { fire: "once", when: { event: "presence.arrived", actor: "rider", target: "work" },
    do: [{ action: "move", route: "commute", agent: "rider", to: "home" }] } });
  const steps = run(source, 34);
  const rider = (t: number) => steps[t].sample.transit.find(a => a.agent === "rider");
  assert.equal(rider(13)?.stage, "waiting");
  assert.equal(rider(21)?.board, "west");
  assert.equal(rider(21)?.alight, "east");
  assert.equal(rider(24)?.stageProgress, .5);
  assert.deepEqual(steps[29].sample.occupancy.home, ["rider"]);
});

test("invalid circular geometry and unreachable boarding contracts are refused", () => {
  const cases = [
    (f: ReturnType<typeof fixture>) => { f.routes.commute.ride.board = "ghost"; },
    (f: ReturnType<typeof fixture>) => { f.bodies.coach.service.start = "ghost"; },
    (f: ReturnType<typeof fixture>) => { f.services.ring.stops[0].path[4][1] += 3; },
    (f: ReturnType<typeof fixture>) => { Reflect.deleteProperty(f.bodies, "coach"); },
    (f: ReturnType<typeof fixture>) => { f.services.ring.stops[1].id = "north"; },
    (f: ReturnType<typeof fixture>) => { Object.assign(f.services.ring, { terminal: "missing" }); },
  ];
  for (const change of cases) {
    const f = fixture(); change(f);
    assert.throws(() => createBrowserWorld(JSON.stringify(f), { runId: "invalid", ticks: 1 }), /stop|circulating/);
  }
});

test("a circulating body lays over at its terminal and counts full terminal-to-terminal circuits", () => {
  const source = fixture(), station = source.services.ring.stops[1];
  Object.assign(source.services.ring, { terminal: station.id });
  station.dwell_ticks = 3;
  const bodies = run(source, 37).map(step => step.sample.bodies![0]);
  const arrivals = bodies.map((body, tick) => body.stop === station.id && bodies[tick - 1]?.stop !== station.id ? tick : -1)
    .filter(tick => tick >= 0);
  assert.equal(arrivals.length, 3);
  for (const [lap, tick] of arrivals.entries()) {
    for (const body of bodies.slice(tick, tick + 3)) {
      assert.equal(body.id, "coach");
      assert.equal(body.lap, lap);
      assert.equal(body.layoverUntil, tick + 3);
      assert.deepEqual(body.at, bodies[tick].at);
    }
    assert.equal(bodies[tick + 3].stop, undefined);
    assert.equal(bodies[tick + 3].layoverUntil, undefined);
    assert.notDeepEqual(bodies[tick + 4].at, bodies[tick].at);
  }
  assert.ok(bodies.filter(b => b.stop && b.stop !== station.id).every(b => b.layoverUntil === undefined));
  const terminalStart = fixture();
  Object.assign(terminalStart.services.ring, { terminal: "north" });
  terminalStart.services.ring.stops[0].dwell_ticks = 3;
  const home = run(terminalStart, 19);
  assert.equal(home[0].sample.bodies![0].layoverUntil, 3);
  assert.equal(home.find(s => s.sample.bodies![0].lap === 1)?.sample.bodies![0].stop, "north");
});

test("group boarding reserves seats so interleaved stop queues never exceed vehicle capacity in full or coarse", () => {
  const world = parseSimfileSource(`
simfile_version: "0.2"
name: group-capacity-queue
clock: { seed: gcq-1, tick: 1s, sim_per_tick: 5s }
places:
  orig_fast: { at: p0 }
  orig_mid: { at: p1 }
  orig_slow: { at: p3 }
  dest: { at: p2 }
map:
  points: { p0: [0, 0], p1: [0, 40], p3: [0, 60], p2: [120, 0], s0: [0, 20], s1: [120, 20] }
  ways: ["p0 - s0 - p1 - p3", "s0 - s1 - p2"]
services:
  shuttle:
    mode: bus
    capacity: 2
    stops:
      - { id: depot, at: s1, dwell_ticks: 1, travel_ticks: 5 }
      - { id: main, at: s0, dwell_ticks: 1, travel_ticks: 5 }
bodies:
  bus_1: { at: s1, size: [10, 2.4, 2.4], service: { line: shuttle, start: depot } }
routes:
  hop_fast:
    from: orig_fast
    to: dest
    direction: one_way
    travel_ticks: 8
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 1, exit_ticks: 1 }
  hop_mid:
    from: orig_mid
    to: dest
    direction: one_way
    travel_ticks: 9
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 2, exit_ticks: 1 }
  hop_slow:
    from: orig_slow
    to: dest
    direction: one_way
    travel_ticks: 10
    ride: { line: shuttle, board: main, alight: depot, access_ticks: 3, exit_ticks: 1 }
presence: { m1: orig_fast, outsider: orig_mid, m2: orig_slow }
groups:
  pair: { members: [m1, m2], leader: m1, cohesion: 50, split: never, rejoin: at_destination }
variables:
  step: { scope: global, initial: 0, range: 0..100 }
generators:
  inc: { kind: deterministic, variable: step, delta: 1 }
rules:
  go_all:
    fire: once
    when: { variable: step, above: 0.5 }
    do:
      - { action: move, agent: m1, route: hop_fast, to: dest }
      - { action: move, agent: outsider, route: hop_mid, to: dest }
      - { action: move, agent: m2, route: hop_slow, to: dest }
`).simfile;

  for (const mode of ["full", "coarse"] as const) {
    const trace = runSimfileTrace(world, {
      runId: `gcq-${mode}`,
      seed: "gcq-1",
      ticks: 30,
      ...(mode === "coarse" && { fidelitySchedule: [{ from_tick: 0, to_tick: 30, level: "coarse" as const }] })
    });
    for (const sample of trace.samples) {
      const bus = sample.bodies!.find((b) => b.id === "bus_1")!;
      assert.ok(
        (bus.passengers?.length ?? 0) <= 2,
        `${mode} tick ${sample.tick}: bus_1 exceeded capacity 2 with [${(bus.passengers ?? []).join(", ")}]`
      );
    }
    const boardings = trace.events
      .filter((e) => e.kind === "service.boarded")
      .map((e) => ({ actor: e.actor, tick: (e.payload as { tick: number }).tick }));
    assert.equal(boardings.length, 3, `${mode}: all 3 riders eventually board`);
    const firstTick = boardings[0]!.tick;
    const firstBusRiders = boardings.filter((b) => b.tick === firstTick).map((b) => b.actor).sort();
    assert.deepEqual(firstBusRiders, ["m1", "m2"], `${mode}: linked pair rides together on first bus without outsider stealing a reserved seat`);
    const laterRiders = boardings.filter((b) => b.tick > firstTick).map((b) => b.actor);
    assert.deepEqual(laterRiders, ["outsider"], `${mode}: outsider waits and boards the next bus`);
  }

  // Interleaved groups with split: on_capacity at a capacity-3 stop must also respect capacity.
  const splitWorld = parseSimfileSource(`
simfile_version: "0.2"
name: interleaved-groups-cap3
clock: { seed: igc-1, tick: 1s, sim_per_tick: 5s }
places:
  orig_1: { at: p0 }
  orig_2: { at: p1 }
  orig_3: { at: p3 }
  orig_4: { at: p4 }
  dest: { at: p2 }
map:
  points: { p0: [0, 0], p1: [0, 40], p3: [0, 60], p4: [0, 80], p2: [120, 0], s0: [0, 20], s1: [120, 20] }
  ways: ["p0 - s0 - p1 - p3 - p4", "s0 - s1 - p2"]
services:
  shuttle:
    mode: bus
    capacity: 3
    stops:
      - { id: depot, at: s1, dwell_ticks: 1, travel_ticks: 6 }
      - { id: main, at: s0, dwell_ticks: 1, travel_ticks: 6 }
bodies:
  bus_1: { at: s1, size: [10, 2.4, 2.4], service: { line: shuttle, start: depot } }
routes:
  hop_1: { from: orig_1, to: dest, direction: one_way, travel_ticks: 8, ride: { line: shuttle, board: main, alight: depot, access_ticks: 1, exit_ticks: 1 } }
  hop_2: { from: orig_2, to: dest, direction: one_way, travel_ticks: 9, ride: { line: shuttle, board: main, alight: depot, access_ticks: 2, exit_ticks: 1 } }
  hop_3: { from: orig_3, to: dest, direction: one_way, travel_ticks: 10, ride: { line: shuttle, board: main, alight: depot, access_ticks: 3, exit_ticks: 1 } }
  hop_4: { from: orig_4, to: dest, direction: one_way, travel_ticks: 11, ride: { line: shuttle, board: main, alight: depot, access_ticks: 4, exit_ticks: 1 } }
presence: { g1a: orig_1, g2a: orig_2, g1b: orig_3, g2b: orig_4 }
groups:
  g1: { members: [g1a, g1b], leader: g1a, cohesion: 50, split: never, rejoin: at_destination }
  g2: { members: [g2a, g2b], leader: g2a, cohesion: 50, split: on_capacity, rejoin: at_destination }
variables:
  step: { scope: global, initial: 0, range: 0..100 }
generators:
  inc: { kind: deterministic, variable: step, delta: 1 }
rules:
  go_all:
    fire: once
    when: { variable: step, above: 0.5 }
    do:
      - { action: move, agent: g1a, route: hop_1, to: dest }
      - { action: move, agent: g2a, route: hop_2, to: dest }
      - { action: move, agent: g1b, route: hop_3, to: dest }
      - { action: move, agent: g2b, route: hop_4, to: dest }
`).simfile;

  for (const mode of ["full", "coarse"] as const) {
    const trace = runSimfileTrace(splitWorld, {
      runId: `igc-${mode}`,
      seed: "igc-1",
      ticks: 35,
      ...(mode === "coarse" && { fidelitySchedule: [{ from_tick: 0, to_tick: 35, level: "coarse" as const }] })
    });
    for (const sample of trace.samples) {
      const bus = sample.bodies!.find((b) => b.id === "bus_1")!;
      assert.ok((bus.passengers?.length ?? 0) <= 3, `${mode} tick ${sample.tick}: exceeded capacity 3`);
    }
    const boardings = trace.events
      .filter((e) => e.kind === "service.boarded")
      .map((e) => ({ actor: e.actor, tick: (e.payload as { tick: number }).tick }));
    assert.equal(boardings.length, 4);
    const firstTick = boardings[0]!.tick;
    assert.deepEqual(
      boardings.filter((b) => b.tick === firstTick).map((b) => b.actor).sort(),
      ["g1a", "g1b", "g2a"],
      `${mode}: g1 stays whole and g2 splits cleanly onto the single remaining seat`
    );
  }
});
