import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import YAML from "yaml";

import { createBrowserWorld } from "../browser/index.js";
import { parseRunArguments } from "../cli/runArguments.js";
import { runVerifyStreamsCommand } from "../cli/verifyStreamsCommand.js";
import { stableStringify } from "../ledger/stable.js";
import { parseSimfileSource } from "../schema/parse.js";
import { writeRunRecord } from "./run-record.js";
import { createSimfileTraceSession } from "./trace-session.js";
import type { RuntimeVariableSample } from "./types.js";

const SMALL_TOWN_DIR = new URL("../../examples/small-town/", import.meta.url);

describe("fidelity session, manifest, CLI, and browser seek", () => {
  it("emits fidelity.changed, omits full-only fields in coarse, and hands off cleanly in simfile/browser", async () => {
    const source = await readFile(new URL("Simfile", SMALL_TOWN_DIR), "utf8");
    const geojson = await readFile(new URL("town.geojson", SMALL_TOWN_DIR), "utf8");

    const worldA = createBrowserWorld(source, { runId: "seek-a", ticks: 90, files: { "./town.geojson": geojson } });
    const worldB = createBrowserWorld(source, { runId: "seek-a", ticks: 90, files: { "./town.geojson": geojson } });

    const jumpedA = worldA.seek(50, { fidelity: "coarse" });
    const jumpedB = worldB.seek(50, { fidelity: "coarse" });
    assert.equal(jumpedA.tick, 50);
    assert.equal(jumpedA.stepped, 50);
    assert.equal(jumpedA.currentFidelity, "full");
    assert.equal(worldA.fidelity, "full");
    assert.equal(jumpedA.handoff?.ok, true);
    assert.deepEqual(jumpedA.events.map(stableStringify), jumpedB.events.map(stableStringify), "seek is deterministic");
    assert.deepEqual(stableStringify(jumpedA.sample), stableStringify(jumpedB.sample));

    const transitions = jumpedA.events.filter((e) => e.kind === "fidelity.changed");
    assert.equal(transitions.length, 2);
    assert.deepEqual(transitions[0]!.payload, { from: "full", to: "coarse", tick: 0, reason: "seek" });
    assert.deepEqual(transitions[1]!.payload, { from: "coarse", to: "full", tick: 50, reason: "seek" });

    const coarseClock = jumpedA.events.find((e) => e.kind === "clock.sync");
    assert.equal((coarseClock?.payload as Record<string, unknown>)?.fidelity, "coarse");

    // Step 40 more ticks in full mode after handoff without errors.
    for (let t = 50; t < 90; t += 1) {
      const step = worldA.step();
      assert.equal(step.sample.fidelity, "full");
      const sync = step.events.find((e) => e.kind === "clock.sync");
      assert.equal((sync?.payload as Record<string, unknown>)?.fidelity, undefined, "full clock.sync omits fidelity");
    }
    assert.equal(worldA.done, true);
    assert.deepEqual(worldA.fidelitySchedule(), [
      { from_tick: 0, to_tick: 50, level: "coarse" },
      { from_tick: 50, to_tick: 90, level: "full" }
    ]);
  });

  it("writes manifest fidelity_schedule and passes verify-streams with withheld cohort streams", async () => {
    const source = await readFile(new URL("Simfile", SMALL_TOWN_DIR), "utf8");
    const geojson = await readFile(new URL("town.geojson", SMALL_TOWN_DIR), "utf8");
    const parsed = parseSimfileSource(source, { path: "examples/small-town/Simfile", files: { "./town.geojson": geojson } });

    const parsedCli = parseRunArguments(["examples/small-town/Simfile", "--local", "--ticks", "60", "--fidelity", "0..40=coarse,40..60=full"]);
    assert.deepEqual(parsedCli.fidelitySchedule, [
      { from_tick: 0, to_tick: 40, level: "coarse" },
      { from_tick: 40, to_tick: 60, level: "full" }
    ]);

    const dir = await mkdtemp(join(tmpdir(), "simfile-fidelity-streams-"));
    try {
      const runDir = join(dir, "run");
      const recomputeDir = join(dir, "recompute");
      const record = await writeRunRecord({
        outDir: runDir,
        runId: "fid-stream-1",
        seed: parsed.simfile.clock.seed,
        simfile: parsed.simfile,
        sourcePath: "examples/small-town/Simfile",
        sourceFiles: { "./town.geojson": geojson },
        sourceText: source,
        ticks: 60,
        tripDetail: "crowd",
        fidelitySchedule: parsedCli.fidelitySchedule
      });

      const manifest = YAML.parse(await readFile(record.manifestPath, "utf8")) as {
        fidelity_schedule?: unknown;
        streams?: { recompute?: { fidelity_schedule?: unknown; command?: string } };
      };
      assert.deepEqual(manifest.fidelity_schedule, parsedCli.fidelitySchedule);
      assert.deepEqual(manifest.streams?.recompute?.fidelity_schedule, parsedCli.fidelitySchedule);
      assert.match(manifest.streams?.recompute?.command ?? "", /--fidelity 0\.\.40=coarse,40\.\.60=full/u);

      // Coarse samples omit at/trail/trailTimes/motion on transit entries.
      const telemetry = JSON.parse(await readFile(record.telemetryPath, "utf8")) as { samples: RuntimeVariableSample[] };
      const coarseSample = telemetry.samples.find((s) => s.fidelity === "coarse" && s.transit.length > 0);
      assert.ok(coarseSample, "expected at least one coarse sample with active transit");
      for (const tr of coarseSample.transit) {
        assert.equal(tr.at, undefined);
        assert.equal(tr.trail, undefined);
        assert.equal(tr.trailTimes, undefined);
        assert.equal(tr.motion, undefined);
      }

      // Probes stamp fidelity_levels when coarse spans ran.
      assert.ok(record.report.probes.length > 0);
      assert.deepEqual(record.report.probes[0]!.fidelity_levels, ["coarse", "full"]);

      // Recompute with tripDetail: everyone and same fidelitySchedule must pass verify-streams.
      await writeRunRecord({
        outDir: recomputeDir,
        runId: "fid-stream-1",
        seed: parsed.simfile.clock.seed,
        simfile: parsed.simfile,
        sourcePath: "examples/small-town/Simfile",
        sourceFiles: { "./town.geojson": geojson },
        sourceText: source,
        ticks: 60,
        tripDetail: "everyone",
        fidelitySchedule: parsedCli.fidelitySchedule
      });
      const exitCode = await runVerifyStreamsCommand([runDir, recomputeDir]);
      assert.equal(exitCode, 0, "verify-streams passes for a run with coarse fidelity schedule");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("triggers rules on encounter events during coarse spans", () => {
    const { simfile } = parseSimfileSource(`
simfile_version: "0.2"
name: encounter-rule
clock: { seed: er-1, tick: 1s, sim_per_tick: 1m }
fidelity:
  default: coarse
  encounters:
    window: 1m
    place_rate: 1
    link_rate: 0
    cooldown: 5m
    kinds: [talked]
places:
  lounge: {}
presence: { alice: lounge, bob: lounge }
variables:
  chats: { scope: global, initial: 0, range: 0..20 }
rules:
  count_chat:
    when: { event: encounter.talked }
    do: [{ action: variable:delta, variable: chats, value: 1 }]
`);
    const session = createSimfileTraceSession(simfile, { runId: "er-1", seed: "er-1", ticks: 12 });
    const events = [];
    for (let t = 0; t < 12; t += 1) events.push(...session.step().events);
    const talked = events.filter((e) => e.kind === "encounter.talked");
    assert.equal(talked.length, 3, "talked fires at ticks 0, 5, 10 with 5m cooldown");
    assert.equal(session.variables.chats, 3, "rule reacts to encounter.talked on the same tick");
    for (const ev of talked) {
      assert.equal((ev.payload as Record<string, unknown>).at, undefined, "no fake coordinates");
      assert.equal((ev.payload as Record<string, unknown>).fidelity, "coarse");
    }
  });
});
