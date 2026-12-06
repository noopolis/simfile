import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createSimfileTraceSession } from "./trace-session.js";
import { runSimfileTrace } from "./trace-run.js";
import { deriveNotices } from "./goal-senses.js";
import type { ActorObservations } from "./goal-types.js";
import type { QueuedGoAct, RuntimeTraceEvent } from "./types.js";

// One minute a tick; home to work is 600 m at 1 m/s, ten ticks. The goal opens at 23:00 and is
// due at 01:00 the next day, so every outcome lands after midnight.
const GRANTS = "grants: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }";
const NIGHT = `goals: [{ at: work, by: "01:00", not_before: "23:00", late: 5m, give_up: 1h }]`;
const world = (actors: string, policies = "punctual: { kind: goal_seeker, margin: 5m }") => `simfile_version: "0.1"
name: night-shift
clock: { seed: goals-1, tick: 1s, sim_per_tick: 1m }
places: { home: { at: door }, work: { at: desk } }
presence: { ana: home, bo: home, cy: home, dot: home }
movement: { walk_speed: 1 }
map:
  points: { door: [0, 0], desk: [600, 0] }
  ways: [door - desk]
policies:
${policies.split("\n").map((line) => `  ${line}`).join("\n")}
actors:
${actors.split("\n").map((line) => `  ${line}`).join("\n")}
`;
const go = (actor: string, at_tick: number, input: QueuedGoAct["input"] = { to: "work" }): QueuedGoAct =>
  ({ at_tick, act_id: `${actor}-${at_tick}`, action: "affordance:go", input, actor, principal_id: `agent:${actor}` });
const run = (source: string, ticks = 1600, worldActs: QueuedGoAct[] = []) =>
  runSimfileTrace(parseSimfileSource(source).simfile, { runId: "night", seed: "goals-1", ticks, worldActs });
const story = (events: readonly RuntimeTraceEvent[]) => events
  .filter((event) => event.kind.startsWith("goal.") || (event.kind.startsWith("presence.") && (event.payload as { tick: number }).tick > 0))
  .map((event) => `${event.kind} ${event.actor} ${(event.payload as { tick: number }).tick}`);

describe("goals across midnight", () => {
  const source = world([`ana: { policy: punctual, ${GRANTS}, ${NIGHT} }`, `bo: { policy: agent, ${GRANTS}, ${NIGHT} }`,
    `cy: { policy: agent, ${GRANTS}, ${NIGHT} }`].join("\n"));

  it("ends met, late and missed", () => {
    const trace = run(source, 1600, [go("bo", 1497)]);
    assert.deepEqual(story(trace.events), [
      "presence.left ana 1485", "presence.arrived ana 1495", "goal.met ana 1495",
      "presence.left bo 1497", "presence.arrived bo 1507", "goal.late bo 1507",
      "goal.missed cy 1560"
    ]);
    const late = trace.events.find((event) => event.kind === "goal.late")!;
    assert.deepEqual(late.payload, { goal: 0, day: 0, place: "work", tick: 1507, by: 90_000, arrived: 90_420, minutes_late: 7 });
    assert.equal(late.provenance, "mechanical");
    const act = trace.events.find((event) => event.kind === "world.act")!;
    assert.equal(act.provenance, "agentic");
    assert.deepEqual(trace.events.find((event) => event.kind === "presence.left" && event.actor === "bo")!.cause_event_ids, [act.event_id]);
  });

  it("leaves a silent agent where it is: no fallback, and its goal ends missed", () => {
    const trace = run(source);
    assert.equal(trace.events.some((event) => event.actor === "cy" && event.kind === "presence.left"), false);
    assert.equal(trace.events.filter((event) => event.kind === "goal.missed").map((event) => event.actor).join(), "bo,cy");
    assert.deepEqual(trace.samples.at(-1)!.occupancy.home, ["bo", "cy", "dot"]);
  });

  it("refuses go acts from actors that may not go, to unknown places, or on routes that do not get there", () => {
    const results = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "night", seed: "goals-1", ticks: 10 })
      .ingestWorldActs([go("ana", 1), go("dot", 1), go("bo", 1, { to: "moon" }), go("cy", 1, { to: "work", route: "lane" }), go("bo", 2)]);
    assert.deepEqual(results.map((result) => result.code ?? "accepted"), ["not_authorized", "not_authorized", "unknown_place", "unknown_route", "accepted"]);
  });
});

