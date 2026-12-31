import assert from "node:assert/strict";
import { it } from "node:test";
import { parseSimfileSource } from "./parse.js";

const dynamics = { module: "./core.mjs", writes: ["x"], event_kinds: ["item.ready"] };
const variable = { scope: "global", range: "0..5" };
const when = { event: "item.ready" };
const probe = { after: when, when, expect: "always", within: "1s", correlate_by: "target" };
const parse = (extra: object) => parseSimfileSource(JSON.stringify({
  simfile_version: "0.2", name: "example", clock: { tick: "1s", seed: "demo" },
  variables: { x: variable }, dynamics, ...extra
}));

it("requires exclusive plain state ownership", () => {
  for (const source of [{ fed_by: "writer" }, { derive: { eq: "1" } }, { measure: { kind: "messages_in", window: "2s" } }])
    assert.throws(() => parse({ variables: { x: { ...variable, ...source } } }), /plain state/);
  assert.throws(() => parse({ variables: {} }), /unknown variable/);
  assert.throws(() => parse({ generators: { gen: { kind: "deterministic", variable: "x", delta: 1 } } }), /dynamics-owned/);
  for (const action of ["variable:set", "variable:delta"])
    assert.throws(() => parse({ rules: { rule: { when, do: [{ action, variable: "x", value: 1 }] } } }), /dynamics-owned/);
});

it("admits only declared custom kinds and defined correlation fields", () => {
  parse({ probes: { pair: probe } });
  assert.throws(() => parse({ probes: { pair: { ...probe, when: { event: "other" } } } }), /unknown event/);
  assert.throws(() => parse({ probes: { pair: { ...probe, correlate_by: "payload." } } }));
  for (const kind of ["clock.sync", "invalid name", "A"]) assert.throws(() => parse({ dynamics: { ...dynamics, event_kinds: [kind] } }));
});

it("rejects every new key in 0.1 even for empty lists", () => {
  for (const extra of [{ dynamics: { writes: [] } }, { dynamics: { event_kinds: [] } }, { dynamics: undefined, probes: { pair: probe } }])
    assert.throws(() => parse({ simfile_version: "0.1", ...extra }), /is a 0.2 key/);
});
