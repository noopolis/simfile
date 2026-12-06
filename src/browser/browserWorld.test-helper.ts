import v8 from "node:v8";
import vm from "node:vm";

import type { QueuedVariableSetAct, QueuedWorldAct } from "../runtime/types.js";

/**
 * A small authored world exercising every native trace mechanic at once:
 * phases, a seeded stochastic draw, a derived variable, timed walks over
 * routes, once and per-crossing rules, an actor-fed variable, and a marker.
 */
export const WALK_SOURCE = `
simfile_version: "0.1"
name: seeded-walk-world
clock:
  seed: seeded-walk
  tick: 1s
  sim_per_tick: 30m
  phases:
    early: "00:00"
    late: "03:00"
places:
  desk: { label: Desk }
  archive: {}
  roof: {}
routes:
  stairs: { from: desk, to: archive, travel_ticks: 2 }
  ladder: { from: archive, to: roof, travel_ticks: 1, direction: bidirectional }
presence:
  ada: desk
  bo: roof
variables:
  drift: { scope: global, initial: 0.5, range: 0..1 }
  elapsed: { scope: global, initial: 0, range: 0..100 }
  signal: { scope: global, initial: 0, range: 0..10, fed_by: ada }
  pressure: { scope: global, range: 0..11, derive: { eq: "signal + drift" } }
generators:
  advance: { kind: deterministic, variable: elapsed, delta: 1 }
  wander: { kind: stochastic, variable: drift, uniform: [-0.2, 0.2] }
rules:
  ada-leaves:
    fire: once
    when: { variable: elapsed, above: 1.5 }
    do:
      - { action: move, agent: ada, to: archive }
  ada-climbs:
    fire: once
    when: { variable: elapsed, above: 5.5 }
    do:
      - { action: move, agent: ada, to: roof }
  bo-descends:
    fire: once
    when: { phase: late }
    do:
      - { action: move, agent: bo, to: archive }
      - { action: "moltnet:message", to: "room:floor:hall", content: "Bo heads down; drift is {drift}." }
  pressure-high:
    when: { variable: pressure, above: 3 }
    do:
      - { action: "moltnet:message", to: "room:floor:hall", content: "Pressure alert at {pressure}." }
markers:
  alert:
    text: ["pressure alert"]
    mode: propagation
    scopes: ["room:floor:hall"]
`;

export const WALK_TICKS = 12;

export const walkAct = (overrides: Partial<QueuedVariableSetAct> = {}): QueuedVariableSetAct => ({
  at_tick: 0,
  act_id: "act-1",
  action: "variable:set",
  variable: "signal",
  value: 4,
  actor: "ada",
  principal_id: "agent:ada",
  ...overrides
});

/** Acts covering acceptance, refusal, a future-tick queue, and a retried id. */
export const WALK_ACTS: readonly QueuedWorldAct[] = [
  walkAct({ at_tick: 3, act_id: "raise", value: 4 }),
  walkAct({ at_tick: 3, act_id: "impostor", actor: "bo", principal_id: "agent:bo" }),
  walkAct({ at_tick: 6, act_id: "lower", value: 1 }),
  walkAct({ at_tick: 6, act_id: "too-big", value: 99 }),
  walkAct({ at_tick: 8, act_id: "raise", value: 9 }),
  walkAct({ at_tick: 9, act_id: "raise-again", value: 5 })
];

export const actsByTick = (acts: readonly QueuedWorldAct[]): Map<number, QueuedWorldAct[]> => {
  const grouped = new Map<number, QueuedWorldAct[]>();
  for (const act of acts) {
    grouped.set(act.at_tick, [...(grouped.get(act.at_tick) ?? []), act]);
  }
  return grouped;
};

let collectGarbageFn: (() => void) | undefined;

/** Runs a full V8 collection and returns live `heapUsed` in MB, so benchmark heap checks exclude uncollected garbage. */
export const collectLiveHeapMB = (): number => {
  if (!collectGarbageFn) {
    if (typeof globalThis.gc === "function") {
      collectGarbageFn = globalThis.gc;
    } else {
      v8.setFlagsFromString("--expose-gc");
      collectGarbageFn = vm.runInNewContext("gc") as () => void;
    }
  }
  collectGarbageFn();
  collectGarbageFn();
  return process.memoryUsage().heapUsed / 1e6;
};
