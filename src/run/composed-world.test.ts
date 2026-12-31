import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { pathToFileURL } from "node:url";
import { createBrowserWorld } from "../browser/browserWorld.js";
import { createLoadTestProject } from "../dynamics/load.test-helper.js";
import type { DynamicsActionAttempt, DynamicsProviderModule } from "../dynamics/types.js";
import { sha256Hex } from "../kernel/sha256.js";
import { runObserve } from "../observe/observe.js";
import { createSimfileTraceSession } from "../runtime/trace-session.js";
import type { QueuedWorldAct } from "../runtime/types.js";
import { parseSimfileSource } from "../schema/parse.js";
import { executeSimfileRun } from "./run-driver.js";

const sourceText = `
simfile_version: "0.2"
name: composed
clock: { seed: trial, tick: 1s, sim_per_tick: 12h }
places: { start: {}, finish: {} }
presence: { member: start }
routes: { trip: { from: start, to: finish, travel_ticks: 3 } }
variables:
  input: { scope: global, range: 0..10, fed_by: writer }
  ramp: { scope: global, range: 0..10 }
  noise: { scope: global, range: 0..1 }
  level: { scope: global, range: 0..100 }
  total: { scope: global, range: 0..200, derive: { eq: "level * 2" } }
generators:
  count: { kind: deterministic, variable: ramp, delta: 1 }
  draw: { kind: stochastic, variable: noise, uniform: [0, 1] }
dynamics:
  module: ./systems/provider.mjs
  writes: [level]
  event_kinds: [item.open, item.done]
rules:
  announce:
    fire: once
    when: { event: item.open }
    do: [{ action: "moltnet:message", to: "room:x:y", content: "early" }]
  go:
    fire: once
    when: { all: [{ event: item.open, actor: "entity:a" }, { variable: total, above: 10 }] }
    do: [{ action: move, agent: member, route: trip, to: finish }]
  held:
    when: { variable: level, above: 0, for: 1d }
    do: [{ action: "moltnet:message", to: "room:x:y", content: "held" }]
markers:
  token: { mode: propagation, scopes: [global] }
probes:
  complete:
    after: { event: item.open }
    when: { event: item.done }
    correlate_by: actor
    within: 0s
    expect: always
`;
const providerSource = `
/** @returns {import("simfile/dynamics").DynamicsProvider} */
export function createDynamicsProvider() {
  let count = 0;
  return {
    api_version: "simfile.dynamics-provider.v1", id: "test", version: "1", state_schema_version: "1",
    initialize() { count = 0; },
    snapshot() { return count; },
    restore(saved) { count = Number(saved); },
    observe() { return { channels: [] }; },
    step({ actions, world_context: world, tick, sim_time }) {
      if (!world || world.sim_time !== sim_time) throw Error("wrong time");
      count += actions.length + world.occupancy.start.length + 1;
      /** @param {string} kind */
      const event = kind => ({ kind, payload: { text: "token", count }, source: "entity:a",
        target: "item:x", cause_action_sequences: actions.map(a => a.sequence) });
      return { tick, action_results: actions.map(a => ({ sequence: a.sequence, accepted: true })),
        variable_updates: { level: count + world.variables.ramp + world.variables.input },
        events: [event("item.open"), event("item.done")] };
    }
  };
}
`;
const simfile = parseSimfileSource(sourceText).simfile;
const options = { runId: "composed", seed: "trial", ticks: 6 };
const worldActs: QueuedWorldAct[] = [0, 4].map(at_tick => ({
  at_tick, act_id: "feed-" + at_tick, actor: "writer", principal_id: "agent:writer",
  action: "variable:set", variable: "input", value: 2 + at_tick
}));
const action: DynamicsActionAttempt = {
  actor: "entity:a", action: "submit", target: "item:x", origin: "external",
  at_tick: 0, act_id: "send", input: {}, principal_id: "user:a"
};
const load = async (modulePath: string) =>
  (await import(pathToFileURL(modulePath).href) as DynamicsProviderModule).createDynamicsProvider;

