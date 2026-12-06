import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";

const SWITCH_WORLD = `
simfile_version: "0.2"
name: switch-and-capacity
clock: { seed: "sw-1", tick: 1m, sim_per_tick: 1m }
movement_profiles:
  walker:
    speed: 1.5
    size: [0.65, 0.65, 1.7]
    classes: [walkway, bay]
    rest_classes: [office, bay]
  cruiser:
    speed: 10
    size: [4.4, 2.0, 1.6]
    classes: [road, bay]
    rest_classes: [bay]
    switch_to: [walker]
places:
  home_bay: { at: 0, classes: [bay] }
  lot_north: { at: 1, classes: [bay, walkway], rest_capacity: { cruiser: 1 } }
  lot_south: { at: 2, classes: [bay, walkway], rest_capacity: { cruiser: 2 } }
  office: { at: 3, classes: [office, walkway] }
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [300, 0, 0, 0]
    - [300, 0, 120, 0]
    - [420, 0, 0, 0]
  links:
    - [0, 1, { classes: [road, bay] }]
    - [1, 0, { classes: [road, bay] }]
    - [0, 2, { classes: [road, bay] }]
    - [2, 0, { classes: [road, bay] }]
    - [1, 2, { classes: [road, bay] }]
    - [2, 1, { classes: [road, bay] }]
    - [1, 3, { classes: [walkway] }]
    - [3, 1, { classes: [walkway] }]
    - [2, 3, { classes: [walkway] }]
    - [3, 2, { classes: [walkway] }]
`;

