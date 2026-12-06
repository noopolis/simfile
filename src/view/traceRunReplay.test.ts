import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { writeRunRecord } from "../runtime/run-record.js";
import { loadTramStreet } from "../schema/map.test-helper.js";
import { parseSimfileSource } from "../schema/parse.js";
import { buildTraceRunTimeline, buildTraceRunTimelineFromLines, loadTraceRunReplay, readLedgerLines } from "./traceRunReplay.js";
import { discoverWorkspace } from "./workspaceDiscovery.js";


describe("local trace runs in the console", () => {
  it("lists a local run in folder mode and serves its timeline, world and telemetry", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "simfile-trace-run-"));
    try {
      const { files, path: examplePath, source: sourceText } = await loadTramStreet();
      const { simfile } = parseSimfileSource(sourceText, { files });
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

  it("reads a ledger line by line, lazily, and builds the same timeline as from whole text", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "simfile-trace-lines-"));
    try {
      const file = path.join(root, "ledger.jsonl");
      await writeFile(file, '{"a":1}\r\n\n{"a":2}\n{"a":3}');
      const lines: string[] = [];
      for await (const line of readLedgerLines(file)) {
        lines.push(line);
        if (lines.length === 2) break;
      }
      assert.deepEqual(lines, ['{"a":1}', '{"a":2}']);

      const { files, path: examplePath, source: sourceText } = await loadTramStreet();
      const { simfile } = parseSimfileSource(sourceText, { files });
      const outDir = path.join(root, "run");
      await writeRunRecord({ outDir, runId: "tram-1", seed: "tram-street-1", simfile, sourcePath: examplePath, sourceText, ticks: 10 });
      const ledger = path.join(outDir, "ledger.jsonl");
      const streamed = await buildTraceRunTimelineFromLines("tram-1", readLedgerLines(ledger));
      assert.deepEqual(streamed, buildTraceRunTimeline("tram-1", await readFile(ledger, "utf8")));
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
