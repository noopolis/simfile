import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import type { AgendaObservation, HereObservation, Notice } from "./goal-types.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import { buildViewerPlanSamples } from "./viewer-plan.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

const REROUTE = readFileSync(new URL("../../fixtures/maps/reroute/Simfile", import.meta.url), "utf8");
const tickOf = (event: RuntimeTraceEvent) => (event.payload as { tick: number }).tick;
const go = (actor: string, at_tick: number, input: QueuedGoAct["input"]): QueuedGoAct =>
  ({ at_tick, act_id: `${actor}-${at_tick}`, action: "affordance:go", input, actor, principal_id: `agent:${actor}` });

// One minute a tick. A shuttle runs between a stop by the hub and work, two minutes at each stop
// and ten between them; a rider walks a minute to the stop.
const SHUTTLE = (capacity = "", actors = "") => `simfile_version: "0.1"
name: shuttle
clock: { seed: shuttle-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, hub: { at: hub-door }, work: { at: desk } }
presence: { a1: hub, a2: hub, pla: hub }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], hub-door: [0, 280], pa: [0, 300], pb: [3000, 300], desk: [3000, 0] }
  ways: [door - hub-door - pa - pb - desk, door - desk]
services:
  line: { mode: tram, ${capacity} stops: [{ id: a, at: pa, dwell_ticks: 2, travel_ticks: 10 }, { id: b, at: pb, dwell_ticks: 2, travel_ticks: 10 }] }
bodies: { t1: { at: pa, size: [10, 2, 2], service: { line: line, start: a } } }
routes:
  tram: { from: hub, to: work, travel_ticks: 14, ride: { line: line, board: a, alight: b, access_ticks: 1, exit_ticks: 5, access: { from: hub-door, to: pa } } }
policies:
  rider: { kind: goal_seeker, modes: { tram: 3 }, replan: true }
actors:
  a1: { policy: agent, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:45", late: 2m }] }
  a2: { policy: agent, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:45", late: 2m }] }
${actors}`;

describe("delays on the way", () => {
  it("makes a goal late when its rider misses the tram by a tick and waits for the next", () => {
    const { events } = runSimfileTrace(parseSimfileSource(SHUTTLE()).simfile, { runId: "late", seed: "shuttle-1", ticks: 80,
      worldActs: [go("a1", 25, { to: "work", route: "tram" }), go("a2", 26, { to: "work", route: "tram" })] });
    const of = (kind: string, actor: string) => events.filter((event) => event.kind === kind && event.actor === actor).map(tickOf);
    assert.deepEqual([of("service.boarded", "a1"), of("goal.met", "a1")], [[26], [41]], "at the stop at 26, the last tick the shuttle stands there");
    assert.deepEqual([of("service.boarded", "a2"), of("goal.late", "a2")], [[48], [65]], "a tick later it has gone: the next one comes at 48");
  });

  it("holds a rider whose vehicle comes full, and senses it, until one with room comes", () => {
    const world = createSimfileTraceSession(parseSimfileSource(SHUTTLE("capacity: 1,")).simfile, { runId: "full", seed: "shuttle-1", ticks: 60 });
    world.ingestWorldActs([go("a1", 3, { to: "work", route: "tram" }), go("a2", 3, { to: "work", route: "tram" })]);
    const holds: string[] = [];
    const events: RuntimeTraceEvent[] = [];
    while (world.nextTick < world.ticks) {
      events.push(...world.step().events);
      const here = world.observe("a2", "sense:here");
      assert.ok(here.ok);
      const hold = (here.observation as { travelling?: { hold?: string } }).travelling?.hold;
      if (hold && hold !== holds.at(-1)) holds.push(hold);
    }
    assert.deepEqual(holds, ["waiting", "full", "waiting"]);
    assert.deepEqual(events.filter((event) => event.kind === "service.boarded").map((event) => [event.actor, tickOf(event)]), [["a1", 24], ["a2", 48]]);
  });
});