it("runs mixed --acts and provider mechanics identically across local and browser records", async t => {
  const { directory, simfilePath, modulePath } = await createLoadTestProject(t, { source: providerSource });
  const outDir = join(directory, "local"), browser = join(directory, "browser"), actsPath = join(directory, "acts.json");
  await writeFile(simfilePath, sourceText);
  await writeFile(actsPath, JSON.stringify([...worldActs, action]));
  const result = await executeSimfileRun({
    ...options, simfilePath, simfile, sourceText, actsPath, outDir, clock: () => new Date(0)
  });
  assert.equal(result.driver, "trace");
  const provenance = { kind: "browser-bundle" as const, sha256: sha256Hex(providerSource), label: "test" };
  const session = createBrowserWorld(sourceText, {
    ...options, dynamicsProvider: (await load(modulePath))(), dynamicsProvenance: provenance, record: true
  });
  const first = session.step({ worldActs, dynamicsActions: [action] });
  assert.equal(first.dynamics?.action_results[0].act_id, "send");
  assert.equal(first.sample.variables.total, 12);
  assert.deepEqual(first.events.map(e => e.kind), [
    "clock.sync", "presence.arrived", "world.act", "item.open", "item.done", "rule.fired", "rule.fired", "presence.left", "world.message"
  ]);
  while (!session.done) session.step();
  assert.equal(session.finish().length, 12);
  for (const file of session.record({ sourcePath: simfilePath })) {
    const path = join(browser, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.chunks.join(""));
    if (!file.path.startsWith("manifest."))
      assert.deepEqual(await readFile(path), await readFile(join(outDir, file.path)), file.path);
  }
  const report = JSON.parse(await readFile(join(outDir, "report.json"), "utf8")) as { probes: { passed: boolean; count: number }[] };
  assert.equal(report.probes[0].passed, true);
  assert.equal(report.probes[0].count, 6);
  for (const path of [browser, outDir]) {
    const observed = await runObserve(path);
    assert.deepEqual(observed.causalParseErrors, []);
    assert.equal(observed.streams.length, 1);
    assert.ok(observed.artifactIntegrity.length > 0 && observed.artifactIntegrity.every(check => check.ok));
    if (path === browser) assert.deepEqual(observed.manifest.world?.dynamics_provenance, provenance);
  }
});

it("restores and forks JSON checkpoints across days including in-flight trips, holds, markers, acts and RNG", async t => {
  const { modulePath } = await createLoadTestProject(t, { source: providerSource });
  const factory = await load(modulePath);
  const open = () => createSimfileTraceSession(simfile, { ...options, dynamicsProvider: factory() });
  const session = open();
  session.step({ worldActs, dynamicsActions: [action] });
  session.step();
  const saved = JSON.parse(JSON.stringify(session.snapshot())) as ReturnType<typeof session.snapshot>;
  assert.equal(saved.transit.length, 1);
  assert.equal(saved.dynamics?.provider_state, 4);
  const remainder = (world: typeof session) => {
    const steps = [];
    while (world.nextTick < world.ticks) steps.push(world.step());
    assert.equal(steps[0].events.some(e => e.kind === "world.message"), true);
    assert.equal(steps[1].sample.occupancy.finish[0], "member");
    return JSON.stringify([steps, world.finish(), world.actResults, world.snapshot()]);
  };
  const expected = remainder(session);
  for (const fork of [open(), session]) {
    fork.restore(saved);
    assert.equal(remainder(fork), expected);
    assert.throws(() => fork.restore({ ...saved, seed: "changed" }), /does not match/);
    assert.throws(() => fork.restore({ ...saved, seq: 1 }), /does not match/);
  }
});

it("rejects undeclared or invalid effects before rules see them", async t => {
  const { modulePath } = await createLoadTestProject(t, { source: providerSource });
  const factory = await load(modulePath);
  const invalid: Record<string, number>[] = [{ input: 2 }, { level: Infinity }, { level: 101 }];
  for (const variable_updates of invalid) {
    const provider = factory();
    provider.step = ({ tick }) => ({ tick, events: [], action_results: [], variable_updates });
    assert.throws(() => createBrowserWorld(sourceText, { ...options, dynamicsProvider: provider }).step(),
      /undeclared dynamics write|finite|outside variable range/);
  }
  assert.throws(() => createBrowserWorld(sourceText.replaceAll("item.done", "item.other"),
    { ...options, dynamicsProvider: factory() }).step(), /undeclared dynamics event kind/);
  assert.throws(() => createBrowserWorld(sourceText, { ...options, dynamicsProvider: factory(),
    dynamicsProvenance: { kind: "browser-bundle", sha256: "invalid" } }), /SHA-256/);
});

it("reconstructs fidelity transitions and action history when forking after a seek", async t => {
  const { modulePath } = await createLoadTestProject(t, { source: providerSource });
  const factory = await load(modulePath);
  const open = () => createSimfileTraceSession(simfile, { ...options, dynamicsProvider: factory() });
  const source = open();
  source.step({ worldActs, dynamicsActions: [action] });
  source.seek(3, { fidelity: "coarse" });
  const fork = open();
  fork.restore(source.snapshot());
  assert.deepEqual(fork.fidelitySchedule(), source.fidelitySchedule());
  while (source.nextTick < options.ticks) assert.equal(JSON.stringify(fork.step()), JSON.stringify(source.step()));
  assert.deepEqual(fork.finish(), source.finish());
});
