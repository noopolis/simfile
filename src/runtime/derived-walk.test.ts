import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { navigationWalkGraph, resolveThrough, walkBetweenNodes, walkTicks } from "./derived-walk.js";
import type { AgendaObservation, Notice } from "./goal-types.js";
import type { PlannerObservation } from "./route-planner.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

// door -> corner is 30 m and corner -> till 40 m: a 70 m walk from home to the shop.
const world = ({ places = "{ home: { at: door }, shop: { at: till } }", movement = "movement: { walk_speed: 1.5 }",
  extra = "", move = "{ action: move, agent: ana, to: shop }" } = {}) => `simfile_version: "0.1"
name: walking
clock: { seed: walk-seed, tick: 1s, sim_per_tick: 10s }
places: ${places}
presence: { ana: home, bo: home }
${movement}
map:
  points: { door: [0, 0], corner: [30, 0], till: [30, 40], gate: [60, 0] }
  ways: [door - corner - till, corner - gate]
${extra}
rules:
  go: { fire: once, when: { event: clock.sync }, do: [${move}] }
`;
const run = (source: string, ticks = 20) =>
  runSimfileTrace(parseSimfileSource(source).simfile, { runId: "walk", seed: "walk-seed", ticks });
const moves = (source: string) => run(source).events
  .filter((event) => event.kind === "presence.left" || event.kind === "presence.arrived")
  .map((event) => `${event.kind} ${event.actor} ${(event.payload as { tick: number }).tick}`);
const handWritten = world({ places: "{ home: {}, shop: {} }", movement: "",
  extra: "routes: { home-shop: { from: home, to: shop, travel_ticks: 5, walk: { from: door, to: till } } }" });

describe("derived walking", () => {
  it("derives the walk a hand-written route takes, and runs byte for byte like it", () => {
    const { simfile } = parseSimfileSource(handWritten);
    const derived = walkBetweenNodes(navigationWalkGraph(simfile.navigation!), 0, simfile.navigation!.nodes.findIndex(([x, , z]) => x === 30 && z === 40))!;
    assert.deepEqual(derived.via, (simfile.routes["home-shop"]!.walk as { via: unknown }).via);
    assert.equal(derived.length, 70);
    const [a, b] = [run(world()), run(handWritten)];
    assert.deepEqual(a.events.map(stableStringify), b.events.map(stableStringify));
    assert.deepEqual(a.samples.map(stableStringify), b.samples.map(stableStringify));
  });

  it("takes the walk's length over the walking speed, rounded up to whole ticks", () => {
    assert.equal(walkTicks(70, 1.5, 10), 5);
    assert.equal(walkTicks(60, 1.5, 10), 4);
    assert.equal(walkTicks(61, 1.5, 10), 5);
    assert.equal(walkTicks(1, 3, 10), 1);
    assert.deepEqual(moves(world()), ["presence.arrived ana 0", "presence.arrived bo 0", "presence.left ana 0", "presence.arrived ana 5"]);
  });

  it("uses an actor's own walking speed before the world's", () => {
    const source = world({ extra: "actors: { ana: { walk_speed: 0.5 } }" });
    assert.ok(moves(source).includes("presence.arrived ana 14"));
  });

  it("walks a party at its slowest member's pace", () => {
    const source = world({ extra: "actors: { bo: { walk_speed: 0.7 } }", move: "{ action: move, agent: ana, with: [bo], to: shop }" });
    assert.deepEqual(moves(source).slice(2), ["presence.left ana 0", "presence.left bo 0", "presence.arrived ana 10", "presence.arrived bo 10"]);
  });

  it("lets a declared route for the pair win over the derived walk", () => {
    const declared = world({ extra: "routes: { slow: { from: home, to: shop, travel_ticks: 9 } }" });
    assert.ok(moves(declared).includes("presence.arrived ana 9"));
    const named = world({ extra: "routes: { lane: { from: home, to: shop, travel_ticks: 7 } }", move: "{ action: move, agent: ana, route: lane, to: shop }" });
    assert.ok(moves(named).includes("presence.arrived ana 7"));
  });

  it("derives nothing without a walking speed, so a move with no route stays put as before", () => {
    const source = world({ movement: "" });
    assert.deepEqual(moves(source), ["presence.arrived ana 0", "presence.arrived bo 0"]);
    assert.deepEqual(parseSimfileSource(source).warnings, ['rule "go" action move has no route from home to shop']);
    assert.deepEqual(parseSimfileSource(world()).warnings, []);
  });

  it("refuses place points and walking speeds it cannot use", () => {
    assert.throws(() => parseSimfileSource(world({ movement: "movement: { walk_speed: 0.2 }" })), /walk_speed|>=0.3/u);
    assert.throws(() => parseSimfileSource(world({ movement: "movement: { walk_speed: 3.5 }" })), /walk_speed|<=3/u);
    assert.throws(() => parseSimfileSource(world({ places: "{ home: { at: dor }, shop: {} }" })), /unknown point dor/u);
    const flat = `simfile_version: "0.1"\nname: flat\nclock: { seed: s, tick: 1s }\n`;
    assert.throws(() => parseSimfileSource(`${flat}places: { home: { at: 0 } }\n`), /place home has a point but the world has no map or navigation/u);
    assert.throws(() => parseSimfileSource(`${flat}movement: { walk_speed: 1.2 }\n`), /walk_speed derives walks from a map or navigation/u);
  });
});

