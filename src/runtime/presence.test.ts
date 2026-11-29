import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { buildViewerSpatialSamples } from "./viewer-spatial.js";

const simfile = parseSimfileSource(`
simfile_version: "0.1"
name: presence-runtime-world
clock:
  seed: presence-runtime
  tick: 1m
places:
  atrium:
    label: Shared Atrium
  plaza:
    kind: square
  vacant: {}
presence:
  zeta: plaza
  alpha: atrium
`, { path: "Simfile.yaml" }).simfile;

describe("runtime presence", () => {
  it("emits canonical arrival events at tick zero", () => {
    const trace = runSimfileTrace(simfile, {
      runId: "presence-run",
      seed: "presence-runtime",
      ticks: 2
    });
    const arrivals = trace.events.filter((event) => event.kind === "presence.arrived");

    assert.equal(arrivals.length, 2);
    assert.deepEqual(arrivals.map((event) => event.payload), [
      { agent: "alpha", place: "atrium", tick: 0 },
      { agent: "zeta", place: "plaza", tick: 0 }
    ]);
    assert.deepEqual(arrivals.map((event) => ({
      actor: event.actor,
      target: event.target,
      scope: event.scope,
      stream: event.emitter?.stream_id,
      causes: event.cause_event_ids
    })), [
      {
        actor: "alpha",
        target: "atrium",
        scope: "atrium",
        stream: "world",
        causes: ["simfile:presence-run:1"]
      },
      {
        actor: "zeta",
        target: "plaza",
        scope: "plaza",
        stream: "world",
        causes: ["simfile:presence-run:1"]
      }
    ]);
  });

  it("exposes stable occupancy for every place on every tick sample", () => {
    const trace = runSimfileTrace(simfile, {
      runId: "occupancy-run",
      seed: "presence-runtime",
      ticks: 2
    });

    assert.deepEqual(trace.samples.map((sample) => sample.occupancy), [
      { atrium: ["alpha"], plaza: ["zeta"], vacant: [] },
      { atrium: ["alpha"], plaza: ["zeta"], vacant: [] }
    ]);
  });

  it("moves through frozen transit and arrives after exactly travel_ticks", () => {
    const movement = parseSimfileSource(`
simfile_version: "0.1"
name: timed-movement-world
clock:
  seed: timed-movement
  tick: 1m
places:
  origin: {}
  destination: {}
routes:
  passage:
    from: origin
    to: destination
    travel_ticks: 3
presence:
  alpha: origin
variables:
  elapsed:
    scope: global
    initial: 0
    range: 0..10
generators:
  advance:
    kind: deterministic
    variable: elapsed
    delta: 1
rules:
  depart:
    fire: once
    when: { variable: elapsed, above: 0.5 }
    do:
      - { action: move, agent: alpha, to: destination }
  retry-while-moving:
    fire: once
    when: { variable: elapsed, above: 1.5 }
    do:
      - { action: move, agent: alpha, to: destination }
      - { action: moltnet:dm, to: "agent:alpha", content: "should be ignored" }
`, { path: "Simfile.yaml" }).simfile;

    const trace = runSimfileTrace(movement, {
      runId: "timed-movement-run",
      seed: "timed-movement",
      ticks: 5
    });
    const left = trace.events.filter((event) => event.kind === "presence.left");
    const arrived = trace.events.filter((event) => event.kind === "presence.arrived");

    assert.deepEqual(left.map((event) => event.payload), [
      { agent: "alpha", place: "origin", tick: 0 }
    ]);
    assert.deepEqual(arrived.map((event) => event.payload), [
      { agent: "alpha", place: "origin", tick: 0 },
      { agent: "alpha", place: "destination", tick: 3 }
    ]);
    assert.deepEqual(trace.samples.map((sample) => sample.occupancy), [
      { destination: [], origin: [] },
      { destination: [], origin: [] },
      { destination: [], origin: [] },
      { destination: ["alpha"], origin: [] },
      { destination: ["alpha"], origin: [] }
    ]);
    assert.deepEqual(trace.samples.map((sample) => sample.transit), [
      [{ agent: "alpha", from: "origin", to: "destination", ticksRemaining: 3 }],
      [{ agent: "alpha", from: "origin", to: "destination", ticksRemaining: 2 }],
      [{ agent: "alpha", from: "origin", to: "destination", ticksRemaining: 1 }],
      [],
      []
    ]);
    assert.equal(trace.events.filter((event) => event.kind === "world.dm").length, 0);
    assert.equal(trace.events.some((event) => event.kind === "rule.fired"
      && (event.payload as Record<string, unknown>).rule === "retry-while-moving"), true);
  });
});

