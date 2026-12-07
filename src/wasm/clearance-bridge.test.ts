import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createBrowserWorld } from "../browser/index.js";
import { stableStringify } from "../ledger/stable.js";
import { writeRunRecord } from "../runtime/run-record.js";
import { runSimfileTrace } from "../runtime/trace-run.js";
import { parseSimfileSource, readSimfileFiles } from "../schema/index.js";
import { resetWasmCoreCache } from "./loader.js";

const packageRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

const EXAMPLES = ["small-town", "apron", "ants"] as const;
const ARTIFACTS = ["ledger.jsonl", "report.json", "telemetry.json", "viewer-trace.json"] as const;
const EXAMPLE_TICKS = 500;

// Crossing two-way bodies with deadlock, stall, backoff, and yield priorities.
const DEADLOCK_CROSSING_WORLD = `
simfile_version: "0.2"
name: wasm-deadlock-crossing
clock: { seed: wasm-deadlock-1, tick: 1s, sim_per_tick: 5s }
places:
  north: { at: n0 }
  south: { at: s0 }
  east: { at: e0 }
  west: { at: w0 }
map:
  points:
    n0: [0, 60]
    s0: [0, -60]
    e0: [60, 0]
    w0: [-60, 0]
    c0: { at: [0, 0], heading: 0 }
  ways:
    - { chain: n0 - c0 - s0, width: 4 }
    - { chain: w0 - c0 - e0, width: 4 }
services:
  ns:
    mode: shuttle
    stops:
      - { id: n, at: n0, dwell_ticks: 1, travel_ticks: 6 }
      - { id: s, at: s0, dwell_ticks: 1, travel_ticks: 6 }
  ew:
    mode: shuttle
    stops:
      - { id: w, at: w0, dwell_ticks: 1, travel_ticks: 6 }
      - { id: e, at: e0, dwell_ticks: 1, travel_ticks: 6 }
bodies:
  bus_n: { at: n0, size: [14, 2.5, 2.5], service: { line: ns, start: n } }
  bus_s: { at: s0, size: [14, 2.5, 2.5], service: { line: ns, start: s } }
  bus_w: { at: w0, size: [14, 2.5, 2.5], service: { line: ew, start: w } }
  bus_e: { at: e0, size: [14, 2.5, 2.5], service: { line: ew, start: e } }
`;

