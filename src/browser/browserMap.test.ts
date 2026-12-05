import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { captureStdout } from "../cli/index.test-helper.js";
import { runCli } from "../cli/index.js";
import { MAP_REFERENCE, sidecarSource } from "../schema/map.test-helper.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

// A world whose map lives in its own file: the CLI reads the file beside the Simfile,
// the browser is handed its text, and both runs must be the same run.
const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const TICKS = 80;

const stepAll = (source: string, files: Record<string, string>) => {
  const world = createBrowserWorld(source, { runId: "tram-street", ticks: TICKS, files });
  const events: RuntimeTraceEvent[] = [];
  const samples: unknown[] = [];
  while (!world.done) {
    const step = world.step();
    events.push(...step.events);
    samples.push(step.sample);
  }
  events.push(...world.finish());
  return { events, samples };
};

describe("simfile/browser with a map file", async () => {
  const source = sidecarSource(await readFile(path.join(root, "examples/tram-street/Simfile"), "utf8"));
  const map = await readFile(path.join(root, "fixtures/maps/tram-street.geojson"), "utf8");

  it("refuses the world when the map file text is missing, naming the key to pass", () => {
    const missing = (files?: Record<string, string>) => assert.throws(() => createBrowserWorld(source, { runId: "r", ticks: 1, files }),
      (error: { issues: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues[0]!.path, ["map"]);
        assert.equal(error.issues[0]!.message, "map file ./street.geojson was not provided; pass its text in files[\"./street.geojson\"]");
        return true;
      });
    missing();
    missing({ "street.geojson": map });
  });

  it("refuses files that are not text", () => {
    for (const files of [null, [], { [MAP_REFERENCE]: 3 }])
      assert.throws(() => createBrowserWorld(source, { runId: "r", ticks: 1, files: files as never }),
        { name: "TypeError", message: "createBrowserWorld files must map each referenced file to its text" });
  });

  it("runs the same events and samples as simfile run --local on the files on disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-map-run-"));
    try {
      await writeFile(path.join(dir, "Simfile"), source);
      await copyFile(path.join(root, "fixtures/maps/tram-street.geojson"), path.join(dir, "street.geojson"));
      const out = path.join(dir, "run");
      const code = await captureStdout(() => runCli(["run", path.join(dir, "Simfile"), "--local", "--ticks", String(TICKS),
        "--out", out, "--run-id", "tram-street"]));
      assert.equal(code.result, 0);
      const ledger = (await readFile(path.join(out, "ledger.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      const telemetry = JSON.parse(await readFile(path.join(out, "telemetry.json"), "utf8")) as { samples: unknown[] };
      const manifest = await readFile(path.join(out, "manifest.yaml"), "utf8");
      assert.match(manifest, /files:\n {4}\.\/street\.geojson: [0-9a-f]{64}\n/u);

      const browser = stepAll(source, { [MAP_REFERENCE]: map });
      assert.equal(browser.events.length, ledger.length);
      browser.events.forEach((event, i) => assert.deepEqual(JSON.parse(JSON.stringify(event)), ledger[i], `event ${i}`));
      assert.deepEqual(JSON.parse(JSON.stringify(browser.samples)), telemetry.samples);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
