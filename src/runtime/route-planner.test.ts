import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { CACHED_PER_ASKER, RoutePlanner, type PlannerAnswer, type PlannerObservation } from "./route-planner.js";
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
const go = (at_tick: number, input: QueuedGoAct["input"], act_id = `ag-${at_tick}`, actor = "ag"): QueuedGoAct =>
  ({ at_tick, act_id, action: "affordance:go", input, actor, principal_id: `agent:${actor}` });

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

describe("a planner user already late", () => {
  it("leaves at the tick its answer departs, the tick its act lands", () => {
    const goal = 'goals: [{ at: work, by: "09:00", late: 2m }]', i = CLOSURE_DAY.lastIndexOf(goal);
    const late = `${CLOSURE_DAY.slice(0, i)}goals: [{ at: work, by: "00:05" }]${CLOSURE_DAY.slice(i + goal.length)}`;
    const { events } = runSimfileTrace(parseSimfileSource(late).simfile, { runId: "plan", seed: "closure-day-1", ticks: 30 });
    const answered = events.find((event) => event.kind === "instrument.answered")!;
    const left = events.find((event) => event.kind === "presence.left" && event.actor === "pla")!;
    assert.equal((answered.payload as { answer: PlannerAnswer }).answer.depart / 60, tickOf(left));
    assert.equal(tickOf(left), 1);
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
    const errors = new Set([0, 1, 2, 3, 4, 5].map((minute) => ask(world, { to: "work", arrive_by: 32_400 - minute * 60 }).answer!.error));
    assert.ok(errors.size > 1, "and each query in a snapshot its own");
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
    for (const input of [{ to: "moon" }, { to: "work", by: 1 }, { to: "work", arrive_by: -1 }, { to: "work", arrive_by: 1, depart_at: 1 }, { to: "work", mode: "tram" }])
      assert.deepEqual(world.observe("ag", "sense:instrument/planner", undefined, input), { ok: false, code: "invalid_input" });
    assert.deepEqual(world.observe("hab", "sense:instrument/planner"), { ok: false, code: "not_granted" });
    assert.deepEqual(world.observe("ag", "sense:instrument/other"), { ok: false, code: "unknown_sense" });
    assert.equal(ask(world, { to: "home" }).answer, null, "no journey to where it already is");
  });
});

