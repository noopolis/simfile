import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { captureStdout } from "../cli/index.test-helper.js";
import { runCli } from "../cli/index.js";
import { sha256Hex } from "../kernel/sha256.js";
import { createBrowserWorld, type RuntimeTraceEvent } from "./index.js";

const PLACES = {
  home: { label: "Home", at: 0 },
  work: { label: "Work", at: 1 }
};

const NAVIGATION = {
  nodes: [[0, 0, 0, 0], [12, 0, 0, 0]],
  links: [[0, 1], [1, 0]],
  foot_spacing: 0.65
};

const ROUTES = {
  commute: {
    from: "home",
    to: "work",
    mode: "walk",
    travel_ticks: 4,
    walk: { via: [[0, 0], [1, 1]] }
  }
};

const INLINE_WORLD = `simfile_version: "0.2"
name: sidecar-parity
clock:
  seed: parity-1
  tick: 1s
places:
  home:
    label: Home
    at: 0
  work:
    label: Work
    at: 1
navigation:
  nodes:
    - [0, 0, 0, 0]
    - [12, 0, 0, 0]
  links:
    - [0, 1]
    - [1, 0]
  foot_spacing: 0.65
routes:
  commute:
    from: home
    to: work
    mode: walk
    travel_ticks: 4
    walk:
      via:
        - [0, 0]
        - [1, 1]
presence:
  alice: home
variables:
  tick_count:
    scope: global
    initial: 0
    range: 0..100
generators:
  counter:
    kind: deterministic
    variable: tick_count
    delta: 1
rules:
  depart:
    fire: once
    when:
      variable: tick_count
      above: 2
    do:
      - action: move
        agent: alice
        to: work
        route: commute
`;

const TICKS = 20;

const stepAll = (source: string, files?: Record<string, string>) => {
  const world = createBrowserWorld(source, { runId: "parity", ticks: TICKS, ...(files && { files }) });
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

describe("simfile/browser and CLI with external data sidecars", () => {
  const placesText = JSON.stringify(PLACES);
  const navText = JSON.stringify(NAVIGATION);
  const routesText = JSON.stringify(ROUTES);
  const files = {
    "./world-data/places.json": placesText,
    "./world-data/navigation.json": navText,
    "./world-data/routes.json": routesText
  };
  const splitWorld = `simfile_version: "0.2"
name: sidecar-parity
clock:
  seed: parity-1
  tick: 1s
data:
  places:
    path: ./world-data/places.json
    sha256: ${sha256Hex(placesText)}
  navigation:
    path: ./world-data/navigation.json
    sha256: ${sha256Hex(navText)}
  routes:
    path: ./world-data/routes.json
    sha256: ${sha256Hex(routesText)}
presence:
  alice: home
variables:
  tick_count:
    scope: global
    initial: 0
    range: 0..100
generators:
  counter:
    kind: deterministic
    variable: tick_count
    delta: 1
rules:
  depart:
    fire: once
    when:
      variable: tick_count
      above: 2
    do:
      - action: move
        agent: alice
        to: work
        route: commute
`;

  it("reproduces inline runs byte-identically across browser and CLI, and records sidecar digests in manifest", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "simfile-data-run-"));
    try {
      const inlineDir = path.join(dir, "inline");
      const splitDir = path.join(dir, "split");
      await mkdir(inlineDir, { recursive: true });
      await mkdir(path.join(splitDir, "world-data"), { recursive: true });
      await writeFile(path.join(inlineDir, "Simfile"), INLINE_WORLD);
      await writeFile(path.join(splitDir, "Simfile"), splitWorld);
      await writeFile(path.join(splitDir, "world-data", "places.json"), placesText);
      await writeFile(path.join(splitDir, "world-data", "navigation.json"), navText);
      await writeFile(path.join(splitDir, "world-data", "routes.json"), routesText);

      const inlineOut = path.join(dir, "out-inline");
      const splitOut = path.join(dir, "out-split");
      const r1 = await captureStdout(() => runCli(["run", path.join(inlineDir, "Simfile"), "--local", "--ticks", String(TICKS), "--out", inlineOut, "--run-id", "parity"]));
      const r2 = await captureStdout(() => runCli(["run", path.join(splitDir, "Simfile"), "--local", "--ticks", String(TICKS), "--out", splitOut, "--run-id", "parity"]));
      assert.equal(r1.result, 0);
      assert.equal(r2.result, 0);

      for (const artifact of ["ledger.jsonl", "report.json", "telemetry.json", "viewer-trace.json"]) {
        const left = await readFile(path.join(inlineOut, artifact), "utf8");
        const right = await readFile(path.join(splitOut, artifact), "utf8");
        assert.equal(right, left, `${artifact} must be byte-identical between inline and sidecar runs`);
      }

      const manifest = await readFile(path.join(splitOut, "manifest.yaml"), "utf8");
      assert.match(manifest, new RegExp(`\\./world-data/navigation\\.json: ${sha256Hex(navText)}`, "u"));
      assert.match(manifest, new RegExp(`\\./world-data/places\\.json: ${sha256Hex(placesText)}`, "u"));
      assert.match(manifest, new RegExp(`\\./world-data/routes\\.json: ${sha256Hex(routesText)}`, "u"));

      const browserInline = stepAll(INLINE_WORLD);
      const browserSplit = stepAll(splitWorld, files);
      assert.deepEqual(browserSplit, browserInline);
      const cliLedger = (await readFile(path.join(splitOut, "ledger.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
      assert.deepEqual(JSON.parse(JSON.stringify(browserSplit.events)), cliLedger);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects a tampered sidecar in both browser and CLI", async () => {
    const tampered = { ...files, "./world-data/places.json": placesText.replace("Home", "Tampered") };
    assert.throws(
      () => createBrowserWorld(splitWorld, { runId: "tamper", ticks: 1, files: tampered }),
      (error: { issues?: { path: unknown[]; message: string }[] }) => {
        assert.deepEqual(error.issues?.[0]?.path, ["data", "places", "sha256"]);
        assert.match(error.issues?.[0]?.message ?? "", /sha256 mismatch/);
        return true;
      }
    );

    const dir = await mkdtemp(path.join(tmpdir(), "simfile-data-tamper-"));
    try {
      await mkdir(path.join(dir, "world-data"), { recursive: true });
      await writeFile(path.join(dir, "Simfile"), splitWorld);
      await writeFile(path.join(dir, "world-data", "places.json"), placesText.replace("Home", "Tampered"));
      await writeFile(path.join(dir, "world-data", "navigation.json"), navText);
      await writeFile(path.join(dir, "world-data", "routes.json"), routesText);
      const stderrChunks: string[] = [];
      const originalStderr = process.stderr.write;
      process.stderr.write = ((chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk));
        return true;
      }) as typeof process.stderr.write;
      let exitCode: number;
      try {
        exitCode = await runCli(["validate", path.join(dir, "Simfile")]);
      } finally {
        process.stderr.write = originalStderr;
      }
      assert.equal(exitCode, 1);
      assert.match(stderrChunks.join(""), /sha256 mismatch/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
