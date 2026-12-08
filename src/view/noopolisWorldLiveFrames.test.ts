import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  NOOPOLIS_WORLD_LIVE_FRAME_VERSION,
  NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH,
  readNoopolisWorldLiveFramesFrom,
} from "./noopolisWorldLiveFrames.js";
import { createViewerServer } from "./server.js";

const row = (tick: number, frame: Record<string, unknown> = { tick }): string =>
  JSON.stringify({ version: NOOPOLIS_WORLD_LIVE_FRAME_VERSION, tick, frame });

const tempDir = (): Promise<string> => mkdtemp(path.join(tmpdir(), "simfile-noopolis-live-"));

describe("noopolis world live frames", () => {
  it("pins the version and relative path", () => {
    assert.equal(NOOPOLIS_WORLD_LIVE_FRAME_VERSION, "noopolis.world-live-frame.v1");
    assert.equal(NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH, "raw/noopolis-world-live-frames.jsonl");
  });

  it("returns nothing for a missing file and keeps the offset", async () => {
    const dir = await tempDir();
    try {
      const result = await readNoopolisWorldLiveFramesFrom(path.join(dir, "absent.jsonl"), 7);
      assert.deepEqual(result, { lines: [], nextOffsetBytes: 7 });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("reads incrementally and holds back a torn final line", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "frames.jsonl");
    try {
      const first = `${row(0, { agents: [{ id: "a" }] })}\n${row(1)}\n`;
      const torn = row(2).slice(0, 20);
      await writeFile(file, first + torn);
      const one = await readNoopolisWorldLiveFramesFrom(file, 0);
      assert.deepEqual(one.lines.map((line) => line.tick), [0, 1]);
      assert.deepEqual(one.lines[0]?.frame, { agents: [{ id: "a" }] });
      assert.equal(one.nextOffsetBytes, Buffer.byteLength(first));

      await appendFile(file, `${row(2).slice(20)}\n${row(3)}\n`);
      const two = await readNoopolisWorldLiveFramesFrom(file, one.nextOffsetBytes);
      assert.deepEqual(two.lines.map((line) => line.tick), [2, 3]);
      const three = await readNoopolisWorldLiveFramesFrom(file, two.nextOffsetBytes);
      assert.deepEqual(three, { lines: [], nextOffsetBytes: two.nextOffsetBytes });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("skips complete lines with a wrong version, non-integer tick, or non-object frame", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "frames.jsonl");
    try {
      const body = [
        JSON.stringify({ version: "other.v1", tick: 0, frame: {} }),
        JSON.stringify({ version: NOOPOLIS_WORLD_LIVE_FRAME_VERSION, tick: 1.5, frame: {} }),
        JSON.stringify({ version: NOOPOLIS_WORLD_LIVE_FRAME_VERSION, tick: 2, frame: [] }),
        "not json",
        row(3),
        "",
      ].join("\n");
      await writeFile(file, body);
      const result = await readNoopolisWorldLiveFramesFrom(file, 0);
      assert.deepEqual(result.lines.map((line) => line.tick), [3]);
      assert.equal(result.nextOffsetBytes, Buffer.byteLength(body));
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("streams noopolis-world-frame events across staging and seal over run-follow SSE", async () => {
    const root = await tempDir();
    const outDir = path.join(root, "run");
    const stagingDir = path.join(root, ".run.staging-noopolis");
    const framesText = [
      JSON.stringify({ bounds: { max: [1, 1], min: [0, 0] }, sim_seconds_per_tick: 1,
        version: "simfile.dynamics-run-frames-header.v1" }),
      JSON.stringify({ objects: [], tick: 0, version: "simfile.dynamics-run-frame.v1" }),
      "",
    ].join("\n");
    const rawDir = path.join(stagingDir, "raw");
    await mkdir(rawDir, { recursive: true });
    await writeFile(path.join(rawDir, "frames.jsonl"), framesText);
    await writeFile(path.join(stagingDir, NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH),
      `${row(0, { marker: "staging" })}\n`);
    const handle = await createViewerServer({ mode: "replay", port: 0, sourcePath: outDir });
    const abort = new AbortController();
    try {
      const response = await fetch(`${handle.url}/api/run-frames`, { signal: abort.signal });
      assert.equal(response.status, 200);
      const streamed = response.text();
      await new Promise((resolve) => setTimeout(resolve, 600));
      await appendFile(path.join(stagingDir, NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH),
        `${row(1, { marker: "late" })}\n`);
      await new Promise((resolve) => setTimeout(resolve, 600));
      await appendFile(path.join(stagingDir, NOOPOLIS_WORLD_LIVE_FRAMES_RELATIVE_PATH),
        `${row(2, { marker: "sealed" })}\n`);
      await writeFile(path.join(stagingDir, "manifest.json"), JSON.stringify({
        artifacts: [], contract_versions: {}, created_at: "2026-08-09T00:00:00.000Z",
        run_id: "noopolis-live", version: "simfile.run-manifest.v1",
      }));
      await rename(stagingDir, outDir);
      const timeout = setTimeout(() => abort.abort(), 3_000);
      const text = await streamed.finally(() => clearTimeout(timeout));
      const bodies = text.split("\n").filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
      const worldFrames = bodies.filter((body) => body.type === "noopolis-world-frame");
      assert.deepEqual(worldFrames.map((body) => body.tick), [0, 1, 2]);
      assert.deepEqual(worldFrames.map((body) => (body.frame as Record<string, unknown>).marker),
        ["staging", "late", "sealed"]);
      assert.equal(worldFrames[0]?.version, NOOPOLIS_WORLD_LIVE_FRAME_VERSION);
      assert.ok(bodies.some((body) => body.type === "frame"));
    } finally {
      abort.abort();
      await handle.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});
