import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

// One minute a tick. door to desk is 600 m: the derived walk at 1 m/s takes 10 ticks, the
// declared walk `lane` 40 and the abstract `cart` 25. `shed` stands on a point no way reaches.
const GRANTS = "grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }";
const world = (actors: string, extra = "") => `simfile_version: "0.1"
name: ways
clock: { seed: ways-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, work: { at: desk }, shed: { at: shed } }
presence: { ana: home, bo: home, cy: home, eve: home }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], desk: [600, 0], shed: [900, 900], hut: [950, 900] }
  ways: [door - desk, shed - hut]
routes:
  lane: { from: home, to: work, travel_ticks: 40, walk: { from: door, to: desk } }
  cart: { from: home, to: work, travel_ticks: 25, mode: cart }
policies:
  punctual: { kind: goal_seeker }
${extra}
actors:
${actors.split("\n").map((line) => `  ${line}`).join("\n")}
`;
const go = (actor: string, at_tick: number, input: Record<string, unknown>, id = `${actor}-${at_tick}`): QueuedGoAct =>
  ({ at_tick, act_id: id, action: "affordance:go", input: input as QueuedGoAct["input"], actor, principal_id: `agent:${actor}` });
const ticksOf = (events: readonly RuntimeTraceEvent[], kind: string, actor: string) =>
  events.filter((event) => event.kind === kind && event.actor === actor).map((event) => (event.payload as { tick: number }).tick);

describe("the way a go names is the way travelled", () => {
  it("travels the derived walk its policy chose, not a declared walk, and learns under that way", () => {
    const source = world(`ana: { policy: punctual, ${GRANTS}, goals: [{ at: work, by: "09:00" }, { at: home, not_before: "17:00" }] }`);
    const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "w", seed: "ways-1", ticks: 2 * 1440 });
    const left = trace.events.filter((event) => event.kind === "presence.left" && (event.payload as { place: string }).place === "home");
    assert.deepEqual(left.map((event) => [(event.payload as { tick: number }).tick, (event.payload as { route?: string }).route]),
      [[530, "walk"], [1440 + 530, "walk"]], "leaves 10 ticks ahead each day, on the walk it chose");
    assert.deepEqual(ticksOf(trace.events, "goal.met", "ana").filter((tick) => tick % 1440 < 720), [540, 1440 + 540]);
  });

  it("lets an agent name the derived walk, a declared route, or a mode", () => {
    const agents = ["ana", "bo", "cy"].map((id) => `${id}: { policy: agent, ${GRANTS}, goals: [{ at: work, by: "09:00" }] }`).join("\n");
    const trace = runSimfileTrace(parseSimfileSource(world(agents)).simfile, { runId: "w", seed: "ways-1", ticks: 60,
      worldActs: [go("ana", 1, { to: "work", route: "walk" }), go("bo", 1, { to: "work", route: "lane" }), go("cy", 1, { to: "work", mode: "walk" })] });
    assert.deepEqual(["ana", "bo", "cy"].map((id) => ticksOf(trace.events, "presence.arrived", id).at(-1)), [11, 41, 41]);
  });
});

describe("go acts that cannot start", () => {
  const agents = ["ana", "bo", "cy"].map((id) => `${id}: { policy: agent, ${GRANTS}, goals: [{ at: work, by: "09:00" }] }`)
    .concat(`eve: { policy: agent, grants: { senses: [sense:agenda] }, goals: [{ at: work, by: "09:00" }] }`).join("\n");

  it("refuses unknown and reserved input keys, and actors without affordance:go", () => {
    const session = createSimfileTraceSession(parseSimfileSource(world(agents)).simfile, { runId: "w", seed: "ways-1", ticks: 10 });
    const results = session.ingestWorldActs([go("ana", 1, { to: "work", through: [{ at: "shed" }] }), go("bo", 1, { to: "work", lookup: "l-1" }),
      go("cy", 1, { to: "work", speed: 3 }), go("eve", 1, { to: "work" })]);
    assert.deepEqual(results.map((result) => result.code), ["invalid_input", "invalid_input", "invalid_input", "not_authorized"]);
  });

  it("refuses at its tick a go that cannot start, and ledgers no act for it", () => {
    const trace = runSimfileTrace(parseSimfileSource(world(agents)).simfile, { runId: "w", seed: "ways-1", ticks: 10, worldActs: [
      go("ana", 1, { to: "work" }), go("ana", 2, { to: "home" }), go("bo", 1, { to: "home" }),
      go("cy", 1, { to: "work", mode: "tram" }), go("cy", 2, { to: "shed" })] });
    assert.deepEqual(trace.actResults.map((result) => [result.act_id, result.code ?? "accepted"]), [
      ["ana-1", "accepted"], ["ana-2", "already_travelling"], ["bo-1", "already_there"], ["cy-1", "unknown_mode"], ["cy-2", "no_way"]]);
    assert.deepEqual(trace.events.filter((event) => event.kind === "world.act").map((event) => (event.payload as { act_id: string }).act_id), ["ana-1"]);
  });

  it("asks a policy again when its act is refused, and it takes another way", () => {
    const blocked = "bodies: { car: { place: home, at: door, size: [4, 2, 1.5] } }";
    const source = world(`ana: { policy: punctual, ${GRANTS}, goals: [{ at: work, by: "09:00" }] }`, blocked)
      .replace("  cart: { from: home, to: work, travel_ticks: 25, mode: cart }", "  car: { from: home, to: work, travel_ticks: 2, mode: car, clearance: { ana: { blocked: true } } }");
    const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "w", seed: "ways-1", ticks: 600 });
    assert.deepEqual(trace.events.filter((event) => event.kind === "presence.left").map((event) =>
      [(event.payload as { tick: number }).tick, (event.payload as { route?: string }).route]), [[539, "walk"]]);
    assert.deepEqual(ticksOf(trace.events, "goal.late", "ana"), [549]);
  });
});