// Worlds written before derived walking, run with today's engine, against digests recorded
// from the engine before it existed. Declaring no walking speed must change nothing.
describe("worlds without derived walking", () => {
  const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
  const read = (file: string) => readFile(path.join(root, file), "utf8");
  const digest = (source: string, files?: Record<string, string>) => {
    const { simfile } = parseSimfileSource(source, { files });
    const trace = runSimfileTrace(simfile, { runId: "old", seed: simfile.clock.seed, ticks: 80 });
    const hash = createHash("sha256");
    for (const record of [...trace.events, ...trace.samples]) hash.update(stableStringify(record) + "\n");
    return hash.digest("hex");
  };

  it("run byte-identical to the engine before derived walking", async () => {
    assert.equal(digest(await read("fixtures/maps/tram-street-raw/Simfile")),
      "c238e3c5137cdea993201031c8bc92266e139bc43319c8aab79eecf035b9c520");
    const town = { "./town.geojson": await read("examples/small-town/town.geojson") };
    assert.equal(digest(await read("fixtures/maps/small-town-routes/Simfile"), town),
      "843bd782ea4546e82ccaa38c53fcb9cc24754b4fe7f02e3133265d7fd120aa20");
  });
});

// One minute a tick, 1 m/s. Straight to work is 400 m (7 ticks); by the market 447 m (8); by the
// park 721 m (13); by the market and then the park 1168 m (20), so after the market the park costs
// twelve minutes more.
const WAYS = (goal = "", extra = "") => `simfile_version: "0.1"
name: waypoints
clock: { seed: way-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, work: { at: desk }, market: { at: stall }, park: { at: bench } }
presence: { ana: home, bo: home }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], desk: [400, 0], stall: [200, 100], bench: [200, -300] }
  ways: [door - desk, door - stall - desk, door - bench - desk]
routes:
  cart: { from: home, to: work, travel_ticks: 3, mode: cart }
${extra}
policies:
  seeker: { kind: goal_seeker, modes: { cart: 0 } }
actors:
  ana: { policy: agent, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] } }
  bo: { policy: seeker, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work${goal} }] }
`;
const goAct = (at_tick: number, input: QueuedGoAct["input"], act_id = `ana-${at_tick}`): QueuedGoAct =>
  ({ at_tick, act_id, action: "affordance:go", input, actor: "ana", principal_id: "agent:ana" });
const left = (events: readonly RuntimeTraceEvent[], actor: string) => events.find((event) => event.kind === "presence.left" && event.actor === actor)!.payload as { tick: number; through?: string[] };
const arrived = (events: readonly RuntimeTraceEvent[], actor: string) =>
  (events.filter((event) => event.kind === "presence.arrived" && event.actor === actor).at(-1)!.payload as { tick: number }).tick;

