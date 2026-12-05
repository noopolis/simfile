import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import type { PlannerAnswer, PlannerObservation } from "./route-planner.js";
import { createSimfileTraceSession, type SimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

const CLOSURE_DAY = readFileSync(new URL("../../fixtures/maps/closure-day/Simfile", import.meta.url), "utf8");
// An agent beside the two neighbours, granted the planner, that asks and acts for itself.
const AGENT = "  ag:\n    policy: agent\n    grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] }\n";
const withAgent = (source: string) => `${source}${AGENT}`.replace("presence: { hab: home, pla: home }", "presence: { hab: home, pla: home, ag: home }");
const session = (source: string, ticks: number) =>
  createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "plan", seed: "closure-day-1", ticks });
const ask = (world: SimfileTraceSession, input: Record<string, unknown>, actor = "ag") => {
  const result = world.observe(actor, "sense:instrument/planner", undefined, input);
  assert.ok(result.ok, JSON.stringify(result));
  return result.observation as PlannerObservation;
};
const tickOf = (event: RuntimeTraceEvent) => (event.payload as { tick: number }).tick;
const go = (at_tick: number, input: QueuedGoAct["input"], act_id = `ag-${at_tick}`): QueuedGoAct =>
  ({ at_tick, act_id, action: "affordance:go", input, actor: "ag", principal_id: "agent:ag" });

describe("the route planner on a closure day", () => {
  it("sends the planner user off earlier and on time while the habit user arrives late", () => {
    const { events } = runSimfileTrace(parseSimfileSource(CLOSURE_DAY).simfile, { runId: "plan", seed: "closure-day-1", ticks: 700 });
    const of = (kind: string, actor: string) => events.filter((event) => event.kind === kind && event.actor === actor).map(tickOf);
    assert.deepEqual(of("presence.left", "hab"), [530], "habit: ten minutes ahead, as on any day");
    assert.deepEqual(of("goal.late", "hab"), [554]);
    assert.deepEqual(of("presence.left", "pla"), [516], "the planner knows the long way round");
    assert.deepEqual(of("goal.met", "pla"), [540]);
  });

  it("cites the lookup a departure follows, and the lookup cites its snapshot", () => {
    const { events } = runSimfileTrace(parseSimfileSource(CLOSURE_DAY).simfile, { runId: "plan", seed: "closure-day-1", ticks: 600 });
    const answered = events.filter((event) => event.kind === "instrument.answered");
    assert.equal(answered.length, 1, "only the lookup that led to a departure is recorded");
    const [record] = answered;
    const left = events.find((event) => event.kind === "presence.left" && event.actor === "pla")!;
    assert.ok(left.cause_event_ids!.includes(record!.event_id));
    assert.equal(record!.emitter!.seq + 1, left.emitter!.seq, "the answer is ledgered just before the departure");
    const snapshot = events.find((event) => event.event_id === record!.cause_event_ids![0])!;
    assert.equal(snapshot.kind, "instrument.published");
    const { answer, query } = record!.payload as { answer: PlannerAnswer; query: Record<string, unknown> };
    assert.equal(answer.snapshot, (snapshot.payload as unknown as PlannerObservation).snapshot);
    assert.deepEqual(query, { from: "home", to: "work", arrive_by: 32_400, mode: "walk", walk_speed: 1 });
    assert.equal((left.payload as { lookup: string }).lookup, answer.lookup);
    assert.equal(events.some((event) => event.kind === "presence.left" && event.actor === "hab" && "lookup" in (event.payload as object)), false);
  });
});

