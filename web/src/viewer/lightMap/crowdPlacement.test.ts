import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { stableStringify } from "../../../../src/ledger/stable.js";
import { runSimfileTrace } from "../../../../src/runtime/trace-run.js";
import { buildViewerTrace } from "../../../../src/runtime/viewer-trace.js";
import { parseSimfileSource, readSimfilePlaceUses, readSimfileStreetNames } from "../../../../src/schema/parse.js";
import type { ViewerPlan, ViewerSpatialSample } from "../types.js";
import { placeVisibleCrowd, visibleWorldBounds } from "./crowdPlacement.js";
import type { LightWorldInput } from "./lightScene.js";
import { buildPlanStaticScene, placePlanFrame } from "./planScene.js";

const root = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const readTown = async () => {
  const dir = path.join(root, "examples/small-town");
  const [source, town] = await Promise.all([readFile(path.join(dir, "Simfile"), "utf8"), readFile(path.join(dir, "town.geojson"), "utf8")]);
  return { source, files: { "./town.geojson": town } };
};

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  return value;
};

describe("viewer on-demand crowd placement", () => {
  it("places only crowd members inside the current camera bounds, deterministically from the seed", () => {
    const places = [
      { halfH: 5, halfW: 6, id: "west", label: "West", square: false, x: 10, y: -10 },
      { halfH: 5, halfW: 6, id: "east", label: "East", square: false, x: 400, y: -10 },
    ];
    const links = [
      { a: [0, -10] as const, b: [25, -10] as const },
      { a: [390, -10] as const, b: [415, -10] as const },
    ];
    const crowd = { at: { west: 30, east: 30 }, travelling: 20 };

    const westBounds = visibleWorldBounds({ ox: 50, oy: 100, scale: 4 }, { height: 200, width: 200 });
    const eastBounds = visibleWorldBounds({ ox: 50 - 390 * 4, oy: 100, scale: 4 }, { height: 200, width: 200 });

    const a1 = placeVisibleCrowd({ bounds: westBounds, crowd, links, places, seed: "seed-1", tick: 5 });
    const a2 = placeVisibleCrowd({ bounds: westBounds, crowd, links, places, seed: "seed-1", tick: 5 });
    const otherSeed = placeVisibleCrowd({ bounds: westBounds, crowd, links, places, seed: "seed-2", tick: 5 });
    const eastOnly = placeVisibleCrowd({ bounds: eastBounds, crowd, links, places, seed: "seed-1", tick: 5 });

    assert.deepEqual([...a1.xy], [...a2.xy], "same seed and camera repeat identical draw coordinates");
    assert.notDeepEqual([...a1.xy], [...otherSeed.xy], "different seed changes draw coordinates");
    assert.ok(a1.count >= 30, "west viewport draws west crowd");
    for (let i = 0; i < a1.count; i += 1) assert.ok(a1.xy[i * 2]! < 100, "west camera places nobody in east");
    assert.ok(eastOnly.count >= 30, "east viewport draws east crowd");
    for (let i = 0; i < eastOnly.count; i += 1) assert.ok(eastOnly.xy[i * 2]! > 350, "east camera places nobody in west");
  });

  it("cannot reach the runtime state that writes the ledger, and replays stay byte-identical across camera views", async () => {
    // Structural isolation: crowdPlacement.ts imports only plan-map geometry/layout and lightMap camera types,
    // never src/runtime, src/run, src/ledger or src/browser.
    const placementSource = await readFile(path.join(root, "web/src/viewer/lightMap/crowdPlacement.ts"), "utf8");
    const imports = [...placementSource.matchAll(/from\s+["']([^"']+)["']/gu)].map((match) => match[1]!);
    assert.ok(imports.length > 0);
    for (const specifier of imports) {
      assert.doesNotMatch(specifier, /\/(runtime|run|ledger|browser)\//u, `viewer crowd placement must not import ${specifier}`);
    }

    const { source, files } = await readTown();
    const { simfile } = parseSimfileSource(source, { files });
    const traceA = runSimfileTrace(simfile, { runId: "view-det", seed: "small-town-1", ticks: 30 });
    const viewer = buildViewerTrace(simfile, traceA.recorded ? { ...traceA, events: traceA.recorded.events, samples: traceA.recorded.samples } : traceA,
      [], [], readSimfileStreetNames(source, { files }), readSimfilePlaceUses(source, { files }));
    assert.equal(viewer.seed, "small-town-1");
    assert.ok(viewer.spatial_samples.some((sample) => sample.crowd !== undefined));

    // Freeze the viewer trace and place crowd across several camera positions; nothing mutates.
    deepFreeze(viewer);
    const plan = viewer.plan as ViewerPlan;
    const input: LightWorldInput = {
      nodes: [], plan, presenceByAgent: {}, roomPaths: [], roomScale: 1, rooms: [], seed: viewer.seed,
      spatialSamples: viewer.spatial_samples as unknown as ViewerSpatialSample[], tickDurationMs: 1000,
    };
    const scene = buildPlanStaticScene(plan);
    const frame = placePlanFrame(input, scene, 0);
    assert.ok(frame.crowd, "plan frame exposes read-only crowd counts");

    const cameras = [
      { ox: 0, oy: 0, scale: 2 },
      { ox: -120, oy: 200, scale: 3 },
      { ox: 40, oy: 300, scale: 1.5 },
    ];
    for (const camera of cameras) {
      const placed = placeVisibleCrowd({
        bounds: visibleWorldBounds(camera, { height: 600, width: 800 }),
        crowd: frame.crowd!,
        links: scene.plan.streetSegments,
        places: scene.places,
        planPlaces: scene.plan.planPlaces,
        seed: frame.crowdSeed!,
        tick: frame.crowdTick!,
      });
      assert.equal(placed.xy.length, placed.count * 2);
    }

    // A second run with the same seed yields a byte-identical canonical ledger.
    const traceB = runSimfileTrace(simfile, { runId: "view-det", seed: "small-town-1", ticks: 30 });
    assert.deepEqual(traceA.recorded!.events.map(stableStringify), traceB.recorded!.events.map(stableStringify));
    assert.deepEqual(traceA.events.map(stableStringify), traceB.events.map(stableStringify));
  });
});