describe("place rest_capacity and generic mid-trip profile switching", () => {
  it("holds movers outside a full place until a slot frees up and admits them deterministically", () => {
    const { simfile } = parseSimfileSource(`${SWITCH_WORLD}
variables:
  timer: { scope: global, initial: 0, range: "0..20" }
generators:
  tick_up: { kind: deterministic, variable: timer, delta: 1 }
presence:
  ada: home_bay
  ben: home_bay
actors:
  ada: { profile: cruiser }
  ben: { profile: cruiser }
rules:
  both_go:
    when: { event: clock.sync }
    fire: once
    do:
      - { action: move, agent: ada, to: lot_north }
      - { action: move, agent: ben, to: lot_north }
  ada_leaves:
    when: { variable: timer, above: 3 }
    fire: once
    do:
      - { action: move, agent: ada, to: home_bay }
`);
    const trace = runSimfileTrace(simfile, { runId: "cap-wait", seed: "sw-1", ticks: 10 });
    const adaArr = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ada" && e.target === "lot_north");
    const benArr = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "ben" && e.target === "lot_north");
    const adaLeft = trace.events.find((e) => e.kind === "presence.left" && e.actor === "ada" && e.target === "lot_north");
    assert.ok(adaArr && benArr && adaLeft, "both arrive and ada departs");
    assert.equal(trace.samples.some((s) => s.transit.some((tr) => tr.agent === "ben" && tr.navigation === "full")), true,
      "ben is held with navigation: full while lot_north is at capacity");
    assert.ok((benArr.payload as { tick: number }).tick >= (adaLeft.payload as { tick: number }).tick,
      "ben enters lot_north only once ada frees the slot");
  });

  it("seeks an alternate open resting place when full on replan and at departure", () => {
    const { simfile } = parseSimfileSource(`${SWITCH_WORLD}
presence:
  ada: home_bay
  ben: home_bay
  cy: home_bay
access:
  seeker: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
policies:
  replanning: { kind: goal_seeker, replan: true }
actors:
  ada:
    profile: cruiser
    access: seeker
    policy: replanning
    goals:
      - { at: office, not_before: "00:01", by: "00:10" }
  ben:
    profile: cruiser
    access: seeker
    policy: replanning
    goals:
      - { at: office, not_before: "00:01", by: "00:10" }
  cy:
    profile: cruiser
    access: seeker
    policy: replanning
    goals:
      - { at: office, not_before: "00:12", by: "00:22" }
`);
    const trace = runSimfileTrace(simfile, { runId: "cap-alt", seed: "sw-1", ticks: 30 });
    for (const actor of ["ada", "ben", "cy"]) {
      assert.ok(trace.events.some((e) => (e.kind === "goal.met" || e.kind === "goal.late") && e.actor === actor && e.target === "office"),
        `${actor} reaches office by parking at an open lot and switching to walker`);
    }
    const benRerouted = trace.events.find((e) => e.kind === "presence.rerouted" && e.actor === "ben" && e.target === "lot_south");
    assert.ok(benRerouted, "ben reroutes from full lot_north to open lot_south");
    const cyLeft = trace.events.find((e) => e.kind === "presence.left" && e.actor === "cy" && e.target === "home_bay");
    const cyArr = trace.events.find((e) => e.kind === "presence.arrived" && e.actor === "cy" && (e.target === "lot_south" || e.target === "lot_north"));
    assert.ok(cyLeft && cyArr && cyArr.target === "lot_south", "cy skips full lot_north at departure and goes straight to lot_south");
  });

  it("plans and executes park-and-walk then walk-and-board round trips via route_planner and agentic go", () => {
    const { simfile } = parseSimfileSource(`${SWITCH_WORLD}
presence:
  ada: home_bay
  agent_driver: home_bay
instruments:
  nav: { kind: route_planner, latency: 0s, refresh: 1m }
access:
  planned: { senses: [sense:agenda, sense:here, "sense:instrument/nav"], affordances: [affordance:go] }
policies:
  commuter: { kind: goal_seeker, estimate: planner, planner: nav }
actors:
  ada:
    profile: cruiser
    access: planned
    policy: commuter
    goals:
      - { at: office, not_before: "00:01", by: "00:10" }
      - { at: home_bay, not_before: "00:12", by: "00:25" }
  agent_driver:
    profile: cruiser
    access: planned
    policy: agent
`);
    const session = createSimfileTraceSession(simfile, { runId: "sw-round", seed: "sw-1", ticks: 35 });
    const events = [];
    for (let tick = 0; tick < 35; tick += 1) {
      if (tick === 1) {
        const plan = session.observe("agent_driver", "sense:instrument/nav", undefined, { to: "office" });
        assert.equal(plan.ok, true);
        const legs = (plan.observation as { answer?: { legs: { to: string; mode: string }[] } }).answer?.legs;
        assert.ok(legs && legs.length === 2, "route_planner returns 2-leg profile-switch journey");
        assert.equal(legs[0]!.mode, "cruiser");
        assert.equal(legs[1]!.mode, "walker");
        session.ingestWorldActs([{ at_tick: 1, act_id: "a1", action: "affordance:go", actor: "agent_driver", principal_id: "p:a", input: { to: "lot_south" } }]);
      }
      if (tick === 4) {
        session.ingestWorldActs([{ at_tick: 4, act_id: "a2", action: "affordance:go", actor: "agent_driver", principal_id: "p:a", input: { to: "office", mode: "walker" } }]);
      }
      if (tick === 10) {
        session.ingestWorldActs([{ at_tick: 10, act_id: "a3", action: "affordance:go", actor: "agent_driver", principal_id: "p:a", input: { to: "lot_south" } }]);
      }
      if (tick === 14) {
        session.ingestWorldActs([{ at_tick: 14, act_id: "a4", action: "affordance:go", actor: "agent_driver", principal_id: "p:a", input: { to: "home_bay", mode: "cruiser" } }]);
      }
      events.push(...session.step().events);
    }
    const adaSwitches = events.filter((e) => e.kind === "profile.switched" && e.actor === "ada");
    assert.equal(adaSwitches.length, 2, "ada switches cruiser->walker and reclaims walker->cruiser");
    assert.equal((adaSwitches[0]!.payload as { from: string; to: string; parked: boolean }).from, "cruiser");
    assert.equal((adaSwitches[0]!.payload as { to: string; parked: boolean }).to, "walker");
    assert.equal((adaSwitches[0]!.payload as { parked: boolean }).parked, true);
    assert.equal((adaSwitches[1]!.payload as { from: string; to: string; reclaimed: boolean }).from, "walker");
    assert.equal((adaSwitches[1]!.payload as { to: string; reclaimed: boolean }).to, "cruiser");
    assert.equal((adaSwitches[1]!.payload as { reclaimed: boolean }).reclaimed, true);
    assert.ok(events.some((e) => e.kind === "goal.met" && e.actor === "ada" && e.target === "office"), "ada meets office goal");
    assert.ok(events.some((e) => e.kind === "goal.met" && e.actor === "ada" && e.target === "home_bay"), "ada returns home_bay");

    const agentSwitches = events.filter((e) => e.kind === "profile.switched" && e.actor === "agent_driver");
    assert.equal(agentSwitches.length, 2, "agentic actor switches out and back via affordance:go");
    assert.ok(events.some((e) => e.kind === "presence.arrived" && e.actor === "agent_driver" && e.target === "office"));
    assert.ok(events.some((e) => e.kind === "presence.arrived" && e.actor === "agent_driver" && e.target === "home_bay" && (e.payload as { tick: number }).tick > 0));
  });
});
