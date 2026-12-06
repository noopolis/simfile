import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "./parse.js";

const GRANTS = "grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }";
const world = ({ policy = "{ kind: goal_seeker }", actor = `{ policy: p, ${GRANTS}, goals: [{ at: work, by: "09:00" }] }`, extra = "" } = {}) => `simfile_version: "0.1"
name: checks
clock: { seed: s, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, work: { at: desk }, shed: {} }
presence: { ana: home }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], desk: [600, 0] }
  ways: [door - desk]
services:
  ring:
    mode: tram
    stops:
      - { id: a, at: door, dwell_ticks: 1, travel_ticks: 2 }
      - { id: b, at: desk, dwell_ticks: 1, travel_ticks: 2 }
bodies: { t: { at: door, size: [10, 2, 2], service: { line: ring, start: a } } }
${extra}
policies:
  p: ${policy}
actors:
  ana: ${actor}
`;

describe("goal validation", () => {
  it("accepts a goal_seeker preferring the world's modes", () => {
    assert.deepEqual(parseSimfileSource(world({ policy: "{ kind: goal_seeker, modes: { tram: 2, walk: 0 } }" })).warnings, []);
  });

  it("refuses unknown modes, preferences that forbid every mode, and an upside-down uniform margin", () => {
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal_seeker, modes: { trams: 2 } }" })),
      /policy p prefers unknown mode trams; this world's modes are tram, walk/u);
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal_seeker, modes: { tram: 0, walk: 0 } }" })),
      /policy p gives every mode a preference of 0/u);
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal_seeker, margin: { uniform: [10m, 1m] } }" })),
      /a uniform margin runs from its smaller duration to its larger/u);
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal-seeker }" })), /goal_seeker/u);
  });

  it("reserves the route id walk for the derived walk", () => {
    assert.throws(() => parseSimfileSource(world({ extra: "routes: { walk: { from: home, to: work, travel_ticks: 3 } }" })),
      /route id walk is reserved for the walk derived from the map/u);
  });

  it("warns of an agent that cannot act on its goals, and of a goal with no way there", () => {
    const agent = parseSimfileSource(world({ actor: `{ policy: agent, goals: [{ at: work, by: "09:00" }] }` })).warnings;
    assert.deepEqual(agent, ['actor "ana" is an agent with goals but is not granted affordance:go, so it can never act on them']);
    const shed = parseSimfileSource(world({ actor: `{ policy: p, ${GRANTS}, goals: [{ at: shed, by: "09:00" }] }` })).warnings;
    assert.deepEqual(shed, ['actor "ana" goal 0 has no way from home to shed']);
  });
});

describe("route planner validation", () => {
  const planner = "instruments: { planner: { kind: route_planner, latency: 5m, refresh: 5m } }";
  const granted = (senses: string) => `{ policy: p, grants: { senses: [${senses}], affordances: [affordance:go] }, goals: [{ at: work, by: "09:00" }] }`;

  it("accepts a goal_seeker asking a declared planner it is granted", () => {
    const source = world({ policy: "{ kind: goal_seeker, estimate: planner, planner: planner }", actor: granted("sense:agenda, sense:here, sense:instrument/planner"), extra: planner });
    assert.deepEqual(parseSimfileSource(source).warnings, []);
  });

  it("refuses an ungranted, unknown or unnamed planner, and planner keys out of place", () => {
    const asks = "{ kind: goal_seeker, estimate: planner, planner: planner }";
    assert.throws(() => parseSimfileSource(world({ policy: asks, actor: granted("sense:agenda, sense:here"), extra: planner })),
      /policy p reads sense:instrument\/planner, which actor ana is not granted/u);
    assert.throws(() => parseSimfileSource(world({ policy: asks, actor: granted("sense:agenda, sense:here, sense:instrument/planner") })),
      /policy p asks unknown planner planner/u);
    assert.throws(() => parseSimfileSource(world({ actor: granted("sense:agenda, sense:here, sense:instrument/radar"), extra: planner })),
      /actor ana is granted sense:instrument\/radar, but no instrument radar is declared/u);
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal_seeker, estimate: planner }", extra: planner })), /names the instrument it asks/u);
    assert.throws(() => parseSimfileSource(world({ policy: "{ kind: goal_seeker, planner: planner }", extra: planner })), /only read with estimate: planner/u);
    assert.throws(() => parseSimfileSource(world({ extra: "instruments: { planner: { kind: route_planner, refresh: 0s } }" })), /refreshes after more than 0s/u);
    assert.throws(() => parseSimfileSource(world({ extra: "instruments: { planner: { kind: route-planner, refresh: 5m } }" })), /route_planner/u);
    assert.throws(() => parseSimfileSource(world({ extra: "instruments: { planner: { kind: route_planner, refresh: 5m, crowds: true } }" })), /crowds/u);
  });
});
