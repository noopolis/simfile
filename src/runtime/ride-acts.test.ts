import assert from "node:assert/strict";
import test from "node:test";

import { createBrowserWorld, type BrowserWorldSession, type BrowserWorldStep } from "../browser/index.js";
import type { BodySpec, ClearanceCourse } from "../schema/movement.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { QueuedBoardAct, QueuedLeaveAct, QueuedWorldAct, TransitSample } from "./types.js";

// A ring line with four stops, two minutes between stops and one minute at each. Home boards at
// east; west serves work and south serves the park. No rule moves anyone: only agents act.
const size: BodySpec["size"] = [2, 1, 1];
const fixture = (capacity?: number) => {
  const stops = ["north", "east", "south", "west"].map((id, i) => {
    const path: ClearanceCourse = Array.from({ length: 5 }, (_, j) => {
      const angle = (i + j / 4) * Math.PI / 2;
      return [j / 4, 9 * Math.cos(angle), 0, 9 * Math.sin(angle), angle + Math.PI / 2];
    });
    return { id, path, dwell_ticks: 1, travel_ticks: 2 };
  });
  const grants = { senses: ["sense:agenda"], affordances: ["affordance:go", "affordance:board", "affordance:leave"] };
  return {
    simfile_version: "0.1", name: "ride-acts", clock: { tick: "1m", seed: "ride" },
    places: { home: {}, work: {}, park: {} }, presence: { ana: "home", bo: "home", cy: "home" },
    services: { ring: { mode: "bus", stops, ...(capacity === undefined ? {} : { capacity }) } },
    bodies: { coach: { service: { line: "ring", start: "north" }, size, at: stops[0]!.path[0]!.slice(1) } },
    routes: {
      commute: { from: "home", to: "work", direction: "bidirectional", travel_ticks: 1, ride: { line: "ring", board: "east", alight: "west", access_ticks: 0, exit_ticks: 1 } },
      outing: { from: "home", to: "park", direction: "one_way", travel_ticks: 1, ride: { line: "ring", board: "east", alight: "south", access_ticks: 0, exit_ticks: 1 } }
    },
    actors: {
      ana: { policy: "agent", grants, goals: [{ at: "work", by: "23:00" }] },
      bo: { policy: "agent", grants, goals: [{ at: "work", by: "23:00" }] },
      cy: { policy: "agent", grants: { senses: ["sense:agenda"], affordances: ["affordance:go"] }, goals: [{ at: "work", by: "23:00" }] }
    }
  };
};

const board = (world: BrowserWorldSession, actor: string, input: QueuedBoardAct["input"]): QueuedBoardAct =>
  ({ at_tick: world.tick, act_id: `${actor}-board-${world.tick}`, action: "affordance:board", input, actor, principal_id: `agent:${actor}` });
const leave = (world: BrowserWorldSession, actor: string, input: QueuedLeaveAct["input"] = {}): QueuedLeaveAct =>
  ({ at_tick: world.tick, act_id: `${actor}-leave-${world.tick}`, action: "affordance:leave", input, actor, principal_id: `agent:${actor}` });
const leg = (step: BrowserWorldStep, actor: string): TransitSample | undefined => step.sample.transit.find((entry) => entry.agent === actor);
const coach = (step: BrowserWorldStep) => step.sample.bodies!.find((body) => body.id === "coach")!;
const until = (world: BrowserWorldSession, done: (step: BrowserWorldStep) => boolean, acts: (world: BrowserWorldSession) => QueuedWorldAct[] = () => []) => {
  for (;;) {
    const step = world.step(acts(world));
    if (done(step)) return step;
  }
};

test("an agent boards a chosen line, rides past every stop on an open ride, and leaves early at a stop", () => {
  const world = createBrowserWorld(JSON.stringify(fixture()), { runId: "ride", seed: "ride", ticks: 60 });
  const boarded = world.step([board(world, "ana", { line: "ring" })]);
  assert.deepEqual(boarded.actResults.map((result) => result.accepted), [true]);
  assert.equal(leg(boarded, "ana")?.service, "ring");
  assert.equal(leg(boarded, "ana")?.board, "east");
  assert.equal(leg(boarded, "ana")?.alight, undefined, "an open ride has no alight stop");
  const left = boarded.events.find((event) => event.kind === "presence.left" && event.actor === "ana")!;
  assert.equal((left.payload as { alight?: string }).alight, undefined);
  until(world, (step) => leg(step, "ana")?.stage === "riding");
  // It stays aboard at west, which serves work: only a leave ends an open ride.
  until(world, (step) => coach(step).stop === "west");
  const past = until(world, (step) => coach(step).stop === "south");
  assert.equal(leg(past, "ana")?.stage, "riding");
  const left2 = world.step([leave(world, "ana")]);
  assert.deepEqual(left2.actResults.map((result) => [result.accepted, result.code]), [[true, undefined]]);
  const off = until(world, (step) => step.events.some((event) => event.kind === "service.alighted" && event.actor === "ana"));
  assert.equal(off.events.find((event) => event.kind === "service.alighted" && event.actor === "ana")!.scope, "south");
  assert.equal(coach(off).passengers?.includes("ana"), false);
  const arrived = until(world, (step) => step.sample.occupancy.park?.includes("ana") ?? false);
  assert.ok(arrived.events.some((event) => event.kind === "presence.arrived" && event.actor === "ana" && event.target === "park"));
});