describe("what a planner knows", () => {
  it("never answers from state newer than now minus its latency", () => {
    const world = session(withAgent(CLOSURE_DAY), 340);
    const seen: [number, number, number][] = [];
    while (world.nextTick < world.ticks) {
      const tick = world.step().sample.tick;
      const { published_tick: published, sampled_tick: sampled, closed, answer } = ask(world, { to: "work", arrive_by: 32_400 });
      assert.ok(published <= tick && sampled <= tick - 10, `tick ${tick} read a snapshot sampled at ${sampled}`);
      assert.deepEqual(closed, sampled >= 300 ? ["bridge"] : []);
      seen.push([tick, sampled, answer!.duration / 60]);
    }
    assert.deepEqual(seen.filter(([tick]) => tick >= 298 && tick <= 311).map(([, , minutes]) => minutes),
      [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 24, 24], "the closure at 300 reaches answers with the snapshot of 310");
  });

  it("gives the same query against the same snapshot the same answer, noise included", () => {
    const noisy = withAgent(CLOSURE_DAY).replace("latency: 10m, refresh: 5m", "latency: 10m, refresh: 5m, error: 3m");
    const world = session(noisy, 200);
    const durations = new Set<number>();
    while (world.nextTick < world.ticks) {
      world.step();
      const first = ask(world, { to: "work", arrive_by: 32_400 }).answer, again = ask(world, { to: "work", arrive_by: 32_400 }).answer;
      assert.deepEqual(again, first);
      durations.add(first!.duration);
      assert.ok(Math.abs(first!.error!) <= 180);
    }
    assert.ok(durations.size > 1, "each snapshot draws its own noise");
    const other = session(noisy, 200);
    while (other.nextTick < other.ticks) other.step();
    assert.deepEqual(ask(other, { to: "work", arrive_by: 32_400 }).answer, ask(world, { to: "work", arrive_by: 32_400 }).answer,
      "a planner asked never before gives the same answer");
  });

  it("does not let an agent's unrecorded lookups shift a mechanical actor's answers", () => {
    const noisy = withAgent(CLOSURE_DAY).replace("latency: 10m, refresh: 5m", "latency: 10m, refresh: 5m, error: 3m");
    const ledger = (curious: boolean) => {
      const world = session(noisy, 600);
      const events: string[] = [];
      while (world.nextTick < world.ticks) {
        events.push(...world.step().events.map(stableStringify));
        if (curious) for (const minutes of [0, 5, 10]) ask(world, { to: "work", arrive_by: 32_400 - minutes * 60, mode: "walk" });
      }
      return events;
    };
    const quiet = ledger(false);
    assert.deepEqual(ledger(true), quiet);
    assert.ok(quiet.some((line) => line.includes("instrument.answered")));
  });

  it("refuses malformed queries", () => {
    const world = session(withAgent(CLOSURE_DAY), 2);
    world.step();
    for (const input of [{ to: "moon" }, { to: "work", by: 1 }, { to: "work", arrive_by: -1 }, { to: "work", arrive_by: 1, depart_at: 1 }])
      assert.deepEqual(world.observe("ag", "sense:instrument/planner", undefined, input), { ok: false, code: "invalid_input" });
    assert.deepEqual(world.observe("hab", "sense:instrument/planner"), { ok: false, code: "not_granted" });
    assert.deepEqual(world.observe("ag", "sense:instrument/other"), { ok: false, code: "unknown_sense" });
    assert.equal(ask(world, { to: "home" }).answer, null, "no journey to where it already is");
  });
});

describe("an agent's lookups", () => {
  it("records a lookup the agent's go cites, and moves without it once expired", () => {
    const world = session(withAgent(CLOSURE_DAY), 40);
    while (world.nextTick < 12) world.step();
    const { lookup } = ask(world, { to: "work" }).answer!;
    world.ingestWorldActs([go(12, { to: "work", route: "walk", lookup })]);
    const events: RuntimeTraceEvent[] = [];
    while (world.nextTick < 14) events.push(...world.step().events);
    const [act, answered, left] = events.filter((event) => event.actor === "ag");
    assert.deepEqual([act!.kind, answered!.kind, left!.kind], ["world.act", "instrument.answered", "presence.left"]);
    assert.deepEqual(left!.cause_event_ids, [act!.event_id, answered!.event_id]);
    assert.equal(world.actResults[0]!.warning, undefined);
  });

  it("says a go's lookup expired two snapshots on, or was never answered, and refuses one for an ungranted planner", () => {
    const late = session(withAgent(CLOSURE_DAY), 20);
    late.step();
    const { lookup } = ask(late, { to: "work" }).answer!;
    late.ingestWorldActs([go(11, { to: "work", lookup })]);
    while (late.nextTick < 12) late.step();
    assert.deepEqual([late.actResults[0]!.accepted, late.actResults[0]!.warning], [true, "lookup_expired"]);
    const made = session(withAgent(CLOSURE_DAY), 20);
    made.step();
    const results = made.ingestWorldActs([go(2, { to: "work", lookup: "planner:1:0123456789abcdef" }),
      go(3, { to: "work", lookup: "nowhere:1:0123456789abcdef" }, "ag-y"), go(3, { to: "work", lookup: "planner-1" }, "ag-z")]);
    assert.deepEqual(results.slice(1).map((result) => result.code), ["invalid_input", "invalid_input"]);
    while (made.nextTick < 4) made.step();
    assert.deepEqual([made.actResults[0]!.accepted, made.actResults[0]!.warning], [true, "unknown_lookup"]);
  });
});

