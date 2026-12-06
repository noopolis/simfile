import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { parseCanonicalLedgerJsonl } from "../ledger/validation.js";
import { parseSimfileSource } from "../schema/parse.js";
import { writeRunRecord } from "./run-record.js";
import { runVerifyStreamsCommand } from "../cli/verifyStreamsCommand.js";
import { engineDigest, engineVersion, verifyWithheldStream, type StreamDeclaration } from "./run-streams.js";
import { runSimfileTrace } from "./trace-run.js";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const sourcePath = path.join(root, "examples/small-town/Simfile");
const [exampleText, town] = await Promise.all([readFile(sourcePath, "utf8"), readFile(path.join(root, "examples/small-town/town.geojson"), "utf8")]);
const sourceFiles = { "./town.geojson": town };
// The example town without bodily spacing, so some crowd trips are withheld.
const sourceText = (() => {
  const world = YAML.parse(exampleText) as Record<string, any>;
  delete world.navigation.foot_spacing;
  delete world.navigation.foot_starts;
  return YAML.stringify(world);
})();
const simfile = parseSimfileSource(sourceText, { files: sourceFiles }).simfile;

const write = (outDir: string, tripDetail?: "crowd" | "everyone", seed = "small-town-1") =>
  writeRunRecord({ outDir, runId: "streams", seed, simfile, sourcePath, sourceText, sourceFiles, ticks: 80, ...(tripDetail && { tripDetail }) });

const record = async (tripDetail?: "crowd" | "everyone") => {
  const outDir = await mkdtemp(path.join(tmpdir(), "simfile-streams-"));
  try {
    await write(outDir, tripDetail);
    const manifest = YAML.parse(await readFile(path.join(outDir, "manifest.yaml"), "utf8")) as { streams: StreamDeclaration };
    const ledger = await readFile(path.join(outDir, "ledger.jsonl"), "utf8");
    return { manifest, ledger };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
};

describe("run streams", () => {
  it("declares a withheld stream with its last seq, digest and a recipe that pins engine, source, map, seed and inputs", async () => {
    const { manifest, ledger } = await record();
    const streams = manifest.streams;
    assert.equal(streams.trip_detail, "crowd");
    const events = parseCanonicalLedgerJsonl(ledger, { runId: "streams" });
    assert.deepEqual(streams.written.map((entry) => [entry.emitter.stream_id, entry.final_seq]), [["world", events.length]]);
    assert.equal(streams.withheld.length, 1);
    const [withheld] = streams.withheld;
    assert.equal(withheld!.emitter.stream_id, "cohort:residents");
    assert.equal(withheld!.version, "noopolis.causal-stream-final.v1");
    assert.ok(!ledger.includes("cohort:residents"), "a withheld stream is absent as a whole");
    assert.equal(streams.recompute!.engine.version, engineVersion());
    assert.equal(streams.recompute!.engine.build_sha256, engineDigest());
    assert.match(streams.recompute!.command, /--trip-detail everyone --out <recompute-dir>$/u);
    assert.deepEqual(Object.keys(streams.recompute!.source.files!), ["./town.geojson"]);
    assert.equal(streams.recompute!.trip_detail, "everyone");
    // An everyone recompute from the recipe matches the declaration; anything else does not.
    const recomputed = runSimfileTrace(simfile, { runId: "streams", seed: streams.recompute!.seed, ticks: streams.recompute!.ticks, tripDetail: "everyone" });
    assert.equal(verifyWithheldStream(withheld!, recomputed.recorded!.events), undefined);
    const other = runSimfileTrace(simfile, { runId: "streams", seed: "another-seed", ticks: 80, tripDetail: "everyone" });
    assert.match(verifyWithheldStream(withheld!, other.recorded!.events) ?? "", /cohort:residents/);
  });

  it("writes every stream under everyone and withholds none", async () => {
    const { manifest, ledger } = await record("everyone");
    assert.deepEqual(manifest.streams.withheld, []);
    assert.equal(manifest.streams.recompute, undefined);
    assert.deepEqual(manifest.streams.written.map((entry) => entry.emitter.stream_id), ["world", "cohort:residents"]);
    const events = parseCanonicalLedgerJsonl(ledger, { runId: "streams" });
    assert.equal(events.filter((event) => event.emitter?.stream_id === "cohort:residents").length, manifest.streams.written[1]!.final_seq);
  });

  it("verifies a run's withheld streams against a recompute in its own directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-verify-"));
    const quiet = { stdout: process.stdout.write, stderr: process.stderr.write };
    try {
      const [run, recompute, other] = ["run", "recompute", "other"].map((name) => path.join(dir, name)) as [string, string, string];
      await write(run);
      await write(recompute, "everyone");
      await write(other, "everyone", "another-seed");
      process.stdout.write = process.stderr.write = (() => true) as typeof process.stdout.write;
      const verdicts = [await runVerifyStreamsCommand([run, recompute]), await runVerifyStreamsCommand([run, other])];
      process.stdout.write = quiet.stdout;
      process.stderr.write = quiet.stderr;
      assert.deepEqual(verdicts, [0, 1]);
    } finally {
      process.stdout.write = quiet.stdout;
      process.stderr.write = quiet.stderr;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
