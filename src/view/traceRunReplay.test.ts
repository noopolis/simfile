import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { writeRunRecord } from "../runtime/run-record.js";
import { parseSimfileSource } from "../schema/parse.js";
import { loadTraceRunReplay } from "./traceRunReplay.js";
import { discoverWorkspace } from "./workspaceDiscovery.js";

const examplePath = path.resolve(fileURLToPath(new URL("../../examples/tram-street/Simfile", import.meta.url)));

describe("local trace runs in the console", () => {
  it("lists a local run in folder mode and serves its timeline, world and telemetry", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "simfile-trace-run-"));
    try {
      const sourceText = await readFile(examplePath, "utf8");
      const { simfile } = parseSimfileSource(sourceText);
      const outDir = path.join(root, "tram", "runs", "first");
      await writeRunRecord({ outDir, runId: "tram-1", seed: "tram-street-1", simfile, sourcePath: examplePath, sourceText, ticks: 20 });

      const workspace = await discoverWorkspace(root);
      const run = workspace?.runs.find((entry) => entry.id === "tram/runs/first");
      assert.equal(run?.format, "trace");
      assert.equal(run?.group, "tram");
      assert.equal(run?.runId, "tram-1");

      const replay = (await loadTraceRunReplay(outDir))!;
      assert.equal(replay.timeline.runId, "tram-1");
      assert.ok(replay.timeline.events.length > 20);
      assert.ok(replay.timeline.events.some((event) => event.type === "rule.fired" && event.causes.length > 0));
      assert.ok(replay.world.plan, "a navigation world carries its street plan");
      assert.equal(replay.world.tick_duration_ms, 1000);
      assert.equal((replay.meta.engineProvenance as { mode: string }).mode, "unknown");
      assert.equal((replay.meta.variableSamples as unknown[]).length, 20);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("ignores directories that are not runs", async () => {
    assert.equal(await loadTraceRunReplay(os.tmpdir()), null);
  });
});
