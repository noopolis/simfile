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

describe("declared outings that overlap", () => {
  it("never send one person on two outings at once", () => {
    const both = town("town", "  outings:\n    - { id: errand, share: 0.6, at: \"10:30\", spread_minutes: 30, stay_minutes: 30 }\n    - { id: coffee, share: 0.6, at: \"10:45\", spread_minutes: 30, stay_minutes: 20 }\n    - { id: evening, share: 0.6, at: \"19:00\", spread_minutes: 30, stay_minutes: 60 }\n");
    const { simfile } = parseSimfileSource(both);
    const out = new Map<number, string[]>();
    for (const group of flowGroups(simfile, new CohortMembers(simfile, "seed"))) {
      const outing = /\.([a-z]+)$/u.exec(group.id)?.[1];
      if (outing) for (const member of group.members) out.set(member, [...(out.get(member) ?? []), outing]);
    }
    const morning = [...out.values()].filter((outings) => outings.includes("errand") && outings.includes("coffee"));
    assert.deepEqual(morning, [], "nobody is on the errand and the coffee at once");
    assert.ok([...out.values()].some((outings) => outings.includes("errand") && outings.includes("evening")), "an evening out still follows a morning errand");
    assert.equal([...out.values()].filter((outings) => outings.includes("coffee")).length, 16, "the coffee takes the 16 not on the errand");
  });
});

it("a shorter flow window preserves individual times, anchors and membership without changing the default", () => {
  const base = town("morning").replace('by: "08:00"', 'by: { uniform: ["08:00", "08:09"] }');
  const group = (seconds?: number) => {
    const { simfile } = parseSimfileSource(seconds === undefined ? base : base.replace("count: 40", "count: 40\n    flow_window_seconds: " + seconds));
    const members = new CohortMembers(simfile, "seed");
    const journeys = [...flowGroups(simfile, members)];
    for (const trip of journeys) {
      assert.equal(trip.start, "home");
      const times = trip.members.map(index => members.goalTime("crowd", index, 0, 0, "by")!);
      assert.ok(Math.max(...times) - Math.min(...times) < (seconds ?? 600));
    }
    return journeys;
  };
  assert.deepEqual(group(), group(600));
  assert.equal(group().length, 1);
  assert.ok(group(15).length > 10);
  assert.deepEqual(group(15).flatMap(j => j.members).sort(), group()[0]!.members.slice().sort());
  assert.throws(() => group(0));
});

it("a flexible party shares its actual destination even if its agenda names a different place", () => {
  const demand = { version: 1, walkers: Array(24).fill(10), visits: [{ cohorts: ["crowd"], anchor: "shop", stay_minutes: 20 }] };
  const source = town("visits", "  flow_demand: " + JSON.stringify(demand) + "\n")
    .replace("job: [work]", "job: [work], shop: [work, store]")
    .replace("  work: { at: work }", "  work: { at: work }\n  store: { at: work }");
  const { simfile } = parseSimfileSource(source);
  const members = new CohortMembers(simfile, "fixture");
  const groups = [...flowGroups(simfile, members)];
  const shops = (ids: number[]) => new Set(ids.map(index => members.setup(`crowd.${index}`)!.anchors.get("shop")));
  assert.equal(shops(groups.flatMap(g => g.members)).size, 2);
  for (const group of groups) assert.equal(shops(group.members).size, 1);
});
