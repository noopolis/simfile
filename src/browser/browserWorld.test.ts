import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import type { QueuedWorldAct, RuntimeTraceEvent, RuntimeVariableSample, WorldActResult } from "../runtime/types.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type BrowserWorldSession } from "./browserWorld.js";
import { actsByTick, WALK_ACTS, WALK_SOURCE, WALK_TICKS, walkAct } from "./browserWorld.test-helper.js";

interface Walked {
  events: RuntimeTraceEvent[];
  samples: RuntimeVariableSample[];
  actResults: WorldActResult[];
}

const walk = (session: BrowserWorldSession, acts: readonly QueuedWorldAct[] = []): Walked => {
  const grouped = actsByTick(acts);
  const walked: Walked = { events: [], samples: [], actResults: [] };
  while (!session.done) {
    const step = session.step(grouped.get(session.tick));
    walked.events.push(...step.events);
    walked.samples.push(step.sample);
    walked.actResults.push(...step.actResults);
  }
  walked.events.push(...session.finish());
  return walked;
};

const fixtureSource = (name: string): Promise<string> =>
  readFile(new URL(`../../fixtures/e2e/${name}/Simfile`, import.meta.url), "utf8");

const assertParity = (source: string, options: { runId: string; seed: string; ticks: number }, acts: readonly QueuedWorldAct[] = []): Walked => {
  const native = runSimfileTrace(parseSimfileSource(source).simfile, { ...options, worldActs: acts });
  const walked = walk(createBrowserWorld(source, options), acts);
  assert.deepEqual(walked.events.map(stableStringify), native.events.map(stableStringify));
  assert.deepEqual(walked.samples.map(stableStringify), native.samples.map(stableStringify));
  assert.equal(stableStringify(walked.samples.at(-1)?.variables ?? {}), stableStringify(options.ticks > 0 ? native.variables : {}));
  return walked;
};

describe("browser world parity with the native batch trace", () => {
  it("steps an authored seeded walk to the exact native events and samples", () => {
    const walked = assertParity(WALK_SOURCE, { runId: "walk", seed: "seeded-walk", ticks: WALK_TICKS });
    const kinds = new Set(walked.events.map((event) => event.kind));
    for (const kind of ["clock.sync", "presence.arrived", "presence.left", "rule.fired", "world.message"]) {
      assert.ok(kinds.has(kind), `walk fixture must exercise ${kind}`);
    }
    assert.ok(walked.samples.some((sample) => sample.transit.length > 0), "walk fixture must exercise transit");
    assert.deepEqual(walked.samples.at(-1)?.occupancy, { archive: ["bo"], desk: [], roof: ["ada"] });
    assert.deepEqual(new Set(walked.samples.map((sample) => sample.phase)), new Set(["early", "late"]));
  });

  it("matches native act application, refusal, and marker minting on the same ingress order", () => {
    const options = { runId: "walk-acts", seed: "seeded-walk", ticks: WALK_TICKS };
    const walked = assertParity(WALK_SOURCE, options, WALK_ACTS);
    const native = runSimfileTrace(parseSimfileSource(WALK_SOURCE).simfile, { ...options, worldActs: WALK_ACTS });
    assert.deepEqual(walked.actResults, native.actResults);
    assert.deepEqual(walked.actResults.map((result) => result.code ?? "accepted"),
      ["accepted", "not_authorized", "accepted", "out_of_range", "duplicate", "accepted"]);
    assert.ok(walked.events.some((event) => event.kind === "world.act"));
    assert.ok(walked.events.some((event) => event.kind === "marker.seen"));
  });

  it("matches native output for the recorded office and incident fixtures", async () => {
    const office = await fixtureSource("office-world-v0");
    const officeWalk = assertParity(office, { runId: "office", seed: "office-v0-seed", ticks: 150 });
    assert.ok(officeWalk.events.some((event) => event.kind === "marker.seen"));

    const incident = await fixtureSource("incident-routing-v0");
    assertParity(incident, { runId: "incident", seed: "incident-routing-b58", ticks: 8 }, [
      { at_tick: 2, act_id: "route", action: "variable:set", variable: "submitted_route", value: 3, actor: "lead", principal_id: "agent:lead" }
    ]);
  });

  it("draws deterministically from the seed and defaults to the Simfile clock seed", () => {
    const defaulted = createBrowserWorld(WALK_SOURCE, { runId: "walk", ticks: WALK_TICKS });
    assert.equal(defaulted.seed, "seeded-walk");
    const first = walk(defaulted);
    const explicit = walk(createBrowserWorld(WALK_SOURCE, { runId: "walk", seed: "seeded-walk", ticks: WALK_TICKS }));
    const other = walk(createBrowserWorld(WALK_SOURCE, { runId: "walk", seed: "another-seed", ticks: WALK_TICKS }));
    assert.deepEqual(first, explicit);
    assert.notDeepEqual(first.samples.map((sample) => sample.variables.drift), other.samples.map((sample) => sample.variables.drift));
  });
});

