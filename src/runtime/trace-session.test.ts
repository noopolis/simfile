import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { runSimfileTrace } from "./trace-run.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { QueuedVariableSetAct, QueuedWorldAct } from "./types.js";
import { createWorldActIngestor } from "./world-act.js";

const simfile = parseSimfileSource(`
simfile_version: "0.1"
name: trace-session-world
clock:
  seed: trace-session
  tick: 1m
variables:
  fed_var: { scope: global, initial: 0, range: 0..10, fed_by: lead }
  noise: { scope: global, initial: 0.5, range: 0..1 }
generators:
  jitter: { kind: stochastic, variable: noise, uniform: [-0.1, 0.1] }
rules:
  announce:
    when: { variable: fed_var, above: 4 }
    do:
      - { action: "moltnet:message", to: "room:a:b", content: "threshold token at {fed_var}" }
markers:
  token: { text: ["threshold token"], mode: propagation, scopes: ["room:a:b"] }
`, { path: "Simfile.yaml" }).simfile;

const act = (overrides: Partial<QueuedVariableSetAct> = {}): QueuedVariableSetAct => ({
  at_tick: 0, act_id: "act-1", action: "variable:set", variable: "fed_var", value: 5, actor: "lead", principal_id: "agent:lead", ...overrides
});

const options = { runId: "session", seed: "trace-session", ticks: 4 };

describe("createSimfileTraceSession", () => {
  it("is the implementation the batch trace loops over", () => {
    const acts = [act({ at_tick: 1 }), act({ at_tick: 3, act_id: "act-2", value: 1 })];
    const native = runSimfileTrace(simfile, { ...options, worldActs: acts });

    const session = createSimfileTraceSession(simfile, options);
    const events = [];
    const samples = [];
    while (session.nextTick < session.ticks) {
      session.ingestWorldActs(acts.filter((queued) => queued.at_tick === session.nextTick));
      const step = session.step();
      events.push(...step.events);
      samples.push(step.sample);
    }
    events.push(...session.finish());

    assert.deepEqual(events.map(stableStringify), native.events.map(stableStringify));
    assert.deepEqual(samples.map(stableStringify), native.samples.map(stableStringify));
    assert.deepEqual(session.actResults, native.actResults);
    assert.deepEqual(session.variables, native.variables);
    assert.ok(events.some((event) => event.kind === "marker.seen"));
  });

  it("refuses to step past the bound or to finish an open run", () => {
    const session = createSimfileTraceSession(simfile, { ...options, ticks: 1 });
    assert.throws(() => session.finish(), /run still open: 1 ticks/);
    session.step();
    assert.throws(() => session.step(), /run closed: all 1 ticks/);
    assert.deepEqual(session.finish(), []);
  });

  it("validates run bounds and refuses a dynamics Simfile under the caller's name", () => {
    assert.throws(() => createSimfileTraceSession(simfile, { ...options, ticks: -1 }), /ticks must be a non-negative integer/);
    const dynamics = { ...simfile, dynamics: { module: "./systems/x.ts" } } as unknown as typeof simfile;
    assert.throws(() => createSimfileTraceSession(dynamics, options, "probe"), /probe cannot execute the declared dynamics module/);
  });
});

describe("createWorldActIngestor", () => {
  const ctx = {
    ticks: 5,
    ranges: new Map([["fed_var", { min: 0, max: 10 }]]),
    variableFedBy: new Map([["fed_var", "lead"]])
  };

  it("keeps one dedup set across submissions", () => {
    const ingestor = createWorldActIngestor(ctx);
    assert.deepEqual(ingestor.ingest([act({ at_tick: 2 })], 0), [{ accepted: true, act_id: "act-1", apply_tick: 2 }]);
    assert.deepEqual(ingestor.ingest([act({ at_tick: 3 })], 1), [{ accepted: false, act_id: "act-1", code: "duplicate" }]);
    assert.equal(ingestor.results.length, 2);
    assert.equal(ingestor.queueByTick.get(2)?.length, 1);
    assert.equal(ingestor.queueByTick.has(3), false);
  });

  it("refuses an act for a sealed tick as run_closed and registers its id", () => {
    const ingestor = createWorldActIngestor(ctx);
    assert.equal(ingestor.ingest([act({ at_tick: 1 })], 2)[0]?.code, "run_closed");
    assert.equal(ingestor.ingest([act({ at_tick: 2 })], 2)[0]?.code, "duplicate");
    assert.equal(ingestor.ingest([act({ at_tick: 2, act_id: "act-2" })], 2)[0]?.accepted, true);
  });

  it("rejects a malformed submission whole, before registering any of it", () => {
    const ingestor = createWorldActIngestor(ctx);
    assert.throws(() => ingestor.ingest([act(), act({ act_id: "" })]), /act_id must be a non-empty string/);
    assert.equal(ingestor.results.length, 0);
    assert.equal(ingestor.ingest([act()])[0]?.accepted, true);
  });

  it("stamps the applied event on the accepted act, never on its refused retry", () => {
    const trace = runSimfileTrace(simfile, { ...options, worldActs: [act(), act({ value: 2 })] });
    const applied = trace.events.find((event) => event.kind === "world.act");
    assert.deepEqual(trace.actResults, [
      { accepted: true, act_id: "act-1", apply_tick: 0, event_id: applied?.event_id },
      { accepted: false, act_id: "act-1", code: "duplicate" }
    ]);
  });
});