describe("waypoints", () => {
  it("passes required waypoints in order, and the walker is told as it passes each", () => {
    const world = createSimfileTraceSession(parseSimfileSource(WAYS()).simfile, { runId: "ways", seed: "way-1", ticks: 30 });
    world.ingestWorldActs([goAct(1, { to: "work", through: ["market", "park"] })]);
    const events: RuntimeTraceEvent[] = [];
    const path: number[][] = [];
    while (world.nextTick < world.ticks) {
      const step = world.step();
      events.push(...step.events);
      const walker = step.sample.transit.find((entry) => entry.agent === "ana");
      path.push(...(walker?.trail ?? (walker?.at ? [walker.at] : [])) as number[][]);
    }
    const reaches = (x: number, z: number) => path.findIndex((at) => Math.abs(at[0]! - x) < 1e-6 && Math.abs(at[2]! - z) < 1e-6);
    assert.ok(reaches(200, 100) >= 0 && reaches(200, 100) < reaches(200, -300), "it stands at the market's stall before the park's bench");
    assert.deepEqual(left(events, "ana").through, ["market", "park"]);
    assert.equal(arrived(events, "ana"), 21, "the market, then the park, then work: 20 ticks");
    const agenda = world.observe("ana", "sense:agenda");
    assert.ok(agenda.ok);
    const passed = (agenda.observation as AgendaObservation & { notices: Notice[] }).notices.filter((notice) => notice.kind === "here.passed");
    assert.deepEqual(passed.map((notice) => notice.place), ["market", "park"]);
  });

  it("skips a soft waypoint that costs more than its detour, and takes it otherwise", () => {
    const run = (detour: string) => runSimfileTrace(parseSimfileSource(WAYS(`, through: [market, { at: park, detour: ${detour} }]`)).simfile,
      { runId: "ways", seed: "way-1", ticks: 40 }).events;
    const skipped = run("11m"), taken = run("13m");
    assert.deepEqual([left(skipped, "bo").through, arrived(skipped, "bo") - left(skipped, "bo").tick], [["market"], 8]);
    assert.deepEqual([left(taken, "bo").through, arrived(taken, "bo") - left(taken, "bo").tick], [["market", "park"], 20]);
  });

  it("settles soft waypoints in order against the required ones", () => {
    const lengths: Record<string, number> = { "": 10, a: 14, b: 12, "a,b": 16, c: 30, "a,c": 31 };
    const via = (places: readonly string[]) => lengths[places.join()];
    assert.deepEqual(resolveThrough([{ at: "a", detour: "4s" }, "b"], 1, via), ["a", "b"], "a costs 4 beside b, within its detour");
    assert.deepEqual(resolveThrough([{ at: "a", detour: "3s" }, "b"], 1, via), ["b"]);
    assert.deepEqual(resolveThrough([{ at: "a", detour: "3s" }, { at: "c", detour: "1s" }], 1, via), [], "a costs 4 alone; c is not reached");
    assert.deepEqual(resolveThrough([{ at: "a", detour: "4s" }, { at: "c", detour: "17s" }], 1, via), ["a", "c"]);
  });

  it("refuses waypoints it cannot walk", () => {
    const world = createSimfileTraceSession(parseSimfileSource(WAYS()).simfile, { runId: "ways", seed: "way-1", ticks: 5 });
    const results = world.ingestWorldActs([goAct(1, { to: "work", through: ["moon"] }, "a"), goAct(1, { to: "work", route: "cart", through: ["park"] }, "b"),
      goAct(1, { to: "work", through: [] }, "c"), goAct(1, { to: "work", through: [{ at: "park" } as never] }, "d")]);
    assert.deepEqual(results.map((result) => result.code), ["unknown_place", "unknown_route", "invalid_input", "invalid_input"]);
    assert.throws(() => parseSimfileSource(WAYS(", through: [moon]")), /bo goal 0 passes unknown place moon/u);
  });

  it("lets a planner answer through waypoints, soft ones weighed on what it knows", () => {
    const planned = WAYS("", "instruments: { planner: { kind: route_planner, refresh: 5m } }")
      .replace("ana: { policy: agent, grants: { senses: [sense:agenda, sense:here]", "ana: { policy: agent, grants: { senses: [sense:agenda, sense:here, sense:instrument/planner]");
    const world = createSimfileTraceSession(parseSimfileSource(planned).simfile, { runId: "ways", seed: "way-1", ticks: 5 });
    world.step();
    const ask = (detour: string) => {
      const result = world.observe("ana", "sense:instrument/planner", undefined, { to: "work", through: ["market", { at: "park", detour }] });
      assert.ok(result.ok);
      const { legs, duration } = (result.observation as PlannerObservation).answer!;
      return [legs.map((leg) => [leg.way, leg.through]), duration / 60];
    };
    assert.deepEqual(ask("11m"), [[["walk", ["market"]]], 8]);
    assert.deepEqual(ask("13m"), [[["walk", ["market", "park"]]], 20]);
  });

  it("scores required waypoints in order from recorded movement for agents, policies and cohorts", () => {
    const withGoals = (goal: string, extra = "") => WAYS(goal, extra)
      .replace("ana: { policy: agent, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] } }",
        `ana: { policy: agent, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:30", give_up: 10m${goal} }] }`);
    const outcomes = (events: readonly RuntimeTraceEvent[], actor: string) =>
      events.filter((event) => event.kind.startsWith("goal.") && event.actor === actor).map((event) => event.kind);

    // An agent walking straight to work skips required waypoint `park` and misses the goal.
    const skipped = runSimfileTrace(parseSimfileSource(withGoals(", through: [park]")).simfile, {
      runId: "skip", seed: "way-1", ticks: 45, worldActs: [goAct(1, { to: "work" })]
    });
    assert.deepEqual(outcomes(skipped.events, "ana"), ["goal.missed"]);
    assert.deepEqual(outcomes(skipped.events, "bo"), ["goal.met"]);

    // Visiting required waypoints out of order does not meet the goal; visiting in order (one walk or multi-leg) does.
    const wrongOrder = runSimfileTrace(parseSimfileSource(withGoals(", through: [market, park]")).simfile, {
      runId: "wrong", seed: "way-1", ticks: 45, worldActs: [goAct(1, { to: "work", through: ["park", "market"] })]
    });
    assert.deepEqual(outcomes(wrongOrder.events, "ana"), ["goal.missed"]);

    const rightWalk = runSimfileTrace(parseSimfileSource(withGoals(", through: [market, park]")).simfile, {
      runId: "right", seed: "way-1", ticks: 45, worldActs: [goAct(1, { to: "work", through: ["market", "park"] })]
    });
    assert.deepEqual(outcomes(rightWalk.events, "ana"), ["goal.met"]);

    const multiLeg = runSimfileTrace(parseSimfileSource(withGoals(", through: [market, park]")).simfile, {
      runId: "legs", seed: "way-1", ticks: 45,
      worldActs: [goAct(1, { to: "market" }), goAct(10, { to: "park" }), goAct(20, { to: "work" })]
    });
    assert.deepEqual(outcomes(multiLeg.events, "ana"), ["goal.met"]);

    // Soft waypoint skipped by detour rule still meets the goal when required waypoints are visited.
    const soft = runSimfileTrace(parseSimfileSource(withGoals(", through: [market, { at: park, detour: 11m }]")).simfile, {
      runId: "soft", seed: "way-1", ticks: 45, worldActs: [goAct(1, { to: "work", through: ["market"] })]
    });
    assert.deepEqual(outcomes(soft.events, "ana"), ["goal.met"]);
    assert.deepEqual(outcomes(soft.events, "bo"), ["goal.met"]);

    // A rule moving a mechanical actor straight to work without visiting the required waypoint leaves the goal unmet until it walks through the park.
    const ruleSkip = WAYS(', by: "00:30", give_up: 30m, through: [park]',
      'rules:\n  shove: { fire: once, when: { event: clock.sync }, do: [{ action: move, agent: bo, route: cart, to: work }] }\n');
    const pushed = runSimfileTrace(parseSimfileSource(ruleSkip).simfile, { runId: "shove", seed: "way-1", ticks: 65 });
    const boEvents = pushed.events.filter((event) => event.actor === "bo" && /^(presence\.arrived|goal\.)/u.test(event.kind))
      .map((event) => `${event.kind}@${(event.payload as { tick: number }).tick}:${(event.payload as { place: string }).place}`);
    assert.ok(boEvents.includes("presence.arrived@3:work"), "cart reaches work at tick 3");
    assert.equal(boEvents.some((entry) => entry === "goal.met@3:work"), false, "arriving by cart without park cannot meet the goal");
    assert.ok(boEvents.some((entry) => entry.startsWith("goal.met@") && !entry.startsWith("goal.met@3:")), "goal is met only after walking through park");

    // Cohort members with required waypoints score them too.
    const cohortWorld = WAYS("",
      'cohorts:\n  walkers:\n    count: 2\n    policy: seeker\n    grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }\n    anchors: { origin: [home], dest: [work] }\n    goals: [{ at: dest, by: "00:30", through: [park] }]\n');
    const crowd = runSimfileTrace(parseSimfileSource(cohortWorld).simfile, { runId: "crowd", seed: "way-1", ticks: 45, tripDetail: "everyone" });
    assert.deepEqual(outcomes(crowd.events, "walkers.0"), ["goal.met"]);
    assert.deepEqual(outcomes(crowd.events, "walkers.1"), ["goal.met"]);
  });
});
