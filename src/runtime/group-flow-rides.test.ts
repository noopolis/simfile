import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { travelsAsGroups } from "./group-flow-trips.js";
import { createSimfileTraceSession } from "./trace-session.js";

/**
 * A home on a ridden path with a timed gate halfway, a rack at the far end and work a short walk
 * past it, plus a longer footpath between home and work.
 */
const town = (opts: { count?: number; flows?: boolean; groups?: boolean } = {}): string => `simfile_version: "0.2"
name: riders
clock: { seed: riders-1, tick: 1s, sim_per_tick: 2s }
movement: { walk_speed: 1.4 }
movement_profiles:
  walk: { speed: 1.4, classes: [w] }
  ride: { speed: 5, size: [1.8, 0.6, 1.7], classes: [c], rest_classes: [rack, home], switch_to: [walk], flow_groups: ${opts.groups ?? true} }
places:
  home: { at: 0, classes: [home] }
  rack: { at: 3, classes: [rack] }
  work: { at: 4 }
navigation:
  foot_spacing: 0.65
  flow_groups: ${opts.flows ?? true}
  nodes: [[0, 0, 0, 0], [0, 0, 2, 0], [40, 0, 2, 0], [80, 0, 2, 0], [90, 0, 0, 0], [80, 0, 0, 0], [40, 0, -6, 0]]
  links:
    - [0, 1, { classes: [c] }]
    - [1, 0, { classes: [c] }]
    - [1, 2, { classes: [c] }]
    - [2, 1, { classes: [c] }]
    - [2, 3, { classes: [c] }]
    - [3, 2, { classes: [c] }]
    - [3, 5, { classes: [w] }]
    - [5, 3, { classes: [w] }]
    - [5, 4, { classes: [w] }]
    - [4, 5, { classes: [w] }]
    - [0, 6, { classes: [w] }]
    - [6, 0, { classes: [w] }]
    - [6, 5, { classes: [w] }]
    - [5, 6, { classes: [w] }]
  openings:
    - { node: 2, cycle_ticks: 20, open_ticks: 8, offset_ticks: 0, classes: [c] }
policies:
  cycling: { kind: goal_seeker, margin: 0s, modes: { ride: 1, walk: 0.5 } }
access:
  rider: { senses: [sense:agenda, sense:here], affordances: [affordance:go], profile: ride }
cohorts:
  riders:
    count: ${opts.count ?? 20}
    policy: cycling
    access: rider
    anchors: { house: [home], job: [work] }
    goals: [{ at: job, by: "00:05", late: 10m }, { at: house, not_before: "00:20", late: 10m }]
`;

const open = (tick: number): boolean => ((tick % 20) + 20) % 20 < 8;

const run = (source: string, ticks: number) => {
  const { simfile } = parseSimfileSource(source);
  const session = createSimfileTraceSession(simfile, { runId: "riders", seed: "riders-seed", ticks });
  const trips: Record<string, number> = {};
  const linkLoads: Record<string, Record<string, number>> = {};
  const closedEntries: string[] = [];
  let mostParked = 0, mostAtWork = 0, endHome = 0, endParked = 0;
  for (let tick = 0; tick < ticks; tick += 1) {
    const { sample } = session.step();
    for (const [mode, count] of Object.entries(sample.flows?.trips ?? {})) trips[mode] = (trips[mode] ?? 0) + count;
    for (const [key, link] of Object.entries(sample.flows?.byLink ?? {})) {
      for (const [profile, load] of Object.entries(link.byProfile)) (linkLoads[key] ??= {})[profile] = (linkLoads[key]![profile] ?? 0) + load;
      if (link.from === 2 && (link.entered?.ride ?? 0) > 0 && !open(sample.tick)) closedEntries.push(`${key}@${sample.tick}`);
    }
    const parked = sample.crowd?.parked?.rack?.ride ?? 0;
    mostParked = Math.max(mostParked, parked);
    mostAtWork = Math.max(mostAtWork, sample.crowd?.at.work ?? 0);
    endHome = sample.crowd?.at.home ?? 0;
    endParked = parked;
  }
  return { simfile, trips, linkLoads, closedEntries, mostParked, mostAtWork, endHome, endParked };
};