// One minute a tick. home stands at door, hub at a tram stop 300 m away, work 3 km off; a shuttle
// runs between the hub and work, two minutes at each stop and ten between them.
const TRAM = `simfile_version: "0.1"
name: shuttle
clock: { seed: shuttle-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, hub: { at: pa }, work: { at: desk } }
presence: { ag: hub, pla: home }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], pa: [0, 300], pb: [3000, 300], desk: [3000, 0] }
  ways: [door - pa, pa - pb, pb - desk, door - desk]
services:
  line: { mode: tram, stops: [{ id: a, at: pa, dwell_ticks: 2, travel_ticks: 10 }, { id: b, at: pb, dwell_ticks: 2, travel_ticks: 10 }] }
bodies: { t1: { at: pa, size: [10, 2, 2], service: { line: line, start: a } } }
routes:
  tram: { from: hub, to: work, travel_ticks: 14, ride: { line: line, board: a, alight: b, access_ticks: 1, exit_ticks: 5 } }
instruments:
  planner: { kind: route_planner, refresh: 5m }
policies:
  planning: { kind: goal_seeker, estimate: planner, planner: planner, modes: { tram: 3 } }
actors:
  ag: { policy: agent, grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] } }
  pla:
    policy: planning
    grants: { senses: [sense:agenda, sense:here, sense:instrument/planner], affordances: [affordance:go] }
    goals: [{ at: work, by: "02:00" }]
`;

describe("ride legs", () => {
  it("answers a ride from the timetable: access, wait, ride and exit, and the rider meets them", () => {
    const world = session(TRAM, 60);
    while (world.nextTick < 3) world.step();
    const answer = ask(world, { to: "work", mode: "tram" }).answer!;
    assert.deepEqual(answer.legs.map((leg) => [leg.from, leg.to, leg.way, leg.depart / 60, leg.arrive / 60, leg.ride && [leg.ride.boards / 60, leg.ride.wait / 60]]),
      [["hub", "work", "tram", 3, 41, [24, 20]]], "ready at 4, the shuttle is back at 24, at work at 36 plus five");
    world.ingestWorldActs([go(3, { to: "work", route: "tram", lookup: answer.lookup })]);
    const events: RuntimeTraceEvent[] = [];
    while (world.nextTick < world.ticks) events.push(...world.step().events);
    const mine = (kind: string) => events.filter((event) => event.kind === kind && event.actor === "ag").map(tickOf);
    assert.deepEqual([mine("service.boarded"), mine("presence.arrived")], [[24], [41]]);
  });

  it("finds a journey with a transfer, and a planner user follows it leg by leg", () => {
    const world = session(TRAM, 2);
    world.step();
    const answer = ask(world, { from: "home", to: "work", arrive_by: 7200, mode: "tram" }).answer!;
    assert.deepEqual(answer.legs.map((leg) => [leg.from, leg.to, leg.way]), [["home", "hub", "walk"], ["hub", "work", "tram"]]);
    assert.deepEqual(ask(world, { from: "home", to: "work", arrive_by: 7200, mode: "walk" }).answer!.legs.map((leg) => leg.way), ["walk"]);
    const { events } = runSimfileTrace(parseSimfileSource(TRAM).simfile, { runId: "plan", seed: "shuttle-1", ticks: 130 });
    const story = events.filter((event) => event.actor === "pla" && /^(presence\.(left|arrived)|goal\.)/u.test(event.kind) && tickOf(event) > 0)
      .map((event) => `${event.kind} ${(event.payload as { place: string }).place}`);
    assert.deepEqual(story, ["presence.left home", "presence.arrived hub", "presence.left hub", "presence.arrived work", "goal.met work"]);
  });
});
