import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";

const SHARED_GROUP_WORLD = `simfile_version: "0.2"
name: linked-group-walk
clock: { seed: grp-1, tick: 1s, sim_per_tick: 1s }
places:
  home: { at: a }
  pier: { at: c }
map:
  points:
    a: [0, 0]
    b: [10, 0]
    c: [20, 0]
  ways:
    - "a - b - c"
movement: { walk_speed: 2 }
access:
  traveler: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ada: home, ben: home, cy: home }
actors:
  ada: { policy: goer, access: traveler, walk_speed: 2.5, goals: [{ at: pier, by: "00:00" }] }
  ben: { policy: goer, access: traveler, walk_speed: 1.0, goals: [{ at: pier, by: "00:00" }] }
  cy: { policy: goer, access: traveler, walk_speed: 2.0, goals: [{ at: pier, by: "00:00" }] }
groups:
  family:
    members: [ada, ben, cy]
    leader: ada
    cohesion: 3
    split: never
    rejoin: at_destination
`;

const SERVICE_CAPACITY_WORLD = (split: "never" | "on_capacity") => `simfile_version: "0.2"
name: party-capacity-${split}
clock: { seed: cap-1, tick: 1s, sim_per_tick: 1s }
places:
  dock: { at: p0 }
  island: { at: p1 }
map:
  points:
    p0: [0, 0]
    p1: [20, 0]
  ways:
    - "p0 - p1"
services:
  ferry:
    mode: ferry
    capacity: 2
    stops:
      - { id: dock_s, at: p0, dwell_ticks: 1, travel_ticks: 2 }
      - { id: island_s, at: p1, dwell_ticks: 1, travel_ticks: 2 }
bodies:
  boat_1: { at: p0, size: [4, 2, 2], service: { line: ferry, start: dock_s } }
  boat_2: { at: p1, size: [4, 2, 2], service: { line: ferry, start: island_s } }
routes:
  crossing:
    from: dock
    to: island
    direction: one_way
    travel_ticks: 3
    ride: { line: ferry, board: dock_s, alight: island_s, access_ticks: 0, exit_ticks: 0 }
access:
  rider: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ada: dock, ben: dock, cy: dock }
actors:
  ada: { policy: goer, access: rider, goals: [{ at: island, by: "00:00" }] }
  ben: { policy: goer, access: rider, goals: [{ at: island, by: "00:00" }] }
  cy: { policy: goer, access: rider, goals: [{ at: island, by: "00:00" }] }
groups:
  trio:
    members: [ada, ben, cy]
    leader: ada
    split: ${split}
    rejoin: at_destination
`;

