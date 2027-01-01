import assert from "node:assert/strict";
import { test } from "node:test";
import { createBrowserWorld } from "../browser/browserWorld.js";
import { parseSimfileSource } from "../schema/parse.js";
import { migrateSimfileSource } from "../schema/version.js";
import { runSimfileTrace } from "./trace-run.js";

const source = `simfile_version: "0.3"
name: channel
clock: {seed: example, tick: 1s}
variables:
  quota: {scope: global, range: 0..2}
  accepted: {scope: global, range: 0..3}
  balance: {scope: global, range: 0..3}
  seen: {scope: global, range: 0..3}
generators:
  a: {kind: deterministic, variable: quota, set_eq: "2"}
  b: {kind: deterministic, variable: seen, set_eq: balance}
external_inputs:
  stream: {quota: quota, accepted: accepted, to: balance, rows: 3}
rules:
  match:
    when: {variable: seen, above: 1}
    do: [{action: "variable:delta", variable: balance, value: -1}]
`;
const options = { runId: "test", seed: "example", ticks: 3 };
const run = (text: string, inputTape?: unknown[]) => runSimfileTrace(parseSimfileSource(text).simfile, { ...options, inputTape });

test("input rows precede their effects, exhaust, and replay in both engines", () => {
  const trace = run(source);
  const rows = trace.events.filter(e => e.kind === "world.input");
  const inputTape = rows.map(r => r.payload);
  assert.deepEqual(trace.samples.map(s => s.variables.seen), [2, 2, 2]);
  assert.deepEqual(rows.map(e => e.provenance), ["external", "external", "external"]);
  assert.deepEqual(trace.events.find(e => e.kind === "rule.fired")?.cause_event_ids?.slice(1), rows.slice(0, 2).map(e => e.event_id));
  const browser = createBrowserWorld(source, { ...options, inputTape });
  const steps = Array.from({ length: options.ticks }, () => browser.step());
  assert.deepEqual(steps.flatMap(s => s.events), trace.events);
  assert.deepEqual(steps.map(s => s.sample), trace.samples);
  browser.finish();
  assert.deepEqual(run(source, inputTape), trace);
  for (const bad of [inputTape.slice(1), [...inputTape, {}], [{ tick: 4 }, ...inputTape.slice(1)]])
    assert.throws(() => run(source, bad), /input/);
});

test("data stays inert and invalid bindings fail closed", () => {
  const data = source.replace("rows: 3", "rows: [{id: first, payload: arbitrary}]");
  assert.equal(run(data).variables.accepted, 1);
  for (const change of [source.replace("0.3", "0.2"), source.replace("to: balance", "to: quota"),
    source.replace("0..2", "0..1001"), source.replace("to: balance", "to: missing"), source.replace('"2"', '"3"')])
    assert.throws(() => run(change), /input|counter|variable/);
});

test("migration of 0.2 only updates the version and preserves trace bytes", () => {
  const legacy = source.replace("0.3", "0.2").replace(/external_inputs:[^]*?rules:/, "rules:");
  const next = migrateSimfileSource(legacy);
  assert.equal(next.text, legacy.replace("0.2", "0.3"));
  assert.equal(JSON.stringify(run(next.text)), JSON.stringify(run(legacy)));
  assert.equal(migrateSimfileSource(next.text).changed, false);
});
