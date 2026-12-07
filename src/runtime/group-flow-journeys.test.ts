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