describe("flow groups on a riding profile", () => {
  it("travel as groups only when the profile rides in flow groups", () => {
    const grouped = parseSimfileSource(town()).simfile;
    assert.equal(travelsAsGroups(grouped, "riders"), true);
    assert.equal(travelsAsGroups(parseSimfileSource(town({ groups: false })).simfile, "riders"), false);
    assert.throws(() => parseSimfileSource(town({ flows: false })), /flow_groups needs navigation.flow_groups/);
  });

  it("ride the profile's links, park at the rack, walk on, and ride home again", () => {
    const { trips, linkLoads, mostParked, mostAtWork, endHome, endParked } = run(town(), 900);
    assert.equal(trips.ride, 40, "out and back, twenty riders each way");
    assert.equal(trips.walk ?? 0, 0);
    assert.ok((linkLoads["1>2"]?.ride ?? 0) > 0 && (linkLoads["3>2"]?.ride ?? 0) > 0, "they ride both ways");
    assert.ok((linkLoads["5>4"]?.walk ?? 0) > 0 && (linkLoads["4>5"]?.walk ?? 0) > 0, "and walk between rack and work");
    assert.equal(linkLoads["0>6"], undefined, "nobody takes the long footpath");
    for (const [key, loads] of Object.entries(linkLoads)) {
      if (loads.ride) assert.ok(["0>1", "1>2", "2>3", "3>2", "2>1", "1>0"].includes(key), `ride load only on ridden links, got ${key}`);
    }
    assert.equal(mostParked, 20, "every vehicle stands at the rack while its rider works");
    assert.equal(mostAtWork, 20);
    assert.equal(endHome, 20);
    assert.equal(endParked, 0, "the vehicles came home with their riders");
  });

  it("never enter the gated node while its opening is shut, and wait there instead", () => {
    const { closedEntries, linkLoads } = run(town({ count: 60 }), 900);
    assert.deepEqual(closedEntries, []);
    assert.ok((linkLoads["2>3"]?.ride ?? 0) > 0);
    const ungated = run(town({ count: 60 }).replace("offset_ticks: 0, classes: [c]", "offset_ticks: 0, classes: [w]"), 900);
    assert.ok(ungated.closedEntries.length > 0, "a gate for other classes does not hold riders");
  });

  it("fetch their vehicles from the rest place nearest a home off the network, and leave them there again", () => {
    const source = town()
      .replace("home: { at: 0, classes: [home] }", "home: { at: 7 }\n  stand: { at: 0, classes: [home] }")
      .replace("    access: rider\n", "    access: rider\n    start: house\n")
      .replace("[40, 0, -6, 0]]", "[40, 0, -6, 0], [-6, 0, 0, 0]]")
      .replace("    - [0, 6, { classes: [w] }]", "    - [7, 0, { classes: [w] }]\n    - [0, 7, { classes: [w] }]\n    - [0, 6, { classes: [w] }]");
    const { simfile } = parseSimfileSource(source);
    const session = createSimfileTraceSession(simfile, { runId: "riders", seed: "riders-seed", ticks: 900 });
    let rides = 0, mostAtStand = 0, endAtStand = 0, endHome = 0;
    for (let tick = 0; tick < 900; tick += 1) {
      const { sample } = session.step();
      rides += sample.flows?.trips?.ride ?? 0;
      endAtStand = sample.crowd?.parked?.stand?.ride ?? 0;
      mostAtStand = Math.max(mostAtStand, endAtStand);
      endHome = sample.crowd?.at.home ?? 0;
    }
    assert.equal(rides, 40);
    assert.equal(mostAtStand, 20, "they parked at the stand after riding home");
    assert.equal(endAtStand, 20);
    assert.equal(endHome, 20);
  });

  it("count every rider at each tick, also on the tick one leg ends and the next sets off", () => {
    const { simfile } = parseSimfileSource(town());
    const session = createSimfileTraceSession(simfile, { runId: "riders", seed: "riders-seed", ticks: 900 });
    const lost: string[] = [];
    for (let tick = 0; tick < 900; tick += 1) {
      const { sample } = session.step();
      const crowd = sample.crowd!, counted = Object.values(crowd.at).reduce((sum, n) => sum + n, 0) + crowd.travelling;
      if (counted !== 20) lost.push(`${sample.tick}: ${counted}`);
    }
    assert.deepEqual(lost, []);
  });

  it("walk when their vehicles cannot make the trip", () => {
    const source = town().replace("rest_classes: [rack, home]", "rest_classes: [home]");
    const { trips, mostParked } = run(source, 300);
    assert.equal(trips.ride ?? 0, 0, "no rest place near work: they leave the vehicle at home");
    assert.equal(trips.walk, 20);
    assert.equal(mostParked, 0);
  });
});

it("a bike journey with a final walk respects the walking budget before leaving home", () => {
  const limits = { version: 1, walkers: Array(24).fill(0), visits: [] };
  const quiet = town().replace("navigation:\n", "navigation:\n  flow_demand: " + JSON.stringify(limits) + "\n");
  const result = run(quiet, 240);
  assert.equal(result.endHome, 20);
  assert.equal(result.mostParked, 0);
  assert.equal(result.mostAtWork, 0);
  assert.ok(run(town(), 240).mostAtWork > 0);
});
