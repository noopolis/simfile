import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// The pure-YAML example the website runs live in the page, its map handed over as text.
// It must stay browser-safe and keep its story: walkers walk, riders board and alight
// a tram on the ring, the trams never turn back, and everyone who sets out arrives.
const TICKS = 80;
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
const [source, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
const files = { "./town.geojson": town };

const stepAll = (seed?: string) => {
  const world = createBrowserWorld(source, { runId: "small-town", ticks: TICKS, seed, files });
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

describe("examples/small-town", () => {
  it("declares no dynamics, so the browser entry accepts it", () => {
    const { simfile, warnings } = parseSimfileSource(source, { files });
    assert.equal(simfile.dynamics, undefined);
    assert.deepEqual(warnings, []);
  });

  it("steps in the browser exactly like the native batch trace", () => {
    const browser = stepAll();
    const native = runSimfileTrace(parseSimfileSource(source, { files }).simfile, { runId: "small-town", seed: "small-town-1", ticks: TICKS });
    assert.deepEqual(browser.events.map(stableStringify), native.events.map(stableStringify));
    assert.deepEqual(browser.samples.map(stableStringify), native.samples.map(stableStringify));
    assert.deepEqual(stepAll().samples.map(stableStringify), browser.samples.map(stableStringify));
  });

  it("boards and sets down tram riders, and every resident who sets out arrives", () => {
    const { events } = stepAll();
    const of = (kind: string) => events.filter((event) => event.kind === kind).map((event) => event.actor).sort();
    assert.deepEqual(of("service.boarded"), ["cy", "dee", "hal"]);
    assert.deepEqual(of("service.alighted"), ["cy", "dee", "hal"]);
    const left = of("presence.left");
    assert.equal(left.length, 10);
    const arrivedLater = events.filter((event) => event.kind === "presence.arrived" && (event.sim_time ?? 0) > 0);
    assert.deepEqual(arrivedLater.map((event) => event.actor).sort(), left);
    for (const event of events.filter((candidate) => candidate.kind === "presence.left")) {
      const cause = events.find((candidate) => candidate.event_id === event.cause_event_ids?.[0]);
      assert.equal(cause?.kind, "rule.fired", `${event.actor} leaves because a rule fired`);
    }
  });

  it("runs both trams one way round the ring, never backing up", () => {
    const { samples } = stepAll();
    const center: [number, number] = [100, 70];
    const angle = (at: readonly number[]) => Math.atan2(at[2]! - center[1], at[0]! - center[0]);
    for (const id of ["tram-1", "tram-2"]) {
      let turned = 0;
      let last: number | undefined;
      for (const sample of samples) {
        const body = sample.bodies?.find((candidate) => candidate.id === id);
        assert.ok(body, `${id} is sampled every tick`);
        for (const at of body.trail ?? [body.at]) {
          const now = angle(at);
          if (last !== undefined) {
            const step = Math.atan2(Math.sin(now - last), Math.cos(now - last));
            assert.ok(step >= -1e-9, `${id} never runs backwards round the ring`);
            turned += step;
          }
          last = now;
        }
      }
      assert.ok(turned > Math.PI * 4, `${id} makes at least two laps in ${TICKS} ticks`);
    }
  });
});
