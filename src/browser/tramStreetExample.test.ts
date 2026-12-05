import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// The pure-YAML example the website runs live in the page. It must stay browser-safe and
// keep its story: walkers walk, riders board and alight the tram, and everyone arrives.
const examplePath = path.resolve(fileURLToPath(new URL("../../examples/tram-street/Simfile", import.meta.url)));
const TICKS = 80;

const stepAll = (source: string, seed?: string): { events: RuntimeTraceEvent[]; samples: string[] } => {
  const world = createBrowserWorld(source, { runId: "tram-street", ticks: TICKS, seed });
  const events: RuntimeTraceEvent[] = [];
  const samples: string[] = [];
  while (!world.done) {
    const step = world.step();
    events.push(...step.events);
    samples.push(stableStringify(step.sample));
  }
  events.push(...world.finish());
  return { events, samples };
};

describe("examples/tram-street", () => {
  it("declares no dynamics, so the browser entry accepts it", async () => {
    const source = await readFile(examplePath, "utf8");
    const { simfile, warnings } = parseSimfileSource(source);
    assert.equal(simfile.dynamics, undefined);
    assert.deepEqual(warnings, []);
  });

  it("steps in the browser exactly like the native batch trace", async () => {
    const source = await readFile(examplePath, "utf8");
    const browser = stepAll(source);
    const native = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "tram-street", seed: "tram-street-1", ticks: TICKS });
    assert.deepEqual(browser.events.map(stableStringify), native.events.map(stableStringify));
    assert.deepEqual(browser.samples, native.samples.map(stableStringify));
    assert.deepEqual(stepAll(source).samples, browser.samples);
  });

  it("boards and sets down tram riders, and every resident who sets out arrives", async () => {
    const { events } = stepAll(await readFile(examplePath, "utf8"));
    const of = (kind: string) => events.filter((event) => event.kind === kind).map((event) => event.actor).sort();
    assert.deepEqual(of("service.boarded"), ["cy", "dee", "hal"]);
    assert.deepEqual(of("service.alighted"), ["cy", "dee", "hal"]);
    const left = of("presence.left");
    assert.equal(left.length, 8);
    const arrivedLater = events.filter((event) => event.kind === "presence.arrived" && (event.sim_time ?? 0) > 0);
    assert.deepEqual(arrivedLater.map((event) => event.actor).sort(), left);
    for (const event of events.filter((candidate) => candidate.kind === "presence.left")) {
      const cause = events.find((candidate) => candidate.event_id === event.cause_event_ids?.[0]);
      assert.equal(cause?.kind, "rule.fired", `${event.actor} leaves because a rule fired`);
    }
  });
});