describe("browser world session", () => {
  it("advances exactly one tick per call and closes at the bound", () => {
    const session = createBrowserWorld(WALK_SOURCE, { runId: "walk", ticks: 3 });
    assert.throws(() => session.finish(), /run still open: 3 ticks/);
    for (let tick = 0; tick < 3; tick += 1) {
      assert.equal(session.tick, tick);
      const step = session.step();
      assert.equal(step.sample.tick, tick);
      assert.equal(step.sample.sim_time, tick * 1800);
      assert.equal(step.events.filter((event) => event.kind === "clock.sync").length, 1);
    }
    assert.equal(session.done, true);
    assert.throws(() => session.step(), /run closed: all 3 ticks/);
    assert.throws(() => session.step([walkAct()]), /run closed/);
    assert.deepEqual(session.finish(), session.finish());
  });

  it("starts every fresh session from the authored initial world", () => {
    const first = createBrowserWorld(WALK_SOURCE, { runId: "walk", ticks: WALK_TICKS });
    first.step([walkAct({ act_id: "only-once", value: 9 })]);
    const walkedFirst = walk(first);
    assert.ok(walkedFirst.samples.every((sample) => sample.variables.signal === 9));

    const fresh = createBrowserWorld(WALK_SOURCE, { runId: "walk", ticks: WALK_TICKS });
    const opening = fresh.step([walkAct({ act_id: "only-once", value: 2 })]);
    assert.equal(opening.actResults[0]?.accepted, true, "a fresh session must not remember earlier act ids");
    assert.equal(opening.sample.tick, 0);
    assert.equal(opening.sample.variables.signal, 2);
    assert.equal(opening.events[0]?.event_id, "simfile:walk:1");
    assert.deepEqual(opening.sample.occupancy, { archive: [], desk: ["ada"], roof: ["bo"] });
    const walkedFresh = walk(fresh);
    assert.equal(walkedFresh.events.filter((event) => event.kind === "rule.fired" && event.actor === "ada-leaves").length, 1);
  });

  it("returns samples the caller cannot use to mutate the world", () => {
    const session = createBrowserWorld(WALK_SOURCE, { runId: "walk", ticks: 3 });
    const tampered = session.step();
    tampered.sample.variables.elapsed = 99;
    tampered.sample.occupancy.roof?.push("mallory");
    const next = session.step();
    assert.equal(next.sample.variables.elapsed, 2);
    assert.deepEqual(next.sample.occupancy.roof, ["bo"]);
  });

  it("returns independent frozen planner observations in the browser without altering later answers or replay bytes", async () => {
    const source = await readFile(new URL("../../fixtures/maps/closure-day/Simfile", import.meta.url), "utf8");
    const run = (tamper: boolean) => {
      const world = createBrowserWorld(source, { runId: "plan", seed: "closure-day-1", ticks: 560 });
      const events: string[] = [];
      while (!world.done) {
        events.push(...world.step().events.map(stableStringify));
        if (world.tick === 1) {
          const first = world.observe("pla", "sense:instrument/planner", undefined, { to: "work", arrive_by: 32_400, mode: "walk" });
          assert.ok(first.ok);
          const obs = first.observation as { answer: { duration: number; legs: { depart: number }[] }; closed: string[] };
          assert.equal(obs.answer.duration, 600);
          if (tamper) {
            assert.throws(() => { obs.answer.duration = 98_765; }, TypeError);
            assert.throws(() => { obs.answer.legs[0]!.depart = 0; }, TypeError);
            assert.throws(() => { obs.closed.push("bridge"); }, TypeError);
          }
          const again = world.observe("pla", "sense:instrument/planner", undefined, { to: "work", arrive_by: 32_400, mode: "walk" });
          assert.ok(again.ok);
          assert.notEqual(again.observation, first.observation);
          assert.equal((again.observation as { answer: { duration: number } }).answer.duration, 600);
        }
      }
      return events;
    };
    assert.deepEqual(run(true), run(false));
  });
});