test("leaving works only while the body stands at a stop, and only for a rider", () => {
  const world = createBrowserWorld(JSON.stringify(fixture()), { runId: "ride", seed: "ride", ticks: 60 });
  const early = world.step([leave(world, "ana")]);
  assert.equal(early.actResults[0]!.code, "not_aboard");
  world.step([board(world, "ana", { line: "ring" })]);
  until(world, (step) => leg(step, "ana")?.stage === "riding");
  const moving = until(world, (step) => coach(step).stop === undefined);
  assert.equal(leg(moving, "ana")?.stage, "riding");
  assert.equal(world.step([leave(world, "ana")]).actResults[0]!.code, "not_stopped");
});

test("a planned ride can be left early: a go that rides to work gets off at south for the park", () => {
  const world = createBrowserWorld(JSON.stringify(fixture()), { runId: "ride", seed: "ride", ticks: 60 });
  world.step([{ at_tick: 0, act_id: "ana-go", action: "affordance:go", input: { to: "work", route: "commute" }, actor: "ana", principal_id: "agent:ana" }]);
  until(world, (step) => leg(step, "ana")?.stage === "riding" && coach(step).stop === "south");
  assert.equal(world.step([leave(world, "ana", { to: "park" })]).actResults[0]!.code, undefined);
  const arrived = until(world, (step) => step.events.some((event) => event.kind === "presence.arrived" && event.actor === "ana"));
  assert.equal(arrived.events.find((event) => event.kind === "presence.arrived" && event.actor === "ana")!.target, "park");
});

test("capacity: a full body standing at the stop refuses a boarding", () => {
  const world = createBrowserWorld(JSON.stringify(fixture(1)), { runId: "ride", seed: "ride", ticks: 60 });
  world.step([board(world, "ana", { line: "ring" })]);
  const atEast = until(world, (step) => coach(step).stop === "east" && leg(step, "ana")?.stage === "riding");
  assert.deepEqual(coach(atEast).passengers, ["ana"]);
  const refused = world.step([board(world, "bo", { line: "ring" })]);
  assert.equal(refused.actResults[0]!.code, "full");
  assert.equal(leg(refused, "bo"), undefined, "bo stays at home");
});

test("board and leave are checked like any act: grants, line, stop and keys", () => {
  const session = createSimfileTraceSession(parseSimfileSource(JSON.stringify(fixture())).simfile, { runId: "w", seed: "ride", ticks: 10 });
  const act = (actor: string, action: "affordance:board" | "affordance:leave", input: Record<string, unknown>, id: string) =>
    ({ at_tick: 1, act_id: id, action, input, actor, principal_id: `agent:${actor}` }) as QueuedWorldAct;
  const results = session.ingestWorldActs([
    act("cy", "affordance:board", { line: "ring" }, "a"),
    act("ana", "affordance:board", { line: "tram" }, "b"),
    act("ana", "affordance:board", { line: "ring", stop: "harbour" }, "c"),
    act("ana", "affordance:board", { line: "ring", seat: 2 }, "d"),
    act("ana", "affordance:leave", { to: "moon" }, "e"),
    act("bo", "affordance:board", { line: "ring", stop: "east" }, "f")
  ]);
  assert.deepEqual(results.map((result) => result.code), ["not_authorized", "unknown_line", "unknown_stop", "invalid_input", "unknown_place", undefined]);
  assert.throws(() => session.ingestWorldActs([act("ana", "affordance:board", {}, "g")]), /non-empty line/u);
});

test("no stop serves the place: boarding has no way", () => {
  const source = fixture();
  Object.assign(source.presence, { ana: "park" });
  const world = createBrowserWorld(JSON.stringify(source), { runId: "ride", seed: "ride", ticks: 5 });
  assert.equal(world.step([board(world, "ana", { line: "ring" })]).actResults[0]!.code, "no_way");
});