describe("Wasm clearance core byte-identity and fallback", () => {
  for (const example of EXAMPLES) {
    it(`produces byte-identical ledger, report, telemetry, and viewer artifacts for examples/${example} (${EXAMPLE_TICKS} ticks)`, async () => {
      const simfilePath = path.join(packageRoot, "examples", example, "Simfile");
      const sourceText = await readFile(simfilePath, "utf8");
      const sourceFiles = await readSimfileFiles(simfilePath, sourceText);
      const { simfile } = parseSimfileSource(sourceText, { path: simfilePath, files: sourceFiles });

      const tmpRoot = await mkdtemp(path.join(os.tmpdir(), `simfile-wasm-${example}-`));
      try {
        const common = {
          runId: `wasm-id-${example}`,
          seed: simfile.clock.seed,
          simfile,
          sourcePath: simfilePath,
          sourceFiles,
          sourceText,
          ticks: EXAMPLE_TICKS
        };
        const jsOut = path.join(tmpRoot, "js");
        const wasmOut = path.join(tmpRoot, "wasm");
        await writeRunRecord({ ...common, outDir: jsOut, wasmCore: false });
        await writeRunRecord({ ...common, outDir: wasmOut, wasmCore: true });

        for (const artifact of ARTIFACTS) {
          const [jsBytes, wasmBytes] = await Promise.all([
            readFile(path.join(jsOut, artifact)),
            readFile(path.join(wasmOut, artifact))
          ]);
          assert.equal(
            Buffer.compare(jsBytes, wasmBytes),
            0,
            `${example} ${artifact} differed between JS and Wasm (${jsBytes.byteLength} vs ${wasmBytes.byteLength} bytes)`
          );
        }
      } finally {
        await rm(tmpRoot, { recursive: true, force: true });
      }
    });
  }

  it("matches JS byte-identically across crossing, yielding, and road deadlock resolution", () => {
    const { simfile } = parseSimfileSource(DEADLOCK_CROSSING_WORLD);
    const js = runSimfileTrace(simfile, { runId: "dl", seed: "wasm-deadlock-1", ticks: 120, wasmCore: false });
    const wasm = runSimfileTrace(simfile, { runId: "dl", seed: "wasm-deadlock-1", ticks: 120, wasmCore: true });

    assert.deepEqual(wasm.events.map(stableStringify), js.events.map(stableStringify));
    assert.deepEqual(wasm.samples.map(stableStringify), js.samples.map(stableStringify));
    // Ensure bodies actually crossed and waited/resolved deadlocks during the run.
    assert.ok(wasm.samples.some((sample) => sample.bodies?.some((body) => body.waiting === true)));
  });

  it("matches JS byte-identically on 4-way road deadlock gridlock, squeeze, and backoff", () => {
    const straight = (x: number, z: number, xx: number, zz: number) => {
      const yaw = Math.atan2(zz - z, xx - x);
      return [[0, x, 0, z, yaw], [1, xx, 0, zz, yaw]];
    };
    const paths = {
      "east-car": straight(-5, 0, 5, 0),
      "west-bike": straight(5, 0, -5, 0),
      "north-car": straight(0, -5, 0, 5),
      "south-bike": straight(0, 5, 0, -5)
    };
    const sizes: Record<string, [number, number, number]> = {
      "east-car": [2.4, 1.15, 0.95],
      "west-bike": [1.4, 0.65, 1.1],
      "north-car": [2.4, 1.15, 0.95],
      "south-bike": [1.4, 0.65, 1.1]
    };
    const specs = Object.entries(paths);
    const source = JSON.stringify({
      simfile_version: "0.1",
      name: "wasm-gridlock-parity",
      clock: { seed: "deadlock", tick: "1s" },
      variables: { open: { scope: "global", initial: 1, range: "0..1" } },
      places: Object.fromEntries(specs.flatMap(([id]) => [[`${id}-start`, {}], [`${id}-end`, {}]])),
      presence: Object.fromEntries(specs.map(([id]) => [id, `${id}-start`])),
      bodies: Object.fromEntries(specs.map(([id, route]) => [id, { place: `${id}-start`, at: route[0]!.slice(1), size: sizes[id]! }])),
      routes: Object.fromEntries(specs.map(([id, course]) => [
        id,
        { from: `${id}-start`, to: `${id}-end`, travel_ticks: 4, direction: "one_way", clearance: { [id]: { body: id, path: course } } }
      ])),
      rules: Object.fromEntries(specs.map(([id]) => [
        id,
        { fire: "once", when: { variable: "open", above: 0 }, do: [{ action: "move", agent: id, route: id, to: `${id}-end` }] }
      ]))
    });
    const run = (wasmCore: boolean) => {
      const world = createBrowserWorld(source, { runId: "gridlock", ticks: 30, wasmCore });
      return Array.from({ length: 30 }, () => stableStringify(world.step()));
    };
    assert.deepEqual(run(true), run(false));
  });

  it("matches JS in simfile/browser and falls back cleanly when WebAssembly is unavailable", async () => {
    const simfilePath = path.join(packageRoot, "examples/small-town/Simfile");
    const source = await readFile(simfilePath, "utf8");
    const town = await readFile(path.join(packageRoot, "examples/small-town/town.geojson"), "utf8");
    const files = { "./town.geojson": town };

    const runBrowser = (wasmCore: boolean) => {
      const world = createBrowserWorld(source, { runId: "st-browser", ticks: 80, files, wasmCore });
      const out: string[] = [];
      while (!world.done) out.push(stableStringify(world.step()));
      out.push(stableStringify(world.finish()));
      return out;
    };

    const jsSteps = runBrowser(false);
    const wasmSteps = runBrowser(true);
    assert.deepEqual(wasmSteps, jsSteps);

    // Simulate unavailable WebAssembly (e.g., restricted CSP) and verify silent JS fallback.
    const savedWebAssembly = globalThis.WebAssembly;
    resetWasmCoreCache();
    try {
      Object.defineProperty(globalThis, "WebAssembly", { value: undefined, configurable: true, writable: true });
      const fallbackSteps = runBrowser(true);
      assert.deepEqual(fallbackSteps, jsSteps);
    } finally {
      Object.defineProperty(globalThis, "WebAssembly", { value: savedWebAssembly, configurable: true, writable: true });
      resetWasmCoreCache();
    }
  });
});