describe("linked groups runtime", () => {
  it("departs a linked group together on the same tick at the slowest member pace", () => {
    const { simfile } = parseSimfileSource(SHARED_GROUP_WORLD);
    const trace = runSimfileTrace(simfile, { runId: "grp-walk", seed: "grp-1", ticks: 30 });
    const left = trace.events.filter((e) => e.kind === "presence.left");
    assert.equal(left.length, 3, "all three group members depart");
    assert.deepEqual(left.map((e) => e.actor), ["ada", "ben", "cy"]);
    assert.equal(new Set(left.map((e) => (e.payload as { tick: number }).tick)).size, 1, "all depart on the exact same tick");
    for (const e of left) assert.equal((e.payload as { group?: string }).group, "family");

    const arrived = trace.events.filter((e) => e.kind === "presence.arrived" && e.target === "pier");
    assert.equal(arrived.length, 3, "all three arrive at pier");
    // Slowest member ben walks 20m at 1.0 m/s = 20 ticks (depart tick 1 -> arrive tick 21).
    for (const e of arrived) {
      assert.equal((e.payload as { tick: number }).tick, 21, "party walks at slowest member's pace");
      assert.equal((e.payload as { group?: string }).group, "family");
    }
  });

  it("enforces cohesion distance under split: never and splits/rejoins under split: on_wait", () => {
    const cohesionWorld = (split: "never" | "on_wait") => `simfile_version: "0.2"
name: cohesion-${split}
clock: { seed: coh-1, tick: 1s, sim_per_tick: 1s }
places:
  west: { at: w }
  east: { at: e }
map:
  points:
    w: [0, 0]
    w2: [0, 2]
    m: [10, 0]
    e: [30, 0]
    e2: [30, 2]
  ways:
    - { chain: "w - m - e", section: main }
    - { chain: "w2 - m", section: side }
    - { chain: "m - e2", section: main2 }
movement: { walk_speed: 2 }
navigation:
  foot_spacing: 0.65
  foot_starts: { ada: w, ben: w2 }
  foot_places: { ben: { east: e2 } }
  openings:
    - { section: side, cycle_ticks: 10, open_ticks: 2, offset_ticks: 5 }
access:
  traveler: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { ada: west, ben: west }
actors:
  ada: { policy: goer, access: traveler, goals: [{ at: east, by: "00:00" }] }
  ben: { policy: goer, access: traveler, goals: [{ at: east, by: "00:00" }] }
groups:
  pair:
    members: [ada, ben]
    leader: ada
    cohesion: 3
    split: ${split}
    rejoin: at_destination
`;
    // Under split: never, ada waits within cohesion while ben is held by the opening on side.
    const neverTrace = runSimfileTrace(parseSimfileSource(cohesionWorld("never")).simfile, { runId: "coh-never", seed: "coh-1", ticks: 40 });
    assert.equal(neverTrace.events.filter((e) => e.kind === "group.split").length, 0, "no split under split: never");
    const adaNever = neverTrace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ada" && e.target === "east");
    const benNever = neverTrace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ben" && e.target === "east");
    assert.ok(adaNever && benNever, "both arrive under split: never");

    // Under split: on_wait, once ben lags beyond cohesion (3m), ben splits off and rejoins at east.
    const waitTrace = runSimfileTrace(parseSimfileSource(cohesionWorld("on_wait")).simfile, { runId: "coh-wait", seed: "coh-1", ticks: 40 });
    const splits = waitTrace.events.filter((e) => e.kind === "group.split");
    const rejoins = waitTrace.events.filter((e) => e.kind === "group.rejoined");
    assert.equal(splits.length, 1, "lagging member splits under split: on_wait");
    assert.equal(rejoins.length, 1, "split member rejoins upon arriving at destination");
    assert.deepEqual((splits[0]!.payload as { members: string[] }).members, ["ben"]);
    const adaWait = waitTrace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ada" && e.target === "east");
    assert.ok((adaWait!.payload as { tick: number }).tick < (adaNever!.payload as { tick: number }).tick,
      "leader arrives faster when allowed to split instead of pausing for cohesion");
  });

  it("counts the full party against service capacity, holding under never and splitting under on_capacity", () => {
    // Party of 3 vs capacity 2 under split: never -> nobody boards a 2-seat boat, all wait (full: true).
    const neverTrace = runSimfileTrace(parseSimfileSource(SERVICE_CAPACITY_WORLD("never")).simfile, { runId: "cap-n", seed: "cap-1", ticks: 12 });
    assert.equal(neverTrace.events.filter((e) => e.kind === "service.boarded").length, 0, "party of 3 never splits onto a 2-seat vehicle");
    assert.ok(neverTrace.samples.some((s) => s.transit.filter((t) => t.full).length === 3), "all 3 members sense full");

    // Under split: on_capacity -> 2 board the first arriving boat, 3rd splits and boards the next boat, then rejoins at island!
    const splitTrace = runSimfileTrace(parseSimfileSource(SERVICE_CAPACITY_WORLD("on_capacity")).simfile, { runId: "cap-s", seed: "cap-1", ticks: 28 });
    const boarded = splitTrace.events.filter((e) => e.kind === "service.boarded");
    assert.equal(boarded.length, 3, "all 3 members eventually board across two boats");
    const boatCounts = ["boat_1", "boat_2"].map((id) => boarded.filter((e) => e.target === id).length).sort((a, b) => b - a);
    assert.deepEqual(boatCounts, [2, 1], "first boat carries 2 members at capacity and second carries 1 overflow member");
    assert.equal(splitTrace.events.filter((e) => e.kind === "group.split").length, 1, "overflow member emits group.split");
    assert.equal(splitTrace.events.filter((e) => e.kind === "group.rejoined").length, 1, "overflow member rejoins at island");
  });

  it("partitions cohorts with group_size into deterministic linked parties and supports agentic split/rejoin", () => {
    const cohortAndAgentWorld = `simfile_version: "0.2"
name: cohort-and-agent-groups
clock: { seed: cg-1, tick: 1s, sim_per_tick: 1s }
places:
  home: { at: a }
  hub: { at: b }
  pier: { at: c }
map:
  points:
    a: [0, 0]
    b: [10, 0]
    c: [20, 0]
  ways:
    - "a - b - c"
movement: { walk_speed: 2 }
access:
  base: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  goer: { kind: goal_seeker, margin: 0s }
presence: { lead_agent: home, mate_agent: home }
actors:
  lead_agent: { policy: agent, access: base }
  mate_agent: { policy: agent, access: base }
groups:
  agents:
    members: [lead_agent, mate_agent]
    leader: lead_agent
    split: never
    rejoin: manual
cohorts:
  parties:
    count: 6
    policy: goer
    access: base
    group_size: 3
    anchors: { start: [home], dest: [pier] }
    goals: [{ at: dest, by: "00:00" }]
`;
    const { simfile } = parseSimfileSource(cohortAndAgentWorld);
    const session = createSimfileTraceSession(simfile, { runId: "cg", seed: "cg-1", ticks: 25 });
    // Tick 0: mate_agent splits off to hub; lead_agent goes to pier solo; later mate_agent rejoins at pier.
    session.ingestWorldActs([
      { at_tick: 1, act_id: "a1", action: "affordance:go", actor: "mate_agent", principal_id: "p:m", input: { to: "hub", group: "split" } },
      { at_tick: 2, act_id: "a2", action: "affordance:go", actor: "lead_agent", principal_id: "p:l", input: { to: "pier" } },
      { at_tick: 7, act_id: "a3", action: "affordance:go", actor: "mate_agent", principal_id: "p:m", input: { to: "pier", group: "rejoin" } }
    ]);
    const events = [];
    for (let t = 0; t < 25; t += 1) events.push(...session.step().events);
    events.push(...session.finish());

    const agentSplit = events.find((e) => e.kind === "group.split" && e.actor === "mate_agent");
    const agentRejoin = events.find((e) => e.kind === "group.rejoined" && e.actor === "mate_agent");
    assert.ok(agentSplit, "agentic go with group: split emits group.split");
    assert.ok(agentRejoin, "agentic go with group: rejoin emits group.rejoined on arrival at leader's place");

    // Cohort parties#0 (0,1,2) and parties#1 (3,4,5) departed as two 3-member groups.
    const cohortLeft = events.filter((e) => e.kind === "presence.left" && e.actor.startsWith("parties."));
    assert.equal(cohortLeft.length, 6);
    assert.equal(cohortLeft.filter((e) => (e.payload as { group?: string }).group === "parties#0").length, 3);
    assert.equal(cohortLeft.filter((e) => (e.payload as { group?: string }).group === "parties#1").length, 3);

    // Deterministic replay check.
    const r1 = runSimfileTrace(simfile, { runId: "det-g", seed: "cg-1", ticks: 20 });
    const r2 = runSimfileTrace(simfile, { runId: "det-g", seed: "cg-1", ticks: 20 });
    assert.deepEqual(r1.events.map(stableStringify), r2.events.map(stableStringify));
    assert.deepEqual(r1.samples.map(stableStringify), r2.samples.map(stableStringify));
  });

  it("splits lagging companions still in access under split: on_wait and holds under split: on_capacity", () => {
    const worldWith = (split: "on_wait" | "on_capacity") => `
simfile_version: "0.2"
name: access-lag-${split}
clock: { seed: "al-1", tick: 1s, sim_per_tick: 1s }
places:
  west: { at: 0 }
  east: { at: 3 }
presence:
  fast: west
  slow: west
groups:
  pair: { members: [fast, slow], leader: fast, split: ${split}, rejoin: at_destination }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [5, 0, 5, 0]
    - [10, 0, 0, 0]
    - [20, 0, 0, 0]
  links:
    - [0, 2]
    - [0, 1]
    - [1, 2]
    - [2, 3]
    - [3, 2]
  openings:
    - node: 1
      cycle_ticks: 12
      open_ticks: 4
      offset_ticks: 5
services:
  loop:
    mode: shuttle
    capacity: 4
    stops:
      - { id: s1, dwell_ticks: 8, travel_ticks: 2, path: [[0, 10, 0, 0, 0], [1, 20, 0, 0, 0]] }
      - { id: s2, dwell_ticks: 2, travel_ticks: 2, path: [[0, 20, 0, 0, 0], [1, 10, 0, 0, 0]] }
bodies:
  bus_1: { service: { line: loop, start: s1 }, at: [10, 0, 0, 0], size: [4, 2, 2] }
routes:
  ride_east:
    from: west
    to: east
    direction: one_way
    travel_ticks: 6
    ride:
      line: loop
      board: s1
      alight: s2
      access_ticks: 2
      exit_ticks: 1
      access:
        via: [[0, 0], [1, 2]]
        by_agent:
          fast: { via: [[0, 0], [1, 2]] }
          slow: { via: [[0, 0], [0.4, 1], [1, 2]] }
rules:
  depart:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: fast, to: east, route: ride_east }
`;
    const waitTrace = runSimfileTrace(parseSimfileSource(worldWith("on_wait")).simfile, { runId: "al-w", seed: "al-1", ticks: 25 });
    const waitSplit = waitTrace.events.find((e) => e.kind === "group.split" && e.actor === "slow");
    assert.ok(waitSplit, "under split: on_wait, boarding ready member splits off lagging companion still in access");
    assert.equal((waitSplit.payload as { reason: string }).reason, "wait");
    const fastBoard = waitTrace.events.find((e) => e.kind === "service.boarded" && e.actor === "fast");
    const slowBoard = waitTrace.events.find((e) => e.kind === "service.boarded" && e.actor === "slow");
    assert.ok(fastBoard && slowBoard);
    assert.ok((fastBoard.payload as { tick: number }).tick < (slowBoard.payload as { tick: number }).tick,
      "ready member boards ahead of split lagging member under on_wait");

    const capTrace = runSimfileTrace(parseSimfileSource(worldWith("on_capacity")).simfile, { runId: "al-c", seed: "al-1", ticks: 25 });
    assert.equal(capTrace.events.filter((e) => e.kind === "group.split").length, 0,
      "under split: on_capacity, ready member waits for companion in access with no silent split");
    const capFast = capTrace.events.find((e) => e.kind === "service.boarded" && e.actor === "fast");
    const capSlow = capTrace.events.find((e) => e.kind === "service.boarded" && e.actor === "slow");
    assert.ok(capFast && capSlow);
    assert.equal((capFast.payload as { tick: number }).tick, (capSlow.payload as { tick: number }).tick,
      "both board together once lagging companion reaches stop under on_capacity");
  });

  it("splits out a linked companion lacking a route to destination instead of blocking the whole party", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: mixed-group-route
clock: { seed: "mgr-1", tick: 1s, sim_per_tick: 1s }
movement_profiles:
  tug: { speed: 5, size: [4, 2, 2], classes: [service_lane, hub], rest_classes: [bay, hub] }
  foot: { speed: 1.5, size: [0.65, 0.65, 1.7], classes: [hub], rest_classes: [hub] }
places:
  apron: { at: 0, classes: [hub] }
  depot: { at: 1, classes: [bay] }
presence:
  ada: apron
  ben: apron
actors:
  ada: { profile: tug }
  ben: { profile: foot }
groups:
  crew: { members: [ada, ben], leader: ada, split: never, rejoin: at_destination }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [20, 0, 0, 0]
  links:
    - [0, 1, { classes: [service_lane] }]
    - [1, 0, { classes: [service_lane] }]
rules:
  go:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: ada, to: depot }
`);
    const trace = runSimfileTrace(simfile, { runId: "mgr", seed: "mgr-1", ticks: 10 });
    const split = trace.events.find((e) => e.kind === "group.split" && e.actor === "ben");
    assert.ok(split, "companion without route is split out with group.split");
    assert.equal((split.payload as { reason: string }).reason, "no_route");
    assert.ok(trace.events.some((e) => e.kind === "presence.arrived" && e.actor === "ada" && e.target === "depot"),
      "leader still departs and reaches depot");
    assert.equal(trace.events.some((e) => e.kind === "presence.left" && e.actor === "ben"), false,
      "split companion remains at origin");
  });
});