it("uses the selected commute between shared places", () => {
  const source = {
    simfile_version: "0.1", name: "commute", clock: { seed: "commute", tick: "1m" },
    places: { home: {}, office: {} }, presence: { ada: "home", lou: "home" },
    routes: { bus: { from: "home", to: "office", travel_ticks: 3, mode: "bus" }, bike: { from: "home", to: "office", travel_ticks: 2, mode: "bicycle" } },
    rules: { commute: { fire: "once", when: { event: "presence.arrived", actor: "ada", target: "home" },
      do: [{ action: "move", agent: "ada", to: "office", route: "bus" }, { action: "move", agent: "lou", to: "office", route: "bike" }] } }
  };
  const run = (doc: typeof source) => runSimfileTrace(parseSimfileSource(JSON.stringify(doc), { path: "Simfile" }).simfile,
    { runId: "commute", seed: "commute", ticks: 4 });
  assert.deepEqual(run(source).samples.map(s => s.occupancy.office), [[], [], ["lou"], ["ada", "lou"]]);
  source.routes.bus.travel_ticks = 2;
  const trace = run(source);
  assert.deepEqual(trace.samples[0]?.transit.map(t => [t.agent, t.route, t.mode, t.ticksRemaining]), [
    ["ada", "bus", "bus", 2], ["lou", "bike", "bicycle", 2]
  ]);
  const simfile = parseSimfileSource(JSON.stringify(source), { path: "Simfile" }).simfile;
  assert.deepEqual(buildViewerSpatialSamples(simfile, trace)[0]?.transit.map(t => t.path_id), ["bus", "bike"]);
  assert.deepEqual(trace.events.filter(e => e.kind === "presence.left").map(e => e.payload), [
    { agent: "ada", place: "home", tick: 0, route: "bus", mode: "bus" },
    { agent: "lou", place: "home", tick: 0, route: "bike", mode: "bicycle" }
  ]);
  source.rules.commute.do[0].route = "missing";
  assert.throws(() => run(source), /cannot reach office on route missing/);
});

it("boards all companions from the same stop or leaves every rider in place", () => {
  const travel = (start: string, moveFirst = false) => {
    const accompany = { action: "move", agent: "parent", with: ["child"], to: "school", route: "car" };
    const solo = { action: "move", agent: "child", to: "park", route: "walk" };
    const doc = {
      simfile_version: "0.1", name: "companions", clock: { seed: "family", tick: "1m" },
      places: { home: {}, school: {}, park: {} }, presence: { parent: "home", child: start },
      routes: {
        car: { from: "home", to: "school", mode: "car", travel_ticks: 2 },
        walk: { from: "home", to: "park", mode: "walk", travel_ticks: 3 }
      },
      rules: { school: { fire: "once", when: { event: "presence.arrived", actor: "parent", target: "home" },
        do: moveFirst ? [solo, accompany] : [accompany] } }
    };
    const { simfile } = parseSimfileSource(JSON.stringify(doc), { path: "Simfile" });
    return runSimfileTrace(simfile, { runId: "family", seed: "family", ticks: 3 });
  };
  const together = travel("home");
  assert.deepEqual(together.samples.map(s => s.occupancy.school), [[], [], ["child", "parent"]]);
  const departed = together.events.filter(e => e.kind === "presence.left");
  assert.deepEqual(departed.map(e => e.payload), ["parent", "child"].map(agent =>
    ({ agent, place: "home", tick: 0, route: "car", mode: "car" })));
  assert.deepEqual(departed[0].cause_event_ids, departed[1].cause_event_ids);

  const separate = travel("park");
  assert.deepEqual(separate.samples[2].occupancy, { home: ["parent"], school: [], park: ["child"] });
  assert.equal(separate.events.some(e => e.kind === "presence.left"), false);

  const missed = travel("home", true);
  assert.deepEqual(missed.samples[2].occupancy.home, ["parent"]);
  assert.deepEqual(missed.samples[2].transit.map(t => t.agent), ["child"]);
  assert.deepEqual(missed.events.filter(e => e.kind === "presence.left").map(e => e.actor), ["child"]);
});