describe("group member observations", () => {
  const source = `simfile_version: "0.2"
name: morning
clock: { seed: morning, tick: 1s, sim_per_tick: 15s }
places:
  home: { at: home }
  market: { at: shop }
map:
  points: { home: [0, 0], shop: [180, 0] }
  ways: [home - shop]
navigation: { foot_spacing: 0.65, flow_groups: true }
movement: { walk_speed: 1.4 }
policies:
  walker: { kind: goal_seeker, margin: 0s, modes: { walk: 1 } }
access:
  pedestrian: { senses: [sense:agenda, sense:here], affordances: [affordance:go] }
cohorts:
  retail:
    count: 8
    access: pedestrian
    policy: walker
    start: house
    anchors: { house: [home], job: [market] }
    goals: [{ at: job, by: "00:05", stay: 8h }]
`;
  const options = { runId: "morning", seed: "repeat", ticks: 28 };
  it("unseen steps preserve every event, count, landing and resumed step for ten seeds", () => {
    for (let i = 0; i < 10; i++) {
      const open = () => createBrowserWorld(source, { ...options, seed: String(i), flowDetail: "v1" });
      const full = open(), jump = open();
      while (!full.done) {
        const expected = full.step();
        const hidden = full.tick < 16 || (full.tick > 17 && full.tick < 27);
        const actual = jump.step([], hidden ? "summary" : "full");
        if (!hidden) assert.deepEqual(actual, expected);
        else {
          assert.equal(actual.sample.crowd?.detail, undefined);
          assert.deepEqual(actual.events, expected.events);
          assert.deepEqual(actual.sample.variables, expected.sample.variables);
          assert.deepEqual(actual.sample.crowd?.at, expected.sample.crowd?.at);
          assert.equal(actual.sample.crowd?.travelling, expected.sample.crowd?.travelling);
        }
      }
      assert.deepEqual(jump.finish(), full.finish());
    }
  });
  it("only enriches opted-in samples and captures intermediate positions at their own ticks", () => {
    const bare = createBrowserWorld(source, options);
    const open = () => createBrowserWorld(source, { ...options, flowDetail: "v1" });
    const full = open(), replay = open();
    const snapshots = [];
    while (!bare.done) {
      const expected = bare.step(), actual = full.step();
      assert.equal(expected.sample.crowd?.detail, undefined);
      assert.deepEqual(actual.events, expected.events);
      assert.deepEqual(actual, replay.step());
      const detail = actual.sample.crowd!.detail!;
      assert.equal(detail.version, 1);
      snapshots.push(detail);
    }
    assert.ok(snapshots.some(frame => frame.walks.length));
    const jump = open().seek(options.ticks, { sampleEvery: 1, fidelity: "full" });
    assert.deepEqual(jump.samples?.map(sample => sample.crowd?.detail), snapshots);
    assert.deepEqual(jump.sample.crowd?.detail, snapshots.at(-1));
  });
});
