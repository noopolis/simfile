import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { ActorAgenda } from "./goal-agenda.js";
import type { CompiledGoal } from "./goal-time.js";
import type { Journey } from "./group-flow-journey-types.js";
import { FlowJourneys } from "./group-flow-journeys.js";
import { createSimfileTraceSession } from "./trace-session.js";

const goal = (index: number, at: string, by: number, more: Partial<CompiledGoal> = {}): CompiledGoal =>
  ({ index, at, by, late: 0, giveUp: 3600, stay: 60, ...more });

const commuters = (count: number): string => `simfile_version: "0.2"
name: commuters
clock: { seed: s, tick: 1s, sim_per_tick: 10s }
places:
  home: { at: home }
  work: { at: work }
map:
  points: { home: [0, 0], work: [40, 0] }
  ways: [home - work]
movement: { walk_speed: 1.4 }
navigation: { foot_spacing: 0.65, flow_groups: true }
policies:
  walker: { kind: goal_seeker, margin: 0s }
access:
  commuter: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  crowd:
    count: ${count}
    group_size: 2
    policy: walker
    access: commuter
    anchors: { house: [home], job: [work] }
    goals: [{ at: job, by: { uniform: ["00:10", "00:50"] } }]
`;

/** What the travelling groups of a run keep, read through the private fields. */
const groupsOf = (t: TestContext, count: number, ticks: number): readonly Journey[] => {
  const seen = new Set<FlowJourneys>(), before = FlowJourneys.prototype.beforeWalk;
  FlowJourneys.prototype.beforeWalk = function (tick) { seen.add(this); before.call(this, tick); };
  t.after(() => { FlowJourneys.prototype.beforeWalk = before; });
  const session = createSimfileTraceSession(parseSimfileSource(commuters(count)).simfile, { runId: "r", seed: "s", ticks });
  for (let tick = 0; tick < ticks; tick += 1) session.step();
  const groups = [...seen].flatMap((flows) => flows["journeys"]);
  assert.ok(groups.length > 1);
  return groups;
};

it("travelling groups keep no cached reading, unused habit map or empty refusal list", (t) => {
  const groups = groupsOf(t, 64, 20);
  for (const group of groups) {
    assert.equal(group.agenda["observation"], undefined);
    assert.equal(group.store.habit, undefined);
    assert.equal(group.refused, undefined);
  }
  assert.equal(new Set(groups.map(group => group.policy)).size, 1);
  assert.equal(new Set(groups.map(group => group.store)).size, groups.length);
});

it("groups share a cohort's goal and resolver but keep individual deadlines", (t) => {
  const agendas = groupsOf(t, 64, 1).map((group) => group.agenda);
  for (const field of ["goals", "resolve"] as const) assert.equal(new Set(agendas.map((agenda) => agenda[field])).size, 1, field);
  assert.equal(new Set(agendas.map((agenda) => agenda["member"])).size, agendas.length);
  const days = agendas.flatMap((agenda) => agenda["instances"]);
  assert.ok(days.length >= agendas.length);
  assert.equal(new Set(days.map((day) => day.goal)).size, 1);
  assert.ok(new Set(days.map((day) => day.by)).size > 1);
  for (const agenda of agendas) for (const entry of agenda.snapshot().goals) assert.equal(entry.at, "work");
});

it("a snapshot is detached, and the shared reading keeps its identity until the agenda changes", () => {
  const agenda = new ActorAgenda([goal(0, "work", 120, { through: ["gate", { at: "desk", detour: "2m" }], takes: { about: 4, error: 1 } }), goal(1, "home", 340)]);
  agenda.advance(0, "home");
  const shared = agenda.observe(), text = JSON.stringify(shared);
  const one = agenda.snapshot(), two = agenda.snapshot();
  assert.equal(JSON.stringify(one), text);
  one.goals[0]!.takes!.about = 99;
  one.goals.reverse();
  assert.equal(JSON.stringify(two), text);
  assert.equal(agenda.observe(), shared);
  agenda.visit("gate");
  assert.equal(agenda.arrive("work", 100)?.kind, "goal.met");
  assert.notEqual(agenda.observe(), shared);
  assert.equal(JSON.stringify(shared), text);
});

it("tracks required waypoints in order, ignoring optional detours", () => {
  const mixed = new ActorAgenda([goal(0, "work", 120, { through: ["gate", { at: "desk", detour: "2m" }, "hall"] })]);
  mixed.advance(0, "home");
  mixed.visit("hall");
  mixed.visit("gate");
  assert.notEqual(mixed.arrive("work", 100)?.kind, "goal.met", "the hall came before the gate");
  mixed.visit("hall");
  assert.equal(mixed.arrive("work", 110)?.kind, "goal.met");
});

it("chains active goals across a skipped goal, cloning and the next day", () => {
  const agenda = new ActorAgenda([goal(0, "none", 10, { days: { every: 2, on: [1] } }),
    goal(1, "work", 120), goal(2, "home", 300), goal(3, "park", 400, { notBefore: 30 })]);
  agenda.advance(0, "home");
  const copy = agenda.clone();
  assert.equal(copy.arrive("work", 10)?.kind, "goal.met");
  copy.advance(30, "work");
  const openings = (a: ActorAgenda) => a.snapshot().goals.map(entry => entry.opens);
  assert.deepEqual(openings(copy), [0, 70, 30, 86400, undefined, undefined, 86430]);
  assert.deepEqual(openings(agenda), [0, undefined, 30, 86400, undefined, undefined, 86430]);
  copy.advance(3 * 86400, "home");
  assert.ok(copy.snapshot().goals.every(entry => entry.day >= 2 || entry.state === "upcoming" || entry.state === "open"));
});
