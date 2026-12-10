import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

const go = (actor: string, at_tick: number, to: string): QueuedGoAct =>
  ({ at_tick, act_id: `${actor}-${at_tick}`, action: "affordance:go", input: { to, route: "walk" }, actor, principal_id: `agent:${actor}` });
const grants = "{ policy: agent, grants: { senses: [sense:here], affordances: [affordance:go] } }";
const cast = ["ana", "bo", "cy", "dee"];

// Four people stand apart at home, 20 m down a street from the cafe's door, each steered there.
const world = (places = "{ home: { at: yard }, cafe: { at: door } }", extra = "") => `simfile_version: "0.1"
name: one-door
clock: { seed: door-1, tick: 1s, sim_per_tick: 2s }
places: ${places}
presence: { ana: home, bo: home, cy: home, dee: home }
movement: { walk_speed: 1.4 }
map:
  points: { yard: [0, 0], s1: [0, 2], s2: [0, 4], s3: [0, 6], door: [20, 0] }
  ways: [yard - door, s1 - yard, s2 - s1, s3 - s2]
navigation:
  foot_spacing: 0.65
  foot_starts: { ana: yard, bo: s1, cy: s2, dee: s3 }
actors: { ${cast.map((actor) => `${actor}: ${grants}`).join(", ")} }
${extra}`;

const steer = (source: string, ticks: number) => {
  const session = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "one-door", seed: "door-1", ticks });
  session.ingestWorldActs(cast.map((actor) => go(actor, 1, "cafe")));
  const events: RuntimeTraceEvent[] = [];
  const holds = new Map<string, string>();
  while (session.nextTick < session.ticks) {
    events.push(...session.step().events);
    for (const actor of cast) {
      const here = session.observe(actor, "sense:here");
      const hold = here.ok ? (here.observation as { travelling?: { hold?: string } }).travelling?.hold : undefined;
      if (hold) holds.set(actor, hold);
    }
  }
  const arrived = events.filter((event) => event.kind === "presence.arrived" && (event.payload as { place: string }).place === "cafe")
    .map((event) => event.actor).sort();
  return { arrived, holds };
};

describe("walking into a place", () => {
  it("lets every walker steered to the same place in through its door", () => {
    // 20 m at 1.4 m/s is 8 ticks of 2 s; the last one in may queue behind the others for a few more.
    assert.deepEqual(steer(world(), 30).arrived, cast);
  });

  it("keeps walkers over the place's room outside, held as full", () => {
    const source = `simfile_version: "0.2"
name: one-door-full
clock: { seed: door-1, tick: 1s, sim_per_tick: 2s }
movement_profiles: { person: { speed: 1.4, size: [0.65, 0.65, 1.7], classes: [walkway], rest_classes: [cafe, home] } }
places: { home: { at: 0, classes: [home] }, cafe: { at: 4, classes: [cafe], rest_capacity: { person: 2 } } }
presence: { ana: home, bo: home, cy: home, dee: home }
movement: { walk_speed: 1.4 }
navigation:
  nodes: [[0, 0, 0, 0], [0, 0, 2, 0], [0, 0, 4, 0], [0, 0, 6, 0], [20, 0, 0, 0]]
  links: ${JSON.stringify([[0, 4], [4, 0], [1, 0], [0, 1], [2, 1], [1, 2], [3, 2], [2, 3]].map((link) => [...link, { classes: ["walkway"] }]))}
  foot_spacing: 0.65
  foot_starts: { ana: 0, bo: 1, cy: 2, dee: 3 }
actors: { ${cast.map((actor) => `${actor}: { profile: person, policy: agent, senses: [sense:here], affordances: [affordance:go] }`).join(", ")} }
`;
    const { arrived, holds } = steer(source, 30);
    assert.equal(arrived.length, 2);
    for (const actor of cast.filter((actor) => !arrived.includes(actor))) assert.equal(holds.get(actor), "full");
  });
});