describe("notices and habit", () => {
  it("tells an actor only of the senses it is granted", () => {
    const actors = `eve: { policy: agent, grants: { senses: [sense:agenda], affordances: [affordance:go] }, goals: [{ at: work, by: "09:00" }] }`;
    const session = createSimfileTraceSession(parseSimfileSource(world(actors)).simfile, { runId: "w", seed: "ways-1", ticks: 20 });
    session.ingestWorldActs([go("eve", 1, { to: "work", route: "walk" })]);
    while (session.nextTick < session.ticks) session.step();
    const agenda = session.observe("eve", "sense:agenda");
    assert.ok(agenda.ok);
    const kinds = (agenda.observation as { notices: { kind: string }[] }).notices.map((notice) => notice.kind);
    assert.deepEqual(kinds.filter((kind) => kind.startsWith("here.")), []);
    assert.ok(kinds.includes("goal.met"));
  });

  it("keeps notices for every reader and says how many a slow reader lost", () => {
    const actors = `eve: { policy: agent, ${GRANTS}, goals: [{ at: work, by: "00:05", give_up: 1m }] }`;
    const session = createSimfileTraceSession(parseSimfileSource(world(actors)).simfile, { runId: "w", seed: "ways-1", ticks: 200 * 1440 });
    for (let day = 0; day < 140; day += 1) for (let tick = 0; tick < 1440; tick += 1) session.step();
    const read = (since?: number) => {
      const agenda = session.observe("eve", "sense:agenda", since);
      assert.ok(agenda.ok);
      return agenda.observation as { notices: unknown[]; cursor: number; lost?: number };
    };
    const all = read();
    assert.equal(all.notices.length, 256);
    assert.ok(all.lost! > 0, "the log overflowed and says so");
    assert.deepEqual(read(all.cursor - 3).notices, all.notices.slice(-3));
    assert.equal(read(all.cursor).notices.length, 0);
    assert.equal(read().notices.length, 256, "reading never consumes");
  });

  it("leaves earlier the day after a trip took longer than its habit", () => {
    const actors = `ana: { policy: punctual, ${GRANTS}, goals: [{ at: work, by: "09:00" }, { at: home, not_before: "17:00" }] }`;
    // The far half of the way closes while ana is on the near half, so she waits at its start.
    const source = world(actors).replace("desk: [600, 0],", "mid: [300, 0], desk: [600, 0],")
      .replace("ways: [door - desk, shed - hut]", "ways: [door - mid, { chain: mid - desk, section: bridge }, shed - hut]")
      .replace("  lane: { from: home, to: work, travel_ticks: 40, walk: { from: door, to: desk } }\n", "")
      // With no other way to work, she waits at the closure instead of turning back.
      .replace("routes:\n  cart: { from: home, to: work, travel_ticks: 25, mode: cart }\n", "routes: {}\n")
      .replace("presence:", "navigation: { changes: [{ tick: 535, section: bridge, closed: true }, { tick: 555, section: bridge, closed: false }] }\npresence:");
    const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "w", seed: "ways-1", ticks: 2 * 1440 });
    const morning = trace.events.filter((event) => event.kind === "presence.left" && (event.payload as { place: string }).place === "home")
      .map((event) => (event.payload as { tick: number }).tick % 1440);
    assert.equal(morning[0], 530);
    assert.ok(morning[1]! < 530, `day 1 leaves earlier, at ${morning[1]}`);
  });
});