describe("one contract for every kind of actor", () => {
  const twins = [`det: { policy: punctual, ${GRANTS}, ${NIGHT} }`, `sto: { policy: jittery, ${GRANTS}, ${NIGHT} }`,
    `agt: { policy: agent, ${GRANTS}, ${NIGHT} }`].join("\n");
  const source = world(twins, "punctual: { kind: goal_seeker, margin: 5m }\njittery: { kind: goal_seeker, margin: { uniform: [5m, 5m] } }")
    .replace("presence: { ana: home, bo: home, cy: home, dot: home }", "presence: { det: home, sto: home, agt: home }");

  it("senses, notices and moves alike when deterministic, stochastic and agent actors are in one situation", () => {
    const session = createSimfileTraceSession(parseSimfileSource(source).simfile, { runId: "twins", seed: "goals-1", ticks: 1520 });
    session.ingestWorldActs([go("agt", 1485)]);
    const read = (actor: string): ActorObservations => {
      const agenda = session.observe(actor, "sense:agenda"), here = session.observe(actor, "sense:here");
      assert.ok(agenda.ok && here.ok);
      const { notices: _notices, cursor: _cursor, lost: _lost, ...plain } = agenda.observation as { notices?: unknown; cursor?: number; lost?: number };
      return { "sense:agenda": plain as ActorObservations["sense:agenda"], "sense:here": here.observation as ActorObservations["sense:here"] };
    };
    const agentNotices: unknown[] = [], derived: unknown[] = [];
    let cursor = 0;
    let before: ActorObservations = {};
    const events: RuntimeTraceEvent[] = [];
    while (session.nextTick < session.ticks) {
      events.push(...session.step().events);
      const [det, sto] = [read("det"), read("sto")];
      const agenda = session.observe("agt", "sense:agenda", cursor);
      assert.ok(agenda.ok);
      agentNotices.push(...(agenda.observation as { notices: unknown[] }).notices);
      cursor = (agenda.observation as { cursor: number }).cursor;
      const agt = read("agt");
      assert.deepEqual(sto, det);
      assert.deepEqual(agt, det);
      derived.push(...deriveNotices(before, det));
      before = det;
    }
    assert.deepEqual(agentNotices, derived);
    const again = session.observe("agt", "sense:agenda");
    assert.ok(again.ok);
    assert.deepEqual((again.observation as { notices: unknown[] }).notices, derived, "reading never consumes: another reader from the start sees them all");
    assert.ok(derived.length >= 5, "the twins were told of their goal, its opening, leaving, arriving and meeting it");
    assert.deepEqual(story(events).filter((line) => line.startsWith("presence.left")), ["presence.left agt 1485", "presence.left det 1485", "presence.left sto 1485"]);
  });

  it("refuses senses that are not granted, to policies and agents alike", () => {
    assert.throws(() => parseSimfileSource(world(`ana: { policy: punctual, grants: { senses: [sense:agenda], affordances: [affordance:go] }, ${NIGHT} }`)),
      /policy punctual reads sense:here, which actor ana is not granted/u);
    assert.throws(() => parseSimfileSource(world(`ana: { policy: punctual, grants: { senses: [sense:agenda, sense:here] }, ${NIGHT} }`)),
      /policy punctual acts by affordance:go, which actor ana is not granted/u);
    assert.throws(() => parseSimfileSource(world(`ana: { policy: agent, grants: { senses: [sense:weather] }, ${NIGHT} }`)), /holds sense:weather, a world-surface resource, but has no entity/u);
    const session = createSimfileTraceSession(parseSimfileSource(world(`bo: { policy: agent, grants: { senses: [sense:here] }, ${NIGHT} }`)).simfile,
      { runId: "night", seed: "goals-1", ticks: 2 });
    session.step();
    assert.deepEqual(session.observe("bo", "sense:agenda"), { ok: false, code: "not_granted" });
    assert.deepEqual(session.observe("bo", "sense:here"), { ok: true, observation: { place: "home" } });
    assert.deepEqual(session.observe("ana", "sense:here"), { ok: false, code: "unknown_actor" });
  });
});

describe("goal determinism", () => {
  const actors = [`ana: { policy: punctual, ${GRANTS}, ${NIGHT} }`, `bo: { policy: jittery, ${GRANTS}, ${NIGHT} }`,
    `cy: { policy: agent, ${GRANTS}, ${NIGHT} }`];
  const policies = ["punctual: { kind: goal_seeker, margin: 5m }", "jittery: { kind: goal_seeker, margin: { normal: [20m, 10m] } }"];
  const ledger = (source: string, seed = "goals-1") =>
    runSimfileTrace(parseSimfileSource(source).simfile, { runId: "night", seed, ticks: 3000, worldActs: [go("cy", 1490)] }).events.map(stableStringify);

  it("runs byte-identical whatever order actors, policies and grants are written in", () => {
    const base = ledger(world(actors.join("\n"), policies.join("\n")));
    const shuffled = world([actors[2]!, actors[0]!, actors[1]!].join("\n").replaceAll("[sense:agenda, sense:here]", "[sense:here, sense:agenda]"),
      [...policies].reverse().join("\n"));
    assert.deepEqual(ledger(shuffled), base);
  });

  it("draws a stochastic actor's margin per day from its seeded stream", () => {
    const source = world(actors.join("\n"), policies.join("\n"));
    const leaves = (seed: string) => runSimfileTrace(parseSimfileSource(source).simfile, { runId: "n", seed, ticks: 3000 }).events
      .filter((event) => event.kind === "presence.left" && event.actor === "bo").map((event) => (event.payload as { tick: number }).tick);
    const days = leaves("goals-1");
    assert.equal(days.length, 1, "bo walks once: it is at work when the next night's goal opens");
    assert.deepEqual(leaves("goals-1"), days);
    assert.notDeepEqual(leaves("goals-2"), days);
  });

  it("repeats daily on the kept days, each day with its own draw", () => {
    const commute = `goals: [{ at: work, by: "09:00", stay: 8h, days: { every: 7, on: [0, 1, 3] } }, { at: home, not_before: "17:00" }]`;
    const source = world(`bo: { policy: jittery, ${GRANTS}, ${commute} }`, policies.join("\n"));
    const trace = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "n", seed: "goals-1", ticks: 4 * 1440 });
    const left = trace.events.filter((event) => event.kind === "presence.left").map((event) => (event.payload as { tick: number }).tick);
    const toWork = left.filter((tick) => tick % 1440 < 12 * 60);
    assert.deepEqual(toWork.map((tick) => Math.floor(tick / 1440)), [0, 1, 3], "no commute on day 2");
    assert.equal(new Set(toWork.map((tick) => tick % 1440)).size, 3, "each day draws its own margin");
    assert.deepEqual(trace.events.filter((event) => event.kind.startsWith("goal.")).map((event) => event.kind),
      Array(7).fill("goal.met"), "work met on days 0, 1 and 3, home every evening, at once on day 2");
  });
});