describe("an agent's lookups", () => {
  // A second agent, ab, with another walking speed, and ax, an agent not granted the planner.
  const others = (source: string) => `${source}  ab:\n    policy: agent\n    walk_speed: 0.8\n    grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] }\n`
    + "  ax:\n    policy: agent\n    grants: { senses: [sense:here], affordances: [affordance:go] }\n";
  const crowd = others(withAgent(CLOSURE_DAY)).replace("presence: { hab: home, pla: home, ag: home }", "presence: { hab: home, pla: home, ag: home, ab: home, ax: home }");

  it("records a lookup the agent's go cites with its query, and the departure cites it", () => {
    const world = session(withAgent(CLOSURE_DAY), 40);
    while (world.nextTick < 12) world.step();
    const { answer, query } = ask(world, { to: "work" });
    world.ingestWorldActs([go(12, { to: "work", route: "walk", lookup: answer!.lookup, query })]);
    const events: RuntimeTraceEvent[] = [];
    while (world.nextTick < 14) events.push(...world.step().events);
    const [act, answered, left] = events.filter((event) => event.actor === "ag");
    assert.deepEqual([act!.kind, answered!.kind, left!.kind], ["world.act", "instrument.answered", "presence.left"]);
    assert.deepEqual(left!.cause_event_ids, [act!.event_id, answered!.event_id]);
    assert.equal(world.actResults[0]!.warning, undefined);
  });

  it("recomputes a cited lookup from its query and snapshot, so the same seed and acts give the same bytes whoever asked what", () => {
    const from12 = (world: SimfileTraceSession, curious: boolean) => {
      while (world.nextTick < 12) world.step();
      const events: string[] = [];
      while (world.nextTick < world.ticks) {
        events.push(...world.step().events.map(stableStringify));
        if (curious) ask(world, { from: "home", to: "work", depart_at: world.nextTick * 60 });
      }
      return events;
    };
    const first = session(withAgent(CLOSURE_DAY), 30);
    while (first.nextTick < 12) first.step();
    const { answer, query } = ask(first, { to: "work" });
    const act = go(12, { to: "work", route: "walk", lookup: answer!.lookup, query });
    first.ingestWorldActs([act]);
    const replay = session(withAgent(CLOSURE_DAY), 30);
    replay.ingestWorldActs([act]);
    const replayed = from12(replay, false);
    assert.ok(replayed.some((line) => line.includes("instrument.answered")), "the replay never asked, yet records the answer");
    assert.deepEqual(from12(first, true), replayed);
  });

  it("binds a citation to its asker and its go, and refuses one from an ungranted agent", () => {
    const world = session(crowd, 20);
    world.step();
    const { answer, query } = ask(world, { to: "work" });
    const results = world.ingestWorldActs([
      go(1, { to: "work", lookup: answer!.lookup, query }, "ab-1", "ab"),
      go(1, { to: "work", lookup: answer!.lookup, query: { ...query, walk_speed: 0.8 } }, "ab-2", "ab"),
      go(1, { to: "work", lookup: answer!.lookup, query }, "ax-1", "ax"),
      go(1, { to: "work", lookup: answer!.lookup }, "ag-2"),
      go(1, { to: "work", lookup: "nowhere:1:0123456789abcdef", query }, "ag-3")]);
    assert.deepEqual(results.slice(2).map((result) => result.code), ["invalid_input", "invalid_input", "invalid_input"]);
    world.step();
    assert.deepEqual(world.actResults.slice(0, 2).map((result) => result.code), ["lookup_mismatch", "lookup_mismatch"],
      "another's query, and a query altered to fit");
  });

  it("says a go's lookup expired two snapshots on, and still moves", () => {
    const late = session(withAgent(CLOSURE_DAY), 20);
    late.step();
    const { answer, query } = ask(late, { to: "work" });
    late.ingestWorldActs([go(11, { to: "work", lookup: answer!.lookup, query })]);
    while (late.nextTick < 12) late.step();
    assert.deepEqual([late.actResults[0]!.accepted, late.actResults[0]!.warning], [true, "lookup_expired"]);
  });

  it("caches a bounded share of answers per asker, and another asker's citation never depends on it", () => {
    const { simfile } = parseSimfileSource(crowd);
    const planner = new RoutePlanner("planner", simfile.instruments!.planner!, simfile, 60, "closure-day-1");
    planner.publish(planner.observe(0, new Set())!, "simfile:plan:1");
    for (let minute = 0; minute < 300; minute += 1) planner.ask("ag", "home", 0, { to: "work", arrive_by: 30_000 + minute * 60 });
    assert.equal(planner.cachedFor("ag"), CACHED_PER_ASKER);
    const asked = planner.ask("ab", "home", 0, { to: "work", arrive_by: 30_000 })!.lookup!;
    assert.equal(planner.cachedFor("ab"), 1);
    const cited = planner.cite("ab", asked.answer.lookup, asked.query);
    assert.deepEqual(cited, asked);
    assert.notEqual(cited, asked, "lookups return independent copies");
    assert.ok(Object.isFrozen(asked) && Object.isFrozen(asked.answer) && Object.isFrozen(asked.answer.legs[0]));
  });

  it("returns independent frozen observations so mutating one leaves later answers and replay bytes unchanged", () => {
    const mutate = (fn: () => void) => {
      assert.throws(fn, TypeError);
    };
    const run = (tamper: boolean) => {
      const world = session(withAgent(CLOSURE_DAY), 560);
      const events: string[] = [];
      let firstAnswer: PlannerAnswer | null | undefined;
      while (world.nextTick < world.ticks) {
        events.push(...world.step().events.map(stableStringify));
        if (world.nextTick === 1) {
          const read1 = ask(world, { to: "work", arrive_by: 32_400, mode: "walk" });
          const read2 = ask(world, { to: "work", arrive_by: 32_400, mode: "walk" });
          assert.notEqual(read1, read2);
          assert.notEqual(read1.answer, read2.answer);
          assert.notEqual(read1.query, read2.query);
          assert.equal(read1.answer!.duration, 600);
          if (tamper) {
            mutate(() => { (read1.answer as { duration: number }).duration = 98_765; });
            mutate(() => { (read1.answer!.legs[0] as { arrive: number }).arrive = 98_765; });
            mutate(() => { (read1.query as Record<string, unknown>).to = "home"; });
            mutate(() => { read1.closed.push("bridge"); });
            const here = world.observe("ag", "sense:here");
            assert.ok(here.ok);
            mutate(() => { (here.observation as { place: string }).place = "work"; });
            const agenda = world.observe("pla", "sense:agenda");
            assert.ok(agenda.ok);
            mutate(() => { (agenda.observation as { goals: { state: string }[] }).goals[0]!.state = "met"; });
          }
          firstAnswer = ask(world, { to: "work", arrive_by: 32_400, mode: "walk" }).answer;
          assert.equal(firstAnswer!.duration, 600);
        }
      }
      return events;
    };
    assert.deepEqual(run(true), run(false));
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
    const { answer: asked, query } = ask(world, { to: "work", mode: "tram" });
    const answer = asked!;
    assert.deepEqual(answer.legs.map((leg) => [leg.from, leg.to, leg.way, leg.depart / 60, leg.arrive / 60, leg.ride && [leg.ride.boards / 60, leg.ride.wait / 60]]),
      [["hub", "work", "tram", 3, 41, [24, 20]]], "ready at 4, the shuttle is back at 24, at work at 36 plus five");
    // A citation must describe its go: the answer rides the tram, so a walk citing it is refused.
    world.ingestWorldActs([go(3, { to: "work", route: "walk", lookup: answer.lookup, query }, "ag-walk"), go(3, { to: "work", route: "tram", lookup: answer.lookup, query })]);
    const events: RuntimeTraceEvent[] = [];
    while (world.nextTick < world.ticks) events.push(...world.step().events);
    const mine = (kind: string) => events.filter((event) => event.kind === kind && event.actor === "ag").map(tickOf);
    assert.deepEqual([mine("service.boarded"), mine("presence.arrived")], [[24], [41]]);
    assert.deepEqual(world.actResults.map((result) => result.code ?? "accepted"), ["lookup_mismatch", "accepted"]);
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

describe("closures on declared routes and services", () => {
  it("filters declared walk routes by the snapshot's closed sections", () => {
    const source = `${withAgent(CLOSURE_DAY)}routes:
  footpath: { from: home, to: work, travel_ticks: 10, walk: { from: door, to: desk } }
`;
    const world = session(source, 315);
    world.step();
    assert.equal(ask(world, { to: "work", arrive_by: 32_400 }).answer!.legs[0]!.way, "footpath", "before closure the declared walk is available");
    while (world.nextTick < 311) world.step();
    const after = ask(world, { to: "work", arrive_by: 32_400 }).answer!;
    assert.equal(after.legs[0]!.way, "walk", "once bridge closes, the declared walk over bridge is excluded");
    assert.equal(after.duration / 60, 24, "planner uses the open detour walk instead of the closed declared walk");
  });

  it("filters declared ride routes when the service line or access/exit walks are closed", () => {
    const withSections = (changes: string) => `simfile_version: "0.1"
name: closed-ride
clock: { seed: closed-ride-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, hub: { at: hub-door }, work: { at: desk } }
presence: { ag: hub }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], hub-door: [0, 280], pa: [0, 300], pb: [3000, 300], desk: [3000, 0] }
  ways:
    - door - hub-door
    - { chain: hub-door - pa, section: access-walk }
    - { chain: pa - pb, section: track }
    - { chain: pb - desk, section: exit-walk }
    - door - desk
navigation:
  changes: [${changes}]
services:
  line: { mode: tram, stops: [{ id: a, at: pa, dwell_ticks: 2, travel_ticks: 10 }, { id: b, at: pb, dwell_ticks: 2, travel_ticks: 10 }] }
bodies: { t1: { at: pa, size: [10, 2, 2], service: { line: line, start: a } } }
routes:
  tram: { from: hub, to: work, travel_ticks: 14, ride: { line: line, board: a, alight: b, access_ticks: 1, exit_ticks: 5, access: { from: hub-door, to: pa }, exit: { from: pb, to: desk } } }
instruments:
  planner: { kind: route_planner, refresh: 5m }
actors:
  ag: { policy: agent, grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] } }
`;
    for (const section of ["track", "access-walk", "exit-walk"]) {
      const world = session(withSections(`{ tick: 5, section: ${section}, closed: true }, { tick: 10, section: ${section}, closed: false }`), 12);
      world.step();
      assert.equal(ask(world, { to: "work", mode: "tram" }).answer!.legs[0]!.way, "tram", `open before ${section} closes`);
      while (world.nextTick < 6) world.step();
      const closed = ask(world, { to: "work", mode: "tram" }).answer;
      assert.equal(closed?.legs.some((leg) => leg.way === "tram") ?? false, false, `tram excluded while ${section} is closed`);
      while (world.nextTick < 11) world.step();
      assert.equal(ask(world, { to: "work", mode: "tram" }).answer!.legs[0]!.way, "tram", `tram restored once ${section} reopens`);
    }
  });

  it("filters declared clearance routes by closed sections and actor clearance bindings", () => {
    const source = `simfile_version: "0.1"
name: closed-car
clock: { seed: closed-car-1, tick: 1s, sim_per_tick: 1m }
places: { home: {}, work: {} }
presence: { driver: home, guest: home }
navigation:
  nodes: [[0, 0, 0, 0], [300, 0, 0, 0], [600, 0, 0, 0]]
  links: [[0, 1, road-a], [1, 2, bridge], [2, 1, bridge], [1, 0, road-a]]
  changes: [{ tick: 5, section: bridge, closed: true }, { tick: 10, section: bridge, closed: false }]
bodies:
  car: { place: home, at: [0, 0, 0, 0], size: [4, 2, 1.5] }
routes:
  drive:
    from: home
    to: work
    travel_ticks: 4
    mode: car
    clearance:
      driver:
        body: car
        path: [[0, 0, 0, 0, 0], [0.5, 300, 0, 0, 0], [1, 600, 0, 0, 0]]
        via: [[0, 0], [0.5, 1], [1, 2]]
      guest: { blocked: true }
  shuttle-cart: { from: home, to: work, travel_ticks: 20, mode: cart }
instruments:
  planner: { kind: route_planner, refresh: 5m }
actors:
  driver: { policy: agent, grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] } }
  guest: { policy: agent, grants: { senses: [sense:here, sense:instrument/planner], affordances: [affordance:go] } }
`;
    const world = session(source, 12);
    world.step();
    assert.equal(ask(world, { to: "work" }, "driver").answer!.legs[0]!.way, "drive", "driver can use open clearance route");
    assert.equal(ask(world, { to: "work" }, "guest").answer!.legs[0]!.way, "shuttle-cart", "blocked clearance route excluded for guest without polluting driver cache");
    while (world.nextTick < 6) world.step();
    assert.equal(ask(world, { to: "work" }, "driver").answer!.legs[0]!.way, "shuttle-cart", "closed bridge excludes clearance route and falls back to open cart");
    assert.equal(ask(world, { to: "work", mode: "car" }, "driver").answer, null, "car mode has no open route while bridge is closed");
    while (world.nextTick < 11) world.step();
    assert.equal(ask(world, { to: "work" }, "driver").answer!.legs[0]!.way, "drive", "reopened bridge restores clearance route");
  });
});
