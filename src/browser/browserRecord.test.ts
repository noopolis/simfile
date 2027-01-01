import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { writeRunRecord } from "../runtime/run-record.js";
import { engineIdentity } from "../runtime/run-streams.js";
import type { QueuedWorldAct } from "../runtime/types.js";
import { parseSimfileSource } from "../schema/parse.js";
import { actsByTick, WALK_ACTS, WALK_SOURCE, WALK_TICKS } from "./browserWorld.test-helper.js";
import { createBrowserWorld, type BrowserWorldOptions, type RunRecordFile } from "./index.js";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** What `simfile run --local` writes for the same run, read back from disk. */
interface TextFile { path: string; text: string }

const localRecord = async (source: string, options: BrowserWorldOptions, acts: readonly QueuedWorldAct[]): Promise<TextFile[]> => {
  const outDir = await mkdtemp(path.join(tmpdir(), "simfile-browser-record-"));
  try {
    const { simfile } = parseSimfileSource(source, { files: options.files });
    await writeRunRecord({
      simfile, sourceText: source, sourcePath: "Simfile", ...(options.files && { sourceFiles: options.files }), outDir,
      runId: options.runId, seed: options.seed ?? simfile.clock.seed, ticks: options.ticks, worldActs: acts
    });
    const names = (await readdir(outDir)).sort();
    return Promise.all(names.map(async (name) => ({ path: name, text: await readFile(path.join(outDir, name), "utf8") })));
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
};

/** The same run stepped in the browser world, acts handed in at their ticks. */
const browserRecord = (source: string, options: BrowserWorldOptions, acts: readonly QueuedWorldAct[]): TextFile[] => {
  const world = createBrowserWorld(source, { ...options, record: true });
  const grouped = actsByTick(acts);
  while (!world.done) world.step(grouped.get(world.tick));
  world.finish();
  const files: RunRecordFile[] = world.record({ sourcePath: "Simfile", engine: engineIdentity() });
  return files.map((file) => ({ path: file.path, text: file.chunks.join("") })).sort((a, b) => (a.path < b.path ? -1 : 1));
};

describe("browser world record", () => {
  it("writes the very files simfile run --local writes for the same run and acts", async () => {
    const options = { runId: "record-walk", seed: "seeded-walk", ticks: WALK_TICKS };
    const local = await localRecord(WALK_SOURCE, options, WALK_ACTS);
    assert.deepEqual(local.map((file) => file.path), ["ledger.jsonl", "manifest.yaml", "report.json", "telemetry.json", "viewer-extensions.json", "viewer-trace.json"]);
    assert.deepEqual(browserRecord(WALK_SOURCE, options, WALK_ACTS), local);
  });

  it("matches a crowd run too, its withheld streams declared with the same recompute recipe", async () => {
    const read = (file: string) => readFile(path.join(root, "examples/small-town", file), "utf8");
    const [source, town] = await Promise.all([read("Simfile"), read("town.geojson")]);
    const options = { runId: "record-town", ticks: 60, files: { "./town.geojson": town } };
    const local = await localRecord(source, options, []);
    assert.match(local.find((file) => file.path === "manifest.yaml")?.text ?? "", /withheld:\n\s+- version: noopolis.causal-stream-final.v1/);
    assert.deepEqual(browserRecord(source, options, []), local);
  });

  it("writes the record into the host's spools tick by tick, and joined they are the files simfile run --local writes", async () => {
    const options = { runId: "record-walk", seed: "seeded-walk", ticks: WALK_TICKS };
    const spools: { text: string; write(text: string): void }[] = [];
    const sink = { spool: () => { const spool = { text: "", write(text: string) { spool.text += text; } }; spools.push(spool); return spool; } };
    const world = createBrowserWorld(WALK_SOURCE, { ...options, record: sink });
    const grouped = actsByTick(WALK_ACTS);
    const written: number[] = [];
    while (!world.done) {
      world.step(grouped.get(world.tick));
      written.push(spools.reduce((sum, spool) => sum + spool.text.length, 0));
    }
    // Every tick adds to the spools as it steps; nothing waits for the end of the run.
    assert.ok(written.every((size, at) => size > (written[at - 1] ?? 0)), JSON.stringify(written));
    world.finish();
    assert.throws(() => world.record({ sourcePath: "Simfile" }), /recordParts/);
    const joined = world.recordParts({ sourcePath: "Simfile", engine: engineIdentity() })
      .map((file) => ({ path: file.path, text: file.parts.map((part) => typeof part === "string" ? part : spools.find((spool) => spool === part)!.text).join("") }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    assert.deepEqual(joined, await localRecord(WALK_SOURCE, options, WALK_ACTS));
  });

  it("refuses what a batch run cannot reproduce, and a record before the run ends", () => {
    const world = createBrowserWorld(WALK_SOURCE, { runId: "refuse", ticks: WALK_TICKS, record: true });
    assert.throws(() => world.seek(2), /recorded browser world cannot seek/);
    assert.throws(() => world.scheduleNavigation([]), /recorded browser world cannot schedule navigation/);
    assert.throws(() => world.record({ sourcePath: "Simfile" }), /finish the run/);
    const plain = createBrowserWorld(WALK_SOURCE, { runId: "plain", ticks: 1 });
    plain.step();
    plain.finish();
    assert.throws(() => plain.record({ sourcePath: "Simfile" }), /record: true/);
  });
});
