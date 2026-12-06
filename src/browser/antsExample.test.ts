import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// examples/ants: a cohort of desert ants foraging from one nest, written only in the general
// language (places, a map, a cohort with goals, a variable and a rule). It must stay pure YAML,
// step in the browser exactly like the native run, and keep its story: every worker makes both
// trips out and home, food comes from every source, and the stores fill.
const TICKS = 600;
const source = await readFile(new URL("../../examples/ants/Simfile", import.meta.url), "utf8");

const stepAll = () => {
  const world = createBrowserWorld(source, { runId: "ants", ticks: TICKS, tripDetail: "everyone" });
  const events: RuntimeTraceEvent[] = [];
  const samples: ReturnType<typeof world.step>["sample"][] = [];
  while (!world.done) {
    const step = world.step();
    events.push(...step.events);
    samples.push(step.sample);
  }
  events.push(...world.finish());
  return { events, samples };
};

describe("examples/ants", () => {
  it("is a 0.2 world with no dynamics, no named actors and no warnings", () => {
    const { simfile, warnings } = parseSimfileSource(source);
    assert.equal(simfile.simfile_version, "0.2");
    assert.equal(simfile.dynamics, undefined);
    assert.equal(simfile.actors, undefined);
    assert.deepEqual(warnings, []);
  });

  it("steps in the browser exactly like the native trace", () => {
    const browser = stepAll();
    const native = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "ants", seed: "ants-1", ticks: TICKS, tripDetail: "everyone" });
    assert.deepEqual(browser.events.map(stableStringify), native.events.map(stableStringify));
    assert.deepEqual(browser.samples.map(stableStringify), native.samples.map(stableStringify));
  });

  it("sends every worker out twice and home twice, from every food source, and fills the stores", () => {
    const { events, samples } = stepAll();
    const met = events.filter((event) => event.kind === "goal.met");
    for (let index = 0; index < 60; index += 1)
      assert.equal(met.filter((event) => event.actor === `workers.${index}`).length, 4, `workers.${index} met its four goals`);
    const sources = new Set(met.map((event) => (event.payload as { place: string }).place).filter((place) => place !== "nest"));
    assert.deepEqual([...sources].sort(), ["beetle", "fig", "seeds"]);
    for (const event of events.filter((candidate) => candidate.kind === "presence.left"))
      assert.equal(events.find((candidate) => candidate.event_id === event.cause_event_ids?.[0])?.kind, "clock.sync", "a worker leaves by its own decision");
    assert.ok(samples.at(-1)!.variables.stores! > 0);
    assert.equal(samples.at(-1)!.crowd!.at.nest, 60, "every worker is home at the end");
  });
});
