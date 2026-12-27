import assert from "node:assert/strict";
import { it } from "node:test";
import { evaluateProbe, type ProbeDefinition } from "./probes.js";

for (const field of ["actor", "target", "payload.id"]) {
  it(`requires a timely fulfillment for every trigger by ${field}`, () => {
    const probe: ProbeDefinition = {
      after: { event: "start" }, when: { event: "end" }, within: "2s",
      expect: { always: true }, correlate_by: field
    };
    const event = (kind: string, id: string, sim_time: number) => ({
      kind, sim_time, actor: field === "actor" ? id : "other",
      target: field === "target" ? id : "other", payload: field === "payload.id" ? { id } : {}
    });
    const prefix = [event("start", "a", 0), event("start", "b", 0), event("end", "a", 0)];
    const check = (id: string, time: number) => evaluateProbe("p", [...prefix, event("end", id, time)], probe).passed;
    assert.equal(check("b", 2), true);
    assert.equal(check("a", 1), false);
    assert.equal(check("b", 2.01), false);
    assert.equal(check("b", -1), false);
    assert.equal(evaluateProbe("p", [...prefix, event("end", "b", 1), event("start", "a", 2)], probe).passed, false);
    assert.equal(evaluateProbe("p", prefix, { ...probe, expect: { at_least: 1 } }).passed, true);
    assert.equal(evaluateProbe("p", prefix, { ...probe, correlate_by: undefined, expect: { at_least: 1 } }).passed, false);
  });
}