describe("replanning on what an actor senses", () => {
  it("turns a walker held at a closure back, then sends it by another way, late", () => {
    const { events } = runSimfileTrace(parseSimfileSource(REROUTE).simfile, { runId: "reroute", seed: "reroute-1", ticks: 600 });
    const story = events.filter((event) => event.actor === "det" && tickOf(event) > 0 && /^(presence|goal)\./u.test(event.kind))
      .map((event) => `${tickOf(event)} ${event.kind} ${(event.payload as { place?: string; to?: string; route?: string }).place ?? (event.payload as { to: string }).to}`);
    assert.deepEqual(story, ["530 presence.left home", "536 presence.rerouted home", "541 presence.arrived home",
      "542 presence.left home", "567 presence.arrived work", "567 goal.late work"]);
    const rerouted = events.find((event) => event.kind === "presence.rerouted" && event.actor === "det")!;
    assert.deepEqual((rerouted.payload as { at: number[] }).at, [300, 0, 0, Math.round(Math.PI * 1e10) / 1e10], "it turns where it was held, at the bridge");
    assert.equal((events.find((event) => event.kind === "presence.left" && event.actor === "det" && tickOf(event) === 542)!.payload as { route: string }).route, "cart");
  });

  it("is told and replans alike, whether deterministic, stochastic or an agent", () => {
    const source = `${REROUTE}  agt:\n    policy: agent\n    grants: *walker\n    goals: [{ at: work, by: "09:00", late: 5m }]\n`
      .replace("presence: { det: home, sto: home }", "presence: { det: home, sto: home, agt: home }");
    const world = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "kinds", seed: "reroute-1", ticks: 600 });
    world.ingestWorldActs([go("agt", 530, { to: "work", route: "walk" })]);
    const events: RuntimeTraceEvent[] = [];
    let cursor = 0;
    const heldAt: Record<string, number> = {};
    while (world.nextTick < world.ticks) {
      const tick = world.nextTick;
      events.push(...world.step().events);
      for (const actor of ["det", "sto"]) {
        const here = world.observe(actor, "sense:here");
        if (here.ok && (here.observation as HereObservation & { travelling?: { hold?: string } }).travelling?.hold === "blocked") heldAt[actor] ??= tick;
      }
      // The agent reads its own notices, and acts on them as the policies do.
      const agenda = world.observe("agt", "sense:agenda", cursor);
      assert.ok(agenda.ok);
      const { notices, cursor: next } = agenda.observation as AgendaObservation & { notices: Notice[]; cursor: number };
      cursor = next;
      for (const notice of notices) {
        if (notice.kind === "here.held" && notice.hold === "blocked") {
          heldAt.agt = tick;
          world.ingestWorldActs([go("agt", world.nextTick, { to: "home", route: "walk", replan: true })]);
        }
        if (notice.kind === "here.arrived" && notice.place === "home") world.ingestWorldActs([go("agt", world.nextTick, { to: "work", route: "cart" })]);
      }
    }
    assert.deepEqual(heldAt, { det: 535, sto: 535, agt: 535 });
    const of = (kind: string) => ["det", "sto", "agt"].map((actor) => events.filter((event) => event.kind === kind && event.actor === actor).map(tickOf));
    assert.deepEqual(of("presence.rerouted"), [[536], [536], [536]]);
    assert.deepEqual(of("goal.late"), [[567], [567], [567]]);
    const agentTurn = events.find((event) => event.kind === "presence.rerouted" && event.actor === "agt")!;
    assert.equal(events.find((event) => event.event_id === agentTurn.cause_event_ids![0])!.kind, "world.act");
  });

  it("walks on from the stop when its vehicle comes full", () => {
    const pla = `  pla: { policy: rider, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:37" }] }`;
    const { events } = runSimfileTrace(parseSimfileSource(SHUTTLE("capacity: 1,", pla)).simfile, { runId: "full", seed: "shuttle-1", ticks: 120,
      worldActs: [go("a1", 3, { to: "work", route: "tram" })] });
    const mine = events.filter((event) => event.actor === "pla" && tickOf(event) > 0 && /^presence\./u.test(event.kind));
    assert.deepEqual(mine.map((event) => [event.kind, tickOf(event), (event.payload as { route?: string }).route]),
      [["presence.left", 23, "tram"], ["presence.rerouted", 25, "walk"], ["presence.arrived", mine[2] && tickOf(mine[2]), undefined]]);
    assert.deepEqual((mine[1]!.payload as { at: number[] }).at.slice(0, 3), [0, 0, 300], "from the stop where the full shuttle stood");
    assert.equal(events.some((event) => event.kind === "service.boarded" && event.actor === "pla"), false);
  });

  it("keeps an old world's course: without the opt-in nobody turns, and an agent's go mid-way is refused as before", () => {
    const old = REROUTE.replaceAll(", replan: true", "");
    const { events } = runSimfileTrace(parseSimfileSource(old).simfile, { runId: "reroute", seed: "reroute-1", ticks: 601 });
    assert.equal(events.some((event) => event.kind === "presence.rerouted"), false);
    assert.deepEqual(events.filter((event) => event.kind === "goal.missed").map((event) => event.actor), ["det", "sto"], "they wait at the bridge");
    const agent = `${old}  agt:\n    policy: agent\n    grants: *walker\n`.replace("presence: { det: home, sto: home }", "presence: { det: home, sto: home, agt: home }");
    const world = createSimfileTraceSession(parseSimfileSource(agent).simfile, { runId: "kinds", seed: "reroute-1", ticks: 540 });
    const results = world.ingestWorldActs([go("agt", 530, { to: "work", route: "walk" }), go("agt", 536, { to: "home", route: "walk" }),
      { ...go("agt", 537, { to: "home", route: "walk" }), act_id: "agt-x", input: { to: "home", route: "walk", replan: false as unknown as true } }]);
    assert.equal(results[2]!.code, "invalid_input");
    while (world.nextTick < world.ticks) world.step();
    assert.deepEqual(world.actResults.slice(0, 2).map((result) => result.code ?? "accepted"), ["accepted", "already_travelling"]);
  });

  it("cites the hold that turned it: the closure's event", () => {
    const { events } = runSimfileTrace(parseSimfileSource(REROUTE).simfile, { runId: "reroute", seed: "reroute-1", ticks: 540 });
    const closed = events.find((event) => event.kind === "navigation.closed")!;
    const turned = events.find((event) => event.kind === "presence.rerouted" && event.actor === "det")!;
    assert.equal((turned.payload as { hold: string }).hold, "blocked");
    assert.ok(turned.cause_event_ids!.includes(closed.event_id));
  });

  it("learns no habit from a trip changed on the way", () => {
    // Day 0 the shuttle comes full and pla walks; day 1 it rides again, trusting the shuttle as before.
    const pla = `  pla: { policy: rider, grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }, goals: [{ at: work, by: "00:37" }, { at: hub, not_before: "12:00" }] }`;
    const { events } = runSimfileTrace(parseSimfileSource(SHUTTLE("capacity: 1,", pla)).simfile, { runId: "full", seed: "shuttle-1", ticks: 1500,
      worldActs: [go("a1", 3, { to: "work", route: "tram" })] });
    const fromHub = events.filter((event) => event.kind === "presence.left" && event.actor === "pla" && (event.payload as { place: string }).place === "hub");
    assert.deepEqual(fromHub.map((event) => [tickOf(event), (event.payload as { route: string }).route]), [[23, "tram"], [1463, "tram"]]);
    assert.ok(events.some((event) => event.kind === "presence.rerouted" && event.actor === "pla" && tickOf(event) === 25));
  });

  it("refuses a go mid-way that is not a walk, and one from a traveller not on foot", () => {
    const { actResults } = runSimfileTrace(parseSimfileSource(SHUTTLE()).simfile, { runId: "mid", seed: "shuttle-1", ticks: 40,
      worldActs: [go("a1", 3, { to: "work", route: "tram" }), go("a1", 5, { to: "work", route: "tram", replan: true }), go("a1", 30, { to: "hub", route: "walk", replan: true })] });
    assert.deepEqual(actResults.map((result) => result.code ?? "accepted"), ["accepted", "already_travelling", "already_travelling"], "a rider aboard cannot walk away");
  });
});

describe("a replay of the reroute", () => {
  it("shows the walkers turn at the bridge and walk back before the cart takes them", () => {
    const simfile = parseSimfileSource(REROUTE).simfile;
    const trace = runSimfileTrace(simfile, { runId: "replay", seed: "reroute-1", ticks: 545 });
    const xs = buildViewerPlanSamples(simfile, trace)!.slice(529, 545).map((sample) => sample.walkers.find((walker) => walker.id === "det")?.at[0]);
    const out = xs.slice(0, 7), back = xs.slice(7, 12);
    assert.ok(out.every((x, i) => i === 0 || x! >= out[i - 1]!), `out toward the bridge: ${out.join()}`);
    assert.equal(Math.max(...(xs.filter((x) => x !== undefined) as number[])), 300, "no further than the bridge");
    assert.ok(back.every((x, i) => i === 0 || x! <= back[i - 1]!), `and back: ${back.join()}`);
  });
});
