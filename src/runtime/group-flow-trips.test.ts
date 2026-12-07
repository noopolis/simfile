import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { CohortMembers } from "./cohort-members.js";
import { flowGroups } from "./group-flow-trips.js";

/** Forty people who walk from home to work for 08:00 and back at 17:00, in a world with a given name. */
const town = (name: string, outings = ""): string => `simfile_version: "0.2"
name: ${name}
clock: { seed: town-1, tick: 1s, sim_per_tick: 10s }
variables:
  local_minute: { scope: global, initial: 360, range: 0..1440 }
places:
  home: { at: home }
  work: { at: work }
map:
  points:
    home: [0, 0]
    work: [40, 0]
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
    anchors: { house: [home], job: [work] }
    goals: [{ at: job, by: "08:00", late: 10m }, { at: house, not_before: "17:00", late: 10m }]
`;

const outingsOf = (source: string): Map<string, { people: number; from: string; by: number[] }> => {
  const { simfile } = parseSimfileSource(source);
  const out = new Map<string, { people: number; from: string; by: number[] }>();
  for (const spec of flowGroups(simfile, new CohortMembers(simfile, "seed"))) {
    const id = /\.([a-z-]+)$/u.exec(spec.id)?.[1];
    if (!id || !spec.goals) continue;
    const entry = out.get(id) ?? { people: 0, from: spec.start, by: [] };
    entry.people += spec.members.length;
    entry.by.push(spec.goals[0]!.by!);
    out.set(id, entry);
  }
  return out;
};

describe("declared outings", () => {
  it("sends nobody out beyond their own goals when the world declares no outings, whatever its name", () => {
    for (const name of ["amsterdam", "berlin-mitte", "imperial-rome"]) assert.deepEqual([...outingsOf(town(name)).keys()], [], name);
  });

  it("sends each declared share out from where it says, arriving around its time", () => {
    const outings = outingsOf(town("anywhere", `  outings:
    - { id: lunch, share: 0.25, at: "12:10", spread_minutes: 30, stay_minutes: 25, from: away }
    - { id: night-carts, share: 0.1, at: "02:30", spread_minutes: 0, stay_minutes: 40 }
`));
    assert.deepEqual([...outings.keys()], ["lunch", "night-carts"]);
    assert.equal(outings.get("lunch")!.people, 10);
    assert.equal(outings.get("lunch")!.from, "work");
    assert.equal(outings.get("night-carts")!.people, 4);
    assert.equal(outings.get("night-carts")!.from, "home");
    // The clock opens at 06:00, so 02:30 is twenty and a half hours in; lunch arrivals stay within its spread.
    assert.deepEqual(outings.get("night-carts")!.by, [(20 * 60 + 30) * 60]);
    for (const by of outings.get("lunch")!.by) assert.ok(Math.abs(by - (6 * 60 + 10) * 60) <= 30 * 60, `lunch arrives at ${by}`);
  });

  it("refuses outings without flow groups and an outing named twice", () => {
    assert.throws(() => parseSimfileSource(town("x", `  outings:
    - { id: a, share: 0.1, at: "12:00", spread_minutes: 10, stay_minutes: 10 }
    - { id: a, share: 0.1, at: "13:00", spread_minutes: 10, stay_minutes: 10 }
`)), /named twice/u);
    assert.throws(() => parseSimfileSource(town("x", `  outings:
    - { id: a, share: 0.1, at: "12:00", spread_minutes: 10, stay_minutes: 10 }
`).replace("flow_groups: true", "flow_groups: false")), /need flow_groups/u);
  });
});
