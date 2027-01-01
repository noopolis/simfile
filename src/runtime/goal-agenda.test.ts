import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { parseSimfileSource } from "../schema/parse.js";
import { ActorAgenda } from "./goal-agenda.js";
import type { CompiledGoal } from "./goal-time.js";
import type { AgendaObservation } from "./goal-types.js";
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

it("a travelling group keeps no agenda reading once it has decided", async (t) => {
  const readings: WeakRef<AgendaObservation>[] = [];
  // A recording mock would keep every reading alive, so wrap the methods by hand.
  const methods = ActorAgenda.prototype as unknown as Record<string, ((this: ActorAgenda) => AgendaObservation) | undefined>;
  for (const name of ["observe", "snapshot"]) {
    const read = methods[name];
    if (!read) continue;
    methods[name] = function () {
      const reading = read.call(this);
      readings.push(new WeakRef(reading));
      return reading;
    };
    t.after(() => { methods[name] = read; });
  }
  const session = createSimfileTraceSession(parseSimfileSource(commuters(64)).simfile, { runId: "r", seed: "s", ticks: 20 });
  session.step();
  session.step();
  assert.ok(readings.length > 0, "groups decided");
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  for (let i = 0; i < 3; i += 1) { await turn(); collect(); }
  assert.equal(readings.filter((reading) => reading.deref() !== undefined).length, 0);
  assert.equal(session.step().sample.tick, 2, "the groups are still travelling");
});

/** What the travelling groups of a run keep, read through the private fields. */
const groupsOf = (t: TestContext, count: number, ticks: number): any[] => {
  const seen = new Set<FlowJourneys>(), before = FlowJourneys.prototype.beforeWalk;
  FlowJourneys.prototype.beforeWalk = function (tick) { seen.add(this); before.call(this, tick); };
  t.after(() => { FlowJourneys.prototype.beforeWalk = before; });
  const session = createSimfileTraceSession(parseSimfileSource(commuters(count)).simfile, { runId: "r", seed: "s", ticks });
  for (let tick = 0; tick < ticks; tick += 1) session.step();
  const groups = [...seen].flatMap((flows) => (flows as any).journeys);
  assert.ok(groups.length > 1);
  return groups;
};

it("a travelling group makes no habit map before it learns a habit", (t) => {
  assert.ok(groupsOf(t, 64, 20).every((group) => group.store.habit === undefined));
});

it("groups of one cohort share one goal list and one day resolver", (t) => {
  const agendas = groupsOf(t, 64, 1).map((group) => group.agenda);
  for (const field of ["goals", "resolve"]) assert.equal(new Set(agendas.map((agenda) => agenda[field])).size, 1, field);
  assert.equal(new Set(agendas.map((agenda) => agenda.member)).size, agendas.length, "each keeps its own member");
});

it("a day's goal keeps its own place and times beside the cohort's one goal", (t) => {
  const agendas = groupsOf(t, 64, 1).map((group) => group.agenda);
  const days = agendas.flatMap((agenda) => agenda.instances);
  assert.ok(days.length >= agendas.length);
  assert.equal(new Set(days.map((day) => day.goal)).size, 1, "no copy of the goal per group and day");
  assert.ok(new Set(days.map((day) => day.by)).size > 1, "each group has its own deadline");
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

it("goals without waypoints share one empty list, and goals with waypoints keep their own order", () => {
  const plain = Array.from({ length: 3 }, () => new ActorAgenda([goal(0, "work", 120), goal(1, "home", 340)]));
  const mixed = new ActorAgenda([goal(0, "work", 120, { through: ["gate", { at: "desk", detour: "2m" }, "hall"] })]);
  const required = (agenda: ActorAgenda): readonly string[][] => {
    agenda.advance(0, "home");
    return (agenda as unknown as { instances: { required: string[] }[] }).instances.map((instance) => instance.required);
  };
  const empty = plain.flatMap(required);
  assert.ok(empty.length >= 6);
  assert.equal(new Set(empty).size, 1);
  assert.throws(() => empty[0]!.push("gate"), TypeError);
  assert.deepEqual(required(mixed)[0], ["gate", "hall"]);
  mixed.visit("hall");
  mixed.visit("gate");
  assert.notEqual(mixed.arrive("work", 100)?.kind, "goal.met", "the hall came before the gate");
  mixed.visit("hall");
  assert.equal(mixed.arrive("work", 110)?.kind, "goal.met");
});
