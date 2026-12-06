import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { stableStringify } from "../ledger/stable.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource } from "../schema/parse.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

const TICKS = 120;
const source = await readFile(new URL("../../examples/apron/Simfile", import.meta.url), "utf8");

const stepAll = (tripDetail?: "crowd" | "everyone") => {
  const world = createBrowserWorld(source, { runId: "apron", ticks: TICKS, ...(tripDetail && { tripDetail }) });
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

describe("examples/apron", () => {
  it("parses cleanly as 0.2 pure YAML with three profiles, openings, and groups", () => {
    const { simfile, warnings } = parseSimfileSource(source);
    assert.equal(simfile.simfile_version, "0.2");
    assert.equal(simfile.dynamics, undefined);
    assert.deepEqual(warnings, []);
    assert.deepEqual(Object.keys(simfile.movement_profiles ?? {}).sort(), ["craft", "crew", "tractor"]);
    assert.equal(simfile.navigation?.openings?.length, 2);
    assert.ok(simfile.groups?.boarding_crew);
  });

  it("steps in simfile/browser identically to runSimfileTrace", () => {
    const browser = stepAll();
    const native = runSimfileTrace(parseSimfileSource(source).simfile, { runId: "apron", seed: "apron-1", ticks: TICKS });
    assert.deepEqual(browser.events.map(stableStringify), native.recorded!.events.map(stableStringify));
    assert.deepEqual(browser.samples.map(stableStringify), native.recorded!.samples.map(stableStringify));
    assert.deepEqual(stepAll("everyone").events.map(stableStringify), native.events.map(stableStringify));
  });

  it("moves all three profiles with timed openings, linked groups, and per-profile/corridor flows", () => {
    const { events, samples } = stepAll("everyone");
    // Named actors across all 3 profiles complete goals without rerouting at timed openings.
    for (const actor of ["ada", "ben", "tug_lead", "jet_1"]) {
      assert.ok(events.some((e) => e.kind === "presence.arrived" && e.actor === actor && e.sim_time > 0), `${actor} completes travel`);
    }
    assert.equal(events.filter((e) => e.kind === "presence.rerouted").length, 0, "timed openings wait instead of rerouting");

    // Linked boarding_crew and cohort ground_teams depart together as groups.
    const crewLeft = events.filter((e) => e.kind === "presence.left" && (e.payload as { group?: string }).group === "boarding_crew");
    assert.ok(crewLeft.length >= 2, "boarding_crew departs as a linked group");
    const cohortGrouped = events.filter((e) => e.kind === "presence.left" && (e.payload as { group?: string }).group?.startsWith("ground_teams#"));
    assert.ok(cohortGrouped.length >= 18, "ground_teams cohort members depart in linked parties");

    // Per-profile and per-corridor flows cover all 3 profiles.
    const seenProfiles = new Set<string>();
    const seenCorridors = new Set<string>();
    let waitedAtOpening = false;
    for (const sample of samples) {
      for (const p of Object.keys(sample.flows?.byProfile ?? {})) seenProfiles.add(p);
      for (const c of Object.keys(sample.flows?.byCorridor ?? {})) seenCorridors.add(c);
      if (sample.transit.some((t) => t.navigation === "waiting")) waitedAtOpening = true;
    }
    assert.deepEqual([...seenProfiles].sort(), ["craft", "crew", "tractor"]);
    assert.ok(seenCorridors.has("air_corridor") && seenCorridors.has("main_crossing"), "corridor flows recorded");
    assert.equal(waitedAtOpening, true, "movers wait at closed timed openings");
    assert.ok(samples.at(-1)!.variables.turnarounds! > 0, "turnaround rule fires");
  });
});
