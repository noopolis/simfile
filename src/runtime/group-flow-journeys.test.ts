import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { visualPeople } from "./group-flows.js";
import { createSimfileTraceSession } from "./trace-session.js";

/** A home, a platform, a two-stop line and work, with no walk from the platform to work: the line is the only way. */
const line = (opts: { capacity: number; count: number; flows: boolean; walkTo?: boolean }): string => `simfile_version: "0.2"
name: one-line
clock: { seed: line-1, tick: 1s, sim_per_tick: 10s }
places:
  home: { at: home }
  work: { at: work }
map:
  points:
    home: [0, 0]
    mid: [8, 0]
    stop: [16, 0]
    plat: [16, -4]
    end-plat: [40, -4]
    end-stop: [40, 0]
    work: [48, 0]
    ret-a: [40, -10]
    ret-b: [16, -10]
  ways:
    - home - mid - stop
    - end-stop - work
    - plat > end-plat > ret-a > ret-b > plat
${opts.walkTo ? "    - stop - end-stop\n" : ""}movement: { walk_speed: 1.4 }
navigation:
  foot_spacing: 0.65
  flow_groups: ${opts.flows}
services:
  shuttle:
    mode: rail
    capacity: ${opts.capacity}
    stops:
      - { id: a, at: plat, dwell_ticks: 3, travel_ticks: 4 }
      - { id: b, at: end-plat, dwell_ticks: 2, travel_ticks: 4 }
bodies:
  train: { at: plat, size: [12, 2.4, 2.4], service: { line: shuttle, start: a } }
routes:
  ride:
    from: home
    to: work
    direction: one_way
    travel_ticks: 10
    ride: { line: shuttle, board: a, alight: b, access_ticks: 2, exit_ticks: 2, access: { from: home, to: stop }, exit: { from: end-stop, to: work } }
policies:
  rider: { kind: goal_seeker, margin: 0s, modes: { rail: 4 } }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  crowd:
    count: ${opts.count}
    policy: rider
    access: commuter
    anchors: { house: [home], job: [work] }
    goals: [{ at: job, by: "00:03", late: 10m }]
`;

const ride = (source: string, ticks: number, watch?: (loads: Readonly<Record<string, number>>) => void) => {
  const session = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "line", seed: "line-seed", ticks });
  const rode = new Map<string, number>();
  let most = 0, atWork = 0;
  for (let tick = 0; tick < ticks; tick += 1) {
    const { sample } = session.step();
    for (const body of sample.bodies ?? []) {
      most = Math.max(most, body.passengers?.length ?? 0);
      for (const rider of body.passengers ?? []) if (!rode.has(rider)) rode.set(rider, tick);
    }
    atWork = sample.crowd?.at.work ?? 0;
    watch?.(sample.flows?.byLink ? Object.fromEntries(Object.entries(sample.flows.byLink).map(([key, link]) => [key, link.load])) : {});
  }
  return { rode, most, atWork };
};

describe("travelling groups ride services", () => {
  it("board as one group, split when the body is full, and every member rides and arrives", () => {
    const { rode, most, atWork } = ride(line({ capacity: 4, count: 10, flows: true }), 120);
    assert.equal(most, 4, "never more riders than seats");
    assert.deepEqual([...rode.keys()].sort(), Array.from({ length: 10 }, (_, i) => `crowd.${i}`).sort(), "each member rides under its own id");
    assert.ok(new Set(rode.values()).size >= 3, "ten riders need three trips of a four-seat body");
    assert.equal(atWork, 10);
  });

  it("ride as the same people as members travelling one by one would", () => {
    const flows = ride(line({ capacity: 40, count: 10, flows: true }), 60);
    const people = ride(line({ capacity: 40, count: 10, flows: false }), 60);
    assert.equal(flows.rode.size, 10);
    assert.equal(people.rode.size, 10);
    assert.equal(flows.atWork, 10);
  });

  it("take the faster walk over a slow ride, by the same time over preference rule", () => {
    const walked = ride(line({ capacity: 40, count: 6, flows: true, walkTo: true }).replace("modes: { rail: 4 }", "modes: { rail: 0.2 }"), 60);
    assert.equal(walked.rode.size, 0);
    assert.equal(walked.atWork, 6);
  });

  it("board when the stop is reached on the same tick the group decides", () => {
    const source = line({ capacity: 40, count: 6, flows: true }).replace(
      "access_ticks: 2, exit_ticks: 2, access: { from: home, to: stop }, exit: { from: end-stop, to: work }",
      "access_ticks: 0, exit_ticks: 2, exit: { from: end-stop, to: work }");
    const { rode } = ride(source, 40);
    assert.equal(rode.size, 6);
  });

  it("board the same riders whatever a camera draws", () => {
    const source = line({ capacity: 4, count: 10, flows: true });
    const plain = ride(source, 120);
    const drawn = ride(source, 120, (loads) => {
      const build = { nodes: [{ x: 0, z: 0 }, { x: 48, z: 0 }], links: [], packets: [] };
      visualPeople(build, loads, { minX: 0, maxX: 20, minZ: -5, maxZ: 5 }, 7, 500);
    });
    assert.deepEqual([...drawn.rode], [...plain.rode]);
  });
});

/** Forty people at work from 11:00 in a world with a given name, and the outings it declares. */
const office = (name: string, outings = ""): string => `simfile_version: "0.2"
name: ${name}
clock: { seed: office-1, tick: 1s, sim_per_tick: 15s }
variables:
  local_minute: { scope: global, initial: 660, range: 0..1440 }
places:
  home: { at: home }
  work: { at: work }
map:
  points:
    home: [0, 0]
    work: [120, 0]
  ways:
    - home - work
movement: { walk_speed: 1.4 }
navigation:
  foot_spacing: 0.65
  flow_groups: true
${outings}policies:
  walker: { kind: goal_seeker, margin: 0s, modes: { walk: 1 } }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  crowd:
    count: 40
    policy: walker
    access: commuter
    start: job
    anchors: { house: [home], job: [work] }
    goals: [{ at: job, by: "00:01" }, { at: house, not_before: "05:00", late: 10m }]
`;

/** The most and fewest people the crowd frames hold over a run, and whether anyone went out. */
const headcount = (source: string, ticks: number): { most: number; fewest: number; out: boolean } => {
  const session = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "office", seed: "office-seed", ticks });
  let most = 0, fewest = Infinity, out = false;
  for (let tick = 0; tick < ticks; tick += 1) {
    const crowd = session.step().sample.crowd;
    if (!crowd) continue;
    const total = Object.values(crowd.at).reduce((sum, n) => sum + n, 0) + crowd.travelling;
    most = Math.max(most, total);
    fewest = Math.min(fewest, total);
    if ((crowd.at.home ?? 0) > 0 && tick < 960) out = true;
  }
  return { most, fewest, out };
};

describe("travelling groups on an outing", () => {
  it("count each person once, out on the outing or home with their own group", () => {
    const outing = "  outings:\n    - { id: lunch, share: 0.5, at: \"12:10\", spread_minutes: 10, stay_minutes: 25 }\n";
    const { most, fewest, out } = headcount(office("office", outing), 960);
    assert.ok(out, "half the office goes home for lunch");
    assert.equal(most, 40);
    assert.equal(fewest, 40);
  });

  it("count a city named amsterdam's crowd once, with no rhythm of its own", () => {
    const { most, fewest } = headcount(office("amsterdam"), 960);
    assert.equal(most, 40);
    assert.equal(fewest, 40);
  });
});
